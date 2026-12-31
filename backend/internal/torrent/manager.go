package torrent

import (
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	atorrent "github.com/anacrolix/torrent"
	"github.com/anacrolix/torrent/metainfo"
	"github.com/google/uuid"

	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/filter"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/media"
)

// Snapshot represents a live torrent state pushed to the Downloads Dashboard via SSE.
type Snapshot struct {
	ID              string  `json:"id"`
	InfoHash        string  `json:"info_hash"`
	Name            string  `json:"name"`
	SavePath        string  `json:"save_path"`
	Status          string  `json:"status"`
	ProgressPct     float64 `json:"progress_pct"`
	DownloadedBytes int64   `json:"downloaded_bytes"`
	TotalBytes      int64   `json:"total_bytes"`
	UploadedBytes   int64   `json:"uploaded_bytes"`
	DownloadBPS     int64   `json:"download_bps"`
	UploadBPS       int64   `json:"upload_bps"`
	SeedingPolicy   string  `json:"seeding_policy"`
	SeedingStopped  bool    `json:"seeding_stopped"`
	FilterEnqueued  bool    `json:"filter_enqueued"`
	Paused          bool    `json:"paused"`
}

type sample struct {
	downloaded int64
	uploaded   int64
	at         time.Time
}

// Manager wraps anacrolix/torrent with seeding policy enforcement and download-before-filter gating.
type Manager struct {
	db           *sql.DB
	downloadsDir string
	ffprobeBin   string
	jobs         *filter.JobRunner

	mu       sync.Mutex
	client   *atorrent.Client
	initErr  error
	paused   map[string]bool
	samples  map[string]sample
	enqueued map[string]bool
	stopCh   chan struct{}
}

// NewManager initializes the embedded BitTorrent client and background status ticker.
func NewManager(conn *sql.DB, downloadsDir, ffprobeBin string, jobs *filter.JobRunner) *Manager {
	_ = os.MkdirAll(downloadsDir, 0o755)
	m := &Manager{
		db:           conn,
		downloadsDir: downloadsDir,
		ffprobeBin:   ffprobeBin,
		jobs:         jobs,
		paused:       make(map[string]bool),
		samples:      make(map[string]sample),
		enqueued:     make(map[string]bool),
		stopCh:       make(chan struct{}),
	}

	cfg := atorrent.NewDefaultClientConfig()
	cfg.DataDir = downloadsDir
	cfg.Seed = true
	if m.SeedingPolicy() == "off" {
		cfg.NoUpload = true
		cfg.Seed = false
	}

	client, err := atorrent.NewClient(cfg)
	if err != nil {
		m.initErr = err
		log.Printf("warning: torrent client init failed: %v", err)
	} else {
		m.client = client
		go m.monitorLoop()
	}
	return m
}

// Available reports whether the embedded torrent client initialized successfully.
func (m *Manager) Available() bool {
	return m.client != nil
}

// SeedingPolicy reads the current seeding policy from SQLite (off | until_complete | always).
func (m *Manager) SeedingPolicy() string {
	var p string
	_ = m.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'torrent_seeding_policy'`).Scan(&p)
	if p != "off" && p != "until_complete" && p != "always" {
		return "until_complete"
	}
	return p
}

// AddMagnet registers a magnet link and starts fetching metadata/downloading.
func (m *Manager) AddMagnet(ctx context.Context, magnetURI string) (Snapshot, error) {
	if m.client == nil {
		return Snapshot{}, fmt.Errorf("torrent engine unavailable: %v", m.initErr)
	}
	t, err := m.client.AddMagnet(magnetURI)
	if err != nil {
		return Snapshot{}, fmt.Errorf("invalid magnet link: %w", err)
	}
	return m.registerTorrent(ctx, t, magnetURI)
}

// AddTorrentFile parses and registers an uploaded .torrent file.
func (m *Manager) AddTorrentFile(ctx context.Context, r io.Reader) (Snapshot, error) {
	if m.client == nil {
		return Snapshot{}, fmt.Errorf("torrent engine unavailable: %v", m.initErr)
	}
	data, err := io.ReadAll(io.LimitReader(r, 10*1024*1024))
	if err != nil {
		return Snapshot{}, err
	}
	mi, err := metainfo.Load(bytes.NewReader(data))
	if err != nil {
		return Snapshot{}, fmt.Errorf("invalid .torrent file: %w", err)
	}
	t, err := m.client.AddTorrent(mi)
	if err != nil {
		return Snapshot{}, fmt.Errorf("add torrent: %w", err)
	}
	return m.registerTorrent(ctx, t, "")
}

func (m *Manager) registerTorrent(ctx context.Context, t *atorrent.Torrent, magnetURI string) (Snapshot, error) {
	hash := t.InfoHash().HexString()
	id := uuid.NewString()
	name := t.Name()
	if name == "" {
		name = "Fetching metadata (" + hash[:8] + "…)"
	}

	m.applyPolicy(t, false)
	if t.Info() != nil {
		t.DownloadAll()
	} else {
		go func(tor *atorrent.Torrent) {
			select {
			case <-tor.GotInfo():
				m.mu.Lock()
				isPaused := m.paused[tor.InfoHash().HexString()]
				m.mu.Unlock()
				if !isPaused {
					m.applyPolicy(tor, false)
					tor.DownloadAll()
				}
			case <-tor.Closed():
			case <-m.stopCh:
			}
		}(t)
	}

	_, _ = m.db.ExecContext(ctx, `
		INSERT INTO torrents (id, info_hash, name, magnet_uri, save_path, status)
		VALUES (?, ?, ?, ?, ?, 'fetching_metadata')
		ON CONFLICT(info_hash) DO UPDATE SET updated_at = datetime('now')
	`, id, hash, name, magnetURI, m.downloadsDir)

	return m.snapshotFor(t), nil
}

// Pause pauses downloading/uploading for a torrent by info hash.
func (m *Manager) Pause(infoHash string) error {
	if m.client == nil {
		return fmt.Errorf("torrent engine unavailable")
	}
	t, ok := m.findByHash(infoHash)
	if !ok {
		return fmt.Errorf("torrent not found")
	}
	m.mu.Lock()
	m.paused[infoHash] = true
	m.mu.Unlock()
	t.DisallowDataDownload()
	t.DisallowDataUpload()
	_, _ = m.db.Exec(`UPDATE torrents SET paused = 1, status = 'paused', updated_at = datetime('now') WHERE info_hash = ?`, infoHash)
	return nil
}

// Resume resumes a paused torrent respecting current seeding policy.
func (m *Manager) Resume(infoHash string) error {
	if m.client == nil {
		return fmt.Errorf("torrent engine unavailable")
	}
	t, ok := m.findByHash(infoHash)
	if !ok {
		return fmt.Errorf("torrent not found")
	}
	m.mu.Lock()
	m.paused[infoHash] = false
	m.mu.Unlock()
	t.AllowDataDownload()
	complete := t.Info() != nil && t.BytesMissing() == 0
	m.applyPolicy(t, complete)
	_, _ = m.db.Exec(`UPDATE torrents SET paused = 0, updated_at = datetime('now') WHERE info_hash = ?`, infoHash)
	return nil
}

// Remove drops a torrent from the client and SQLite (optionally deleting downloaded files).
func (m *Manager) Remove(infoHash string, deleteFiles bool) error {
	if m.client != nil {
		if t, ok := m.findByHash(infoHash); ok {
			name := t.Name()
			t.Drop()
			if deleteFiles && name != "" {
				target := filepath.Join(m.downloadsDir, filepath.Base(name))
				if target != m.downloadsDir {
					_ = os.RemoveAll(target)
				}
			}
		}
	}
	m.mu.Lock()
	delete(m.paused, infoHash)
	delete(m.samples, infoHash)
	delete(m.enqueued, infoHash)
	m.mu.Unlock()
	_, _ = m.db.Exec(`DELETE FROM torrents WHERE info_hash = ?`, infoHash)
	return nil
}

// ListSnapshots returns live state for all active torrents.
func (m *Manager) ListSnapshots() []Snapshot {
	if m.client == nil {
		return []Snapshot{}
	}
	torrents := m.client.Torrents()
	out := make([]Snapshot, 0, len(torrents))
	for _, t := range torrents {
		out = append(out, m.snapshotFor(t))
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (m *Manager) findByHash(infoHash string) (*atorrent.Torrent, bool) {
	if m.client == nil {
		return nil, false
	}
	for _, t := range m.client.Torrents() {
		if t.InfoHash().HexString() == infoHash {
			return t, true
		}
	}
	return nil, false
}

func (m *Manager) applyPolicy(t *atorrent.Torrent, complete bool) {
	policy := m.SeedingPolicy()
	switch policy {
	case "off":
		t.DisallowDataUpload()
	case "until_complete":
		if complete {
			t.DisallowDataUpload()
		} else {
			t.AllowDataUpload()
		}
	case "always":
		t.AllowDataUpload()
	}
}

func (m *Manager) snapshotFor(t *atorrent.Torrent) Snapshot {
	hash := t.InfoHash().HexString()
	policy := m.SeedingPolicy()
	stats := t.Stats()
	name := t.Name()
	if name == "" {
		name = "Fetching metadata (" + hash[:8] + "…)"
	}

	var total, downloaded int64
	if t.Info() != nil {
		total = t.Length()
		downloaded = t.BytesCompleted()
	}
	uploaded := stats.BytesWrittenData.Int64()
	progress := 0.0
	if total > 0 {
		progress = float64(downloaded) / float64(total) * 100.0
		if progress > 100 {
			progress = 100
		}
	}

	now := time.Now()
	m.mu.Lock()
	prev, hasPrev := m.samples[hash]
	var dlBPS, ulBPS int64
	if hasPrev {
		dt := now.Sub(prev.at).Seconds()
		if dt > 0.2 {
			if downloaded >= prev.downloaded {
				dlBPS = int64(float64(downloaded-prev.downloaded) / dt)
			}
			if uploaded >= prev.uploaded {
				ulBPS = int64(float64(uploaded-prev.uploaded) / dt)
			}
			m.samples[hash] = sample{downloaded: downloaded, uploaded: uploaded, at: now}
		}
	} else {
		m.samples[hash] = sample{downloaded: downloaded, uploaded: uploaded, at: now}
	}
	isPaused := m.paused[hash]
	isEnqueued := m.enqueued[hash]
	m.mu.Unlock()

	complete := total > 0 && downloaded >= total
	seedingStopped := policy == "off" || (policy == "until_complete" && complete)

	status := "downloading"
	switch {
	case isPaused:
		status = "paused"
	case t.Info() == nil:
		status = "fetching_metadata"
	case complete && isEnqueued && seedingStopped:
		status = "complete_seeding_stopped"
	case complete && !seedingStopped:
		status = "seeding"
	case complete:
		status = "complete"
	}

	return Snapshot{
		ID:              hash,
		InfoHash:        hash,
		Name:            name,
		SavePath:        m.downloadsDir,
		Status:          status,
		ProgressPct:     progress,
		DownloadedBytes: downloaded,
		TotalBytes:      total,
		UploadedBytes:   uploaded,
		DownloadBPS:     dlBPS,
		UploadBPS:       ulBPS,
		SeedingPolicy:   policy,
		SeedingStopped:  seedingStopped,
		FilterEnqueued:  isEnqueued,
		Paused:          isPaused,
	}
}

func (m *Manager) monitorLoop() {
	ticker := time.NewTicker(1 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			for _, t := range m.client.Torrents() {
				hash := t.InfoHash().HexString()
				m.mu.Lock()
				isPaused := m.paused[hash]
				isEnqueued := m.enqueued[hash]
				m.mu.Unlock()
				if isPaused {
					continue
				}

				complete := t.Info() != nil && t.Length() > 0 && t.BytesMissing() == 0
				m.applyPolicy(t, complete)

				snap := m.snapshotFor(t)
				_, _ = m.db.Exec(`
					UPDATE torrents SET
						name = ?, status = ?, progress_pct = ?, downloaded_bytes = ?, total_bytes = ?,
						uploaded_bytes = ?, download_bps = ?, upload_bps = ?, seeding_stopped = ?, updated_at = datetime('now')
					WHERE info_hash = ?
				`, snap.Name, snap.Status, snap.ProgressPct, snap.DownloadedBytes, snap.TotalBytes,
					snap.UploadedBytes, snap.DownloadBPS, snap.UploadBPS, boolToInt(snap.SeedingStopped), hash)

				// Strict Download-Before-Filter Gate:
				// Only enqueue .filter.json analysis once download reaches 100%!
				if complete && !isEnqueued {
					m.mu.Lock()
					m.enqueued[hash] = true
					m.mu.Unlock()
					go m.onTorrentComplete(hash, t.Name())
				}
			}
		}
	}
}

func (m *Manager) onTorrentComplete(infoHash, name string) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	// Ensure a "Downloads" library points at downloadsDir so finished videos appear immediately.
	var libID string
	err := m.db.QueryRowContext(ctx, `SELECT id FROM libraries WHERE path = ?`, m.downloadsDir).Scan(&libID)
	if err == sql.ErrNoRows {
		libID = uuid.NewString()
		_, _ = m.db.ExecContext(ctx,
			`INSERT INTO libraries (id, name, path, type) VALUES (?, 'Downloads', ?, 'movie')`,
			libID, m.downloadsDir,
		)
	}

	if libID == "" {
		return
	}
	if _, err := media.ScanLibrary(ctx, m.db, m.ffprobeBin, libID, m.downloadsDir, "movie"); err != nil {
		log.Printf("torrent completion scan warning (%s): %v", name, err)
	}

	// Enqueue .filter.json generation for every video missing a sidecar inside the downloads folder.
	rows, err := m.db.QueryContext(ctx, `
		SELECT id FROM media_files
		WHERE folder_path LIKE ? AND filter_status = 'missing'
	`, m.downloadsDir+"%")
	if err == nil {
		defer rows.Close()
		var fileIDs []string
		for rows.Next() {
			var fid string
			if err := rows.Scan(&fid); err == nil {
				fileIDs = append(fileIDs, fid)
			}
		}
		for _, fid := range fileIDs {
			if _, err := m.jobs.Enqueue(ctx, fid); err != nil {
				log.Printf("enqueue filter job warning for %s: %v", fid, err)
			}
		}
	}

	_, _ = m.db.ExecContext(ctx, `UPDATE torrents SET filter_enqueued = 1, updated_at = datetime('now') WHERE info_hash = ?`, infoHash)
	log.Printf("torrent complete (%s): seeding policy applied and .filter.json jobs enqueued", name)
}

// Close shuts down the monitor loop and embedded BitTorrent client.
func (m *Manager) Close() {
	close(m.stopCh)
	if m.client != nil {
		m.client.Close()
	}
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
