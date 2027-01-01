package filter

import (
	"bytes"
	"context"
	"database/sql"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/media"
)

//go:embed taxonomy.json
var taxonomyRaw []byte

// SubcategoryDef describes a fine-grained filter sub-category.
type SubcategoryDef struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	Desc      string `json:"desc"`
	Detection string `json:"detection"`
}

// CategoryDef describes a main filter category and its child sub-categories.
type CategoryDef struct {
	ID            string           `json:"id"`
	Label         string           `json:"label"`
	Desc          string           `json:"desc"`
	Detection     string           `json:"detection"`
	Subcategories []SubcategoryDef `json:"subcategories"`
}

// Taxonomy holds the full 12-category hierarchy loaded from taxonomy.json.
type Taxonomy struct {
	Version    string        `json:"version"`
	Categories []CategoryDef `json:"categories"`
}

// LoadedTaxonomy is the parsed canonical taxonomy.
var LoadedTaxonomy Taxonomy

// Categories lists all 12 main filter category IDs in canonical display order.
var Categories []string

// ValidRuleKeys contains all valid parent IDs and dotted parent.child IDs.
var ValidRuleKeys = map[string]bool{}

// TextAutoRuleKeys contains rule keys auto-detected in No-AI (transcript-only) mode.
var TextAutoRuleKeys = map[string]bool{}

func init() {
	if err := json.Unmarshal(taxonomyRaw, &LoadedTaxonomy); err != nil {
		panic(fmt.Sprintf("invalid embedded taxonomy.json: %v", err))
	}
	for _, cat := range LoadedTaxonomy.Categories {
		Categories = append(Categories, cat.ID)
		ValidRuleKeys[cat.ID] = true
		if cat.Detection == "text" {
			TextAutoRuleKeys[cat.ID] = true
		}
		for _, sub := range cat.Subcategories {
			dotted := cat.ID + "." + sub.ID
			ValidRuleKeys[dotted] = true
			if sub.Detection == "text" {
				TextAutoRuleKeys[dotted] = true
				TextAutoRuleKeys[cat.ID] = true
			}
		}
	}
}

// ValidActions lists allowed playback actions per category/sub-category.
var ValidActions = map[string]bool{
	"allow":         true,
	"mute":          true,
	"blur":          true,
	"blur_mute":     true,
	"blackout":      true,
	"blackout_mute": true,
	"skip":          true,
}

// ManifestMedia stores metadata describing the video tied to a .filter.json sidecar.
type ManifestMedia struct {
	Title        string `json:"title"`
	TMDBID       int    `json:"tmdb_id,omitempty"`
	RuntimeMS    int64  `json:"runtime_ms"`
	FileHash     string `json:"file_hash"`
	ReleaseLabel string `json:"release_label"`
}

// Segment represents a single flagged timestamp interval.
type Segment struct {
	ID          string  `json:"id"`
	StartMS     int64   `json:"start_ms"`
	EndMS       int64   `json:"end_ms"`
	Category    string  `json:"category"`
	Subcategory string  `json:"subcategory,omitempty"`
	Severity    string  `json:"severity"`
	Confidence  float64 `json:"confidence"`
	Source      string  `json:"source"` // manual | subtitle_scan | local_ai | imported
	Note        string  `json:"note"`
}

// AnalysisStats records which AI engine ran and how many scenes were flagged per category/sub-category.
type AnalysisStats struct {
	Engine        string         `json:"engine"`
	GridSize      int            `json:"grid_size,omitempty"`
	DurationSec   float64        `json:"duration_sec,omitempty"`
	TotalSegments int            `json:"total_segments"`
	Categories    map[string]int `json:"categories"`
	Subcategories map[string]int `json:"subcategories,omitempty"`
}

// Manifest is the portable .filter.json schema stored 1:1 alongside each video file.
type Manifest struct {
	SchemaVersion string         `json:"schema_version"`
	Media         ManifestMedia  `json:"media"`
	Status        string         `json:"status"` // generated_skeleton | subtitle_scanned | local_ai_analyzed | edited | verified
	GeneratedAt   string         `json:"generated_at"`
	UpdatedAt     string         `json:"updated_at"`
	Segments      []Segment      `json:"segments"`
	AnalysisStats *AnalysisStats `json:"analysis_stats,omitempty"`
}

// ReadManifest reads and parses a .filter.json file from disk.
func ReadManifest(path string) (*Manifest, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("parse filter manifest: %w", err)
	}
	if m.Segments == nil {
		m.Segments = []Segment{}
	}
	return &m, nil
}

// WriteManifest atomically writes a .filter.json file alongside its video.
func WriteManifest(path string, m *Manifest) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	if m.SchemaVersion == "" {
		m.SchemaVersion = "1.0"
	}
	now := time.Now().UTC().Format(time.RFC3339)
	if m.GeneratedAt == "" {
		m.GeneratedAt = now
	}
	m.UpdatedAt = now
	if m.Segments == nil {
		m.Segments = []Segment{}
	}

	sort.Slice(m.Segments, func(i, j int) bool {
		if m.Segments[i].StartMS == m.Segments[j].StartMS {
			return m.Segments[i].EndMS < m.Segments[j].EndMS
		}
		return m.Segments[i].StartMS < m.Segments[j].StartMS
	})

	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

var cueTimeRe = regexp.MustCompile(`(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{1,2}):(\d{2}):(\d{2})[,.](\d{3})`)

func parseTimeMS(h, m, s, ms string) int64 {
	hh, _ := strconv.ParseInt(h, 10, 64)
	mm, _ := strconv.ParseInt(m, 10, 64)
	ss, _ := strconv.ParseInt(s, 10, 64)
	mss, _ := strconv.ParseInt(ms, 10, 64)
	return ((hh*3600+mm*60+ss)*1000 + mss)
}

// ScanSubtitleFile scans a sidecar .srt or .vtt file for configured wordlist terms.
func ScanSubtitleFile(subPath string, terms []string, padBeforeMS, padAfterMS int64) []Segment {
	if len(terms) == 0 {
		return nil
	}
	raw, err := os.ReadFile(subPath)
	if err != nil {
		return nil
	}
	compiled := make([]*regexp.Regexp, 0, len(terms))
	for _, t := range terms {
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		if re, err := regexp.Compile(`(?i)\b` + regexp.QuoteMeta(t) + `\b`); err == nil {
			compiled = append(compiled, re)
		}
	}
	if len(compiled) == 0 {
		return nil
	}

	blocks := strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n\n")
	var out []Segment
	for _, blk := range blocks {
		lines := strings.Split(blk, "\n")
		var startMS, endMS int64
		matchedTime := false
		var textLines []string
		for _, ln := range lines {
			if m := cueTimeRe.FindStringSubmatch(ln); m != nil {
				startMS = parseTimeMS(m[1], m[2], m[3], m[4])
				endMS = parseTimeMS(m[5], m[6], m[7], m[8])
				matchedTime = true
				continue
			}
			if matchedTime {
				textLines = append(textLines, ln)
			}
		}
		if !matchedTime {
			continue
		}
		text := strings.Join(textLines, " ")
		for _, re := range compiled {
			if re.MatchString(text) {
				s := startMS - padBeforeMS
				if s < 0 {
					s = 0
				}
				out = append(out, Segment{
					ID:          "sub_" + uuid.NewString()[:8],
					StartMS:     s,
					EndMS:       endMS + padAfterMS,
					Category:    "language_religion",
					Subcategory: "strong_profanity",
					Severity:    "medium",
					Confidence:  0.85,
					Source:      "subtitle_scan",
					Note:        "Matched subtitle cue",
				})
				break
			}
		}
	}
	return out
}

// JobRunner executes async .filter.json generation jobs via Local AI worker or built-in fallback.
type JobRunner struct {
	db                 *sql.DB
	defaultURL         string
	httpClient         *http.Client
	mu                 sync.Mutex
	queue              chan string
	activeCancels      map[string]context.CancelFunc
	jobEngineOverrides map[string]string
	stopCh             chan struct{}
	initialized        bool
}

// NewJobRunner creates and starts a single-concurrency background job runner.
func NewJobRunner(conn *sql.DB, defaultAIWorkerURL string) *JobRunner {
	r := &JobRunner{
		db:                 conn,
		defaultURL:         strings.TrimRight(defaultAIWorkerURL, "/"),
		httpClient:         &http.Client{Timeout: 2 * time.Hour},
		queue:              make(chan string, 128),
		activeCancels:      make(map[string]context.CancelFunc),
		jobEngineOverrides: make(map[string]string),
		stopCh:             make(chan struct{}),
		initialized:        true,
	}
	go r.loop()
	return r
}

// Stop stops the job runner loop.
func (r *JobRunner) Stop() {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.initialized {
		close(r.stopCh)
		r.initialized = false
	}
}

// Enqueue creates a job record in SQLite and schedules async .filter.json generation.
func (r *JobRunner) Enqueue(ctx context.Context, mediaFileID string) (string, error) {
	return r.EnqueueWithEngine(ctx, mediaFileID, "")
}

// EnqueueWithEngine creates a job record with an optional per-job AI engine override.
func (r *JobRunner) EnqueueWithEngine(ctx context.Context, mediaFileID, engineOverride string) (string, error) {
	jobID := uuid.NewString()
	_, err := r.db.ExecContext(ctx,
		`INSERT INTO jobs (id, type, media_file_id, status, progress_pct) VALUES (?, 'ai_analyze', ?, 'queued', 0)`,
		jobID, mediaFileID,
	)
	if err != nil {
		return "", err
	}
	if strings.TrimSpace(engineOverride) != "" {
		r.mu.Lock()
		r.jobEngineOverrides[jobID] = strings.TrimSpace(engineOverride)
		r.mu.Unlock()
	}
	_, _ = r.db.ExecContext(ctx,
		`UPDATE media_files SET filter_status = 'queued' WHERE id = ?`,
		mediaFileID,
	)
	select {
	case r.queue <- jobID:
	default:
		log.Printf("job queue full; job %s stored in SQLite", jobID)
	}
	return jobID, nil
}

// DeleteJob cancels a job if active and removes it from the jobs table.
func (r *JobRunner) DeleteJob(jobID string) error {
	var status string
	if err := r.db.QueryRow(`SELECT status FROM jobs WHERE id = ?`, jobID).Scan(&status); err != nil {
		return fmt.Errorf("job not found")
	}
	if status == "queued" || status == "running" {
		_ = r.CancelJob(jobID)
	}
	_, _ = r.db.Exec(`DELETE FROM filter_cache WHERE job_id = ?`, jobID)
	_, err := r.db.Exec(`DELETE FROM jobs WHERE id = ?`, jobID)
	return err
}

// CancelJob cancels a queued or running job and notifies the AI worker to stop immediately.
func (r *JobRunner) CancelJob(jobID string) error {
	var fileID, status, filterPath string
	err := r.db.QueryRow(`
		SELECT COALESCE(j.media_file_id, ''), j.status, COALESCE(mf.filter_json_path, '')
		FROM jobs j
		LEFT JOIN media_files mf ON mf.id = j.media_file_id
		WHERE j.id = ?
	`, jobID).Scan(&fileID, &status, &filterPath)
	if err != nil {
		return fmt.Errorf("job not found")
	}
	if status != "queued" && status != "running" {
		return fmt.Errorf("job is already %s", status)
	}

	_, _ = r.db.Exec(`UPDATE jobs SET status = 'canceled', error_msg = 'Canceled by admin', updated_at = datetime('now') WHERE id = ?`, jobID)
	if fileID != "" {
		nextStatus := "missing"
		if filterPath != "" {
			if st, err := os.Stat(filterPath); err == nil && !st.IsDir() {
				nextStatus = "present"
			}
		}
		_, _ = r.db.Exec(`UPDATE media_files SET filter_status = ? WHERE id = ?`, nextStatus, fileID)
	}

	r.mu.Lock()
	cancelFn, ok := r.activeCancels[jobID]
	r.mu.Unlock()
	if ok && cancelFn != nil {
		cancelFn()
	}

	if workerURL := r.configuredAIWorkerURL(); workerURL != "" {
		go func() {
			c := &http.Client{Timeout: 5 * time.Second}
			resp, err := c.Post(workerURL+"/cancel/"+jobID, "application/json", nil)
			if err == nil {
				_ = resp.Body.Close()
			}
		}()
	}
	return nil
}

// RestartJob enqueues a fresh scene-filtering job for the same media file.
func (r *JobRunner) RestartJob(ctx context.Context, jobID string) (string, error) {
	var fileID string
	if err := r.db.QueryRowContext(ctx, `SELECT COALESCE(media_file_id, '') FROM jobs WHERE id = ?`, jobID).Scan(&fileID); err != nil || fileID == "" {
		return "", fmt.Errorf("job or media file not found")
	}
	return r.Enqueue(ctx, fileID)
}

func (r *JobRunner) maxConcurrentJobs() int {
	workerURL := strings.TrimSpace(r.aiSetting("ai_worker_url"))
	if workerURL == "" {
		workerURL = r.defaultURL
	}
	engine := strings.ToLower(strings.TrimSpace(r.aiSetting("ai_engine")))
	isSubtitleOnly := engine == "none" || workerURL == ""

	if isSubtitleOnly {
		v := r.aiSetting("subtitle_job_concurrency")
		if v == "" {
			v = os.Getenv("CD_SUBTITLE_JOB_CONCURRENCY")
		}
		n, _ := strconv.Atoi(strings.TrimSpace(v))
		if n < 1 {
			return 2
		}
		if n > 8 {
			return 8
		}
		return n
	}

	v := r.aiSetting("ai_job_concurrency")
	if v == "" {
		v = os.Getenv("CD_JOB_CONCURRENCY")
	}
	n, _ := strconv.Atoi(strings.TrimSpace(v))
	if n < 1 {
		return 1
	}
	if n > 4 {
		return 4
	}
	return n
}

func (r *JobRunner) loop() {
	var activeMu sync.Mutex
	active := 0
	doneCh := make(chan struct{}, 16)

	for {
		activeMu.Lock()
		curActive := active
		activeMu.Unlock()

		if curActive >= r.maxConcurrentJobs() {
			select {
			case <-r.stopCh:
				return
			case <-doneCh:
				activeMu.Lock()
				if active > 0 {
					active--
				}
				activeMu.Unlock()
			}
			continue
		}

		select {
		case <-r.stopCh:
			return
		case <-doneCh:
			activeMu.Lock()
			if active > 0 {
				active--
			}
			activeMu.Unlock()
		case jobID := <-r.queue:
			activeMu.Lock()
			active++
			activeMu.Unlock()
			go func(id string) {
				defer func() {
					doneCh <- struct{}{}
				}()
				r.processJob(id)
			}(jobID)
		}
	}
}

func (r *JobRunner) configuredAIWorkerURL() string {
	var v string
	_ = r.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'ai_worker_url'`).Scan(&v)
	v = strings.TrimRight(strings.TrimSpace(v), "/")
	if v != "" {
		return v
	}
	return r.defaultURL
}

func (r *JobRunner) aiWorkerURLForEngine(engineOverride string) string {
	eff := strings.ToLower(strings.TrimSpace(engineOverride))
	if eff == "none" {
		return ""
	}
	if eff == "" {
		engine := strings.ToLower(r.aiSetting("ai_engine"))
		if engine == "none" {
			return ""
		}
		if engine == "" && os.Getenv("CD_AI_MODE") == "none" {
			return ""
		}
	}
	return r.configuredAIWorkerURL()
}

func (r *JobRunner) aiWorkerURL() string {
	return r.aiWorkerURLForEngine("")
}

func buildManifestStats(engine string, gridSize int, durationSec float64, m *Manifest) *AnalysisStats {
	cats := map[string]int{}
	subs := map[string]int{}
	segs := []Segment{}
	if m != nil {
		segs = m.Segments
	}
	for _, s := range segs {
		cats[s.Category]++
		if s.Subcategory != "" {
			subs[s.Category+"."+s.Subcategory]++
		}
	}
	return &AnalysisStats{
		Engine:        engine,
		GridSize:      gridSize,
		DurationSec:   durationSec,
		TotalSegments: len(segs),
		Categories:    cats,
		Subcategories: subs,
	}
}

func (r *JobRunner) processJob(jobID string) {
	var fileID, curStatus string
	if err := r.db.QueryRow(`SELECT COALESCE(media_file_id, ''), status FROM jobs WHERE id = ?`, jobID).Scan(&fileID, &curStatus); err != nil || fileID == "" {
		return
	}
	if curStatus == "canceled" {
		return
	}

	jobCtx, cancel := context.WithCancel(context.Background())
	r.mu.Lock()
	r.activeCancels[jobID] = cancel
	engineOverride := r.jobEngineOverrides[jobID]
	r.mu.Unlock()
	defer func() {
		cancel()
		r.mu.Lock()
		delete(r.activeCancels, jobID)
		delete(r.jobEngineOverrides, jobID)
		r.mu.Unlock()
	}()

	startedAt := time.Now()
	_, _ = r.db.Exec(`UPDATE jobs SET status = 'running', progress_pct = 5, stage = 'Preparing media...', started_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`, jobID)
	_, _ = r.db.Exec(`UPDATE media_files SET filter_status = 'analyzing' WHERE id = ?`, fileID)

	var (
		filePath, filterPath, fileHash, title, subJSON string
		runtimeMS                                      int64
	)
	err := r.db.QueryRow(`
		SELECT mf.file_path, mf.filter_json_path, mf.file_hash, mi.title, mi.runtime_ms, mf.subtitle_tracks_json
		FROM media_files mf
		JOIN media_items mi ON mi.id = mf.media_item_id
		WHERE mf.id = ?
	`, fileID).Scan(&filePath, &filterPath, &fileHash, &title, &runtimeMS, &subJSON)
	if err != nil {
		r.failJob(jobID, fileID, fmt.Sprintf("load media file: %v", err))
		return
	}
	if filterPath == "" {
		filterPath = media.FilterJSONPath(filePath)
	}

	// Load configured wordlist terms
	terms := []string{}
	rows, err := r.db.Query(`SELECT term FROM wordlists WHERE enabled = 1`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var t string
			if err := rows.Scan(&t); err == nil {
				terms = append(terms, t)
			}
		}
	}

	// 1. Try Local AI Worker microservice if configured (unless job explicitly requested "none")
	explicitAI := strings.TrimSpace(engineOverride) != "" && strings.ToLower(strings.TrimSpace(engineOverride)) != "none"
	if workerURL := r.aiWorkerURLForEngine(engineOverride); workerURL != "" {
		_, _ = r.db.Exec(`UPDATE jobs SET progress_pct = 10, stage = 'Starting AI worker...', updated_at = datetime('now') WHERE id = ?`, jobID)
		manifest, err := r.callAIWorker(jobCtx, jobID, fileID, workerURL, filePath, filterPath, title, fileHash, runtimeMS, terms, engineOverride)
		if jobCtx.Err() == context.Canceled {
			return
		}
		if err == nil && manifest != nil {
			eng := NormalizeEngine(engineOverride)
			if eng == "" {
				eng = NormalizeEngine(r.aiSetting("ai_engine"))
			}
			if eng == "" {
				eng = "ollama"
			}
			if manifest.AnalysisStats == nil {
				gs, _ := strconv.Atoi(r.aiSetting("ai_grid_size"))
				manifest.AnalysisStats = buildManifestStats(eng, gs, time.Since(startedAt).Seconds(), manifest)
			}
			if err := WriteManifest(filterPath, manifest); err != nil {
				r.failJob(jobID, fileID, fmt.Sprintf("write manifest: %v", err))
				return
			}
			r.completeJob(jobID, fileID, filterPath, eng, manifest)
			return
		}
		if explicitAI {
			r.failJob(jobID, fileID, fmt.Sprintf("ai-worker error: %v", err))
			return
		}
		log.Printf("ai-worker unavailable (%v); falling back to built-in scanner for %s", err, filePath)
	} else if explicitAI {
		r.failJob(jobID, fileID, "ai-worker URL is not configured")
		return
	}

	// 2. Built-in fallback (No-AI mode or worker offline): scan sidecar subtitle tracks + emit valid .filter.json
	_, _ = r.db.Exec(`UPDATE jobs SET progress_pct = 35, stage = 'Scanning subtitles & wordlist (No-AI)...', updated_at = datetime('now') WHERE id = ?`, jobID)
	var subs []media.SubtitleTrack
	_ = json.Unmarshal([]byte(subJSON), &subs)

	disabledSet := map[string]bool{}
	for _, df := range r.disabledFilters() {
		disabledSet[df] = true
	}
	scanSubs := !disabledSet["language_religion"]

	var segments []Segment
	totalSubs := len(subs)
	if scanSubs {
		for idx, st := range subs {
			if st.External && st.Path != "" {
				segments = append(segments, ScanSubtitleFile(st.Path, terms, 150, 200)...)
			}
			if totalSubs > 0 {
				pct := 35.0 + (float64(idx+1)/float64(totalSubs))*45.0
				_, _ = r.db.Exec(`UPDATE jobs SET progress_pct = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'`, pct, jobID)
			}
		}
	}
	_, _ = r.db.Exec(`UPDATE jobs SET progress_pct = 85, stage = 'Writing .filter.json manifest...', updated_at = datetime('now') WHERE id = ? AND status = 'running'`, jobID)

	status := "generated_skeleton"
	if len(segments) > 0 {
		status = "subtitle_scanned"
	}

	manifest := &Manifest{
		SchemaVersion: "2.0",
		Media: ManifestMedia{
			Title:     title,
			RuntimeMS: runtimeMS,
			FileHash:  fileHash,
		},
		Status:   status,
		Segments: segments,
	}
	manifest.AnalysisStats = buildManifestStats("none (subtitles only)", 0, time.Since(startedAt).Seconds(), manifest)
	if err := WriteManifest(filterPath, manifest); err != nil {
		r.failJob(jobID, fileID, fmt.Sprintf("write manifest: %v", err))
		return
	}
	r.completeJob(jobID, fileID, filterPath, "none", manifest)
}

func (r *JobRunner) aiSetting(key string) string {
	var v string
	_ = r.db.QueryRow(`SELECT value FROM app_settings WHERE key = ?`, key).Scan(&v)
	return strings.TrimSpace(v)
}

func (r *JobRunner) disabledFilters() []string {
	raw := r.aiSetting("ai_disabled_filters")
	if raw == "" {
		return []string{}
	}
	var out []string
	if json.Unmarshal([]byte(raw), &out) != nil || out == nil {
		return []string{}
	}
	return out
}

func (r *JobRunner) ollamaOverrides() (string, string, int) {
	u := r.aiSetting("ollama_url")
	m := r.aiSetting("ollama_model")
	iv := r.aiSetting("ai_sample_interval_sec")
	interval, _ := strconv.Atoi(iv)
	return u, m, interval
}

func (r *JobRunner) callAIWorker(ctx context.Context, jobID, fileID, workerURL, filePath, outputPath, title, fileHash string, runtimeMS int64, terms []string, engineOverride string) (*Manifest, error) {
	ollamaURL, ollamaModel, sampleInterval := r.ollamaOverrides()
	gridSize, _ := strconv.Atoi(r.aiSetting("ai_grid_size"))
	concurrency, _ := strconv.Atoi(r.aiSetting("ai_concurrency"))
	onnxConcurrency, _ := strconv.Atoi(r.aiSetting("ai_onnx_concurrency"))
	ollamaConcurrency, _ := strconv.Atoi(r.aiSetting("ai_ollama_concurrency"))
	apiConcurrency, _ := strconv.Atoi(r.aiSetting("ai_api_concurrency"))
	extractConcurrency, _ := strconv.Atoi(r.aiSetting("ai_extract_concurrency"))
	sceneThresh, errScene := strconv.ParseFloat(r.aiSetting("ai_scene_threshold"), 64)
	if errScene != nil {
		sceneThresh = -1
	}
	confThresh, _ := strconv.ParseFloat(r.aiSetting("ai_confidence_threshold"), 64)
	flashThresh, _ := strconv.ParseFloat(r.aiSetting("ai_flash_threshold"), 64)
	effectiveEngine := strings.TrimSpace(engineOverride)
	if effectiveEngine == "" {
		effectiveEngine = r.aiSetting("ai_engine")
	}

	prefilteredSegments := []Segment{}
	if NormalizeEngine(effectiveEngine) == "hybrid" {
		if cachedRaw, cachedRT, _, ok := GetCachedFilter(r.db, fileID, "onnx"); ok {
			diff := runtimeMS - cachedRT
			if diff < 0 {
				diff = -diff
			}
			if runtimeMS == 0 || cachedRT == 0 || diff <= 3000 {
				var cm Manifest
				if json.Unmarshal([]byte(cachedRaw), &cm) == nil {
					for _, seg := range cm.Segments {
						if seg.Category != "sensory_medical" && seg.Category != "profanity_blasphemy" {
							prefilteredSegments = append(prefilteredSegments, seg)
						}
					}
				}
			}
		}
	}

	payload := map[string]any{
		"job_id":               jobID,
		"video_path":           filePath,
		"output_path":          outputPath,
		"title":                title,
		"file_hash":            fileHash,
		"runtime_ms":           runtimeMS,
		"wordlist":             terms,
		"ollama_url":           ollamaURL,
		"ollama_model":         ollamaModel,
		"sample_interval_sec":  sampleInterval,
		"ai_engine":            effectiveEngine,
		"grid_size":            gridSize,
		"concurrency":          concurrency,
		"onnx_concurrency":     onnxConcurrency,
		"ollama_concurrency":   ollamaConcurrency,
		"api_concurrency":      apiConcurrency,
		"extract_concurrency":  extractConcurrency,
		"scene_threshold":      sceneThresh,
		"confidence_threshold": confThresh,
		"flash_threshold":      flashThresh,
		"external_api_url":     r.aiSetting("external_api_url"),
		"external_api_key":     r.aiSetting("external_api_key"),
		"external_api_model":   r.aiSetting("external_api_model"),
		"prefiltered_segments": prefilteredSegments,
		"disabled_filters":     r.disabledFilters(),
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}

	// Poll ai-worker /progress/{jobID} every 1.5s with fractional progress & heartbeat
	pollStop := make(chan struct{})
	defer close(pollStop)
	go func() {
		client := &http.Client{Timeout: 3 * time.Second}
		ticker := time.NewTicker(1500 * time.Millisecond)
		defer ticker.Stop()
		lastPct := 10.0
		lastStage := ""
		for {
			select {
			case <-ctx.Done():
				return
			case <-pollStop:
				return
			case <-ticker.C:
				resp, err := client.Get(workerURL + "/progress/" + jobID)
				if err != nil {
					continue
				}
				var p struct {
					ProgressPct float64 `json:"progress_pct"`
					Stage       string  `json:"stage"`
				}
				if err := json.NewDecoder(resp.Body).Decode(&p); err == nil {
					nextPct := p.ProgressPct
					if nextPct > 99.0 {
						nextPct = 99.0
					}
					if nextPct > lastPct || (p.Stage != "" && p.Stage != lastStage) {
						if nextPct > lastPct {
							lastPct = nextPct
						}
						if p.Stage != "" {
							lastStage = p.Stage
						}
						_, _ = r.db.Exec(
							`UPDATE jobs SET progress_pct = ?, stage = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'`,
							lastPct, lastStage, jobID,
						)
					}
				}
				_ = resp.Body.Close()
			}
		}
	}()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, workerURL+"/analyze", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := r.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("ai-worker returned %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	var m Manifest
	if err := json.NewDecoder(resp.Body).Decode(&m); err != nil {
		return nil, err
	}
	return &m, nil
}

func (r *JobRunner) completeJob(jobID, fileID, filterPath, engineUsed string, manifest *Manifest) {
	now := time.Now().UTC().Format(time.RFC3339)
	statsJSON := ""
	if manifest != nil && manifest.AnalysisStats != nil {
		if b, err := json.Marshal(manifest.AnalysisStats); err == nil {
			statsJSON = string(b)
		}
	}
	_, _ = r.db.Exec(`UPDATE jobs SET status = 'completed', progress_pct = 100, stage = 'Completed', stats_json = ?, updated_at = datetime('now') WHERE id = ?`, statsJSON, jobID)
	_, _ = r.db.Exec(`UPDATE media_files SET filter_json_path = ?, filter_status = 'present', filter_updated_at = ? WHERE id = ?`, filterPath, now, fileID)
	if manifest != nil {
		SaveFilterCache(r.db, fileID, engineUsed, jobID, manifest)
	}
}

// NormalizeEngine normalizes an AI engine name for filter_cache keys.
func NormalizeEngine(engine string) string {
	e := strings.ToLower(strings.TrimSpace(engine))
	switch {
	case strings.HasPrefix(e, "hybrid"):
		return "hybrid"
	case strings.HasPrefix(e, "onnx"):
		return "onnx"
	case strings.HasPrefix(e, "ollama"):
		return "ollama"
	case strings.HasPrefix(e, "external"):
		return "external"
	case strings.HasPrefix(e, "none"):
		return "none"
	default:
		return e
	}
}

// ResolveMediaKey returns a stable cache key (TMDB movie/episode ID or file hash) plus runtimeMS and filterPath.
func ResolveMediaKey(db *sql.DB, fileID string) (mediaKey string, runtimeMS int64, filterPath string) {
	var (
		fileHash, itemType, parentID string
		seasonNum, episodeNum        sql.NullInt64
		tmdbID                       int64
	)
	err := db.QueryRow(`
		SELECT COALESCE(mf.filter_json_path, ''), COALESCE(mf.file_hash, ''),
		       mi.type, COALESCE(mi.parent_id, ''), mi.season_num, mi.episode_num,
		       mi.runtime_ms, COALESCE(tm.tmdb_id, 0)
		FROM media_files mf
		JOIN media_items mi ON mi.id = mf.media_item_id
		LEFT JOIN tmdb_metadata tm ON tm.media_item_id = mi.id
		WHERE mf.id = ?
	`, fileID).Scan(&filterPath, &fileHash, &itemType, &parentID, &seasonNum, &episodeNum, &runtimeMS, &tmdbID)
	if err != nil {
		return "file:" + fileID, 0, ""
	}
	if itemType == "episode" && tmdbID == 0 && parentID != "" {
		// Check parent (season) and grandparent (series) for tmdb_id
		var grandParentID string
		var pTMDB int64
		if db.QueryRow(`
			SELECT COALESCE(mi.parent_id, ''), COALESCE(tm.tmdb_id, 0)
			FROM media_items mi
			LEFT JOIN tmdb_metadata tm ON tm.media_item_id = mi.id
			WHERE mi.id = ?
		`, parentID).Scan(&grandParentID, &pTMDB) == nil {
			if pTMDB > 0 {
				tmdbID = pTMDB
			} else if grandParentID != "" {
				_ = db.QueryRow(`SELECT COALESCE(tmdb_id, 0) FROM tmdb_metadata WHERE media_item_id = ?`, grandParentID).Scan(&tmdbID)
			}
		}
	}
	if tmdbID > 0 {
		if itemType == "episode" && seasonNum.Valid && episodeNum.Valid {
			return fmt.Sprintf("tmdb:tv:%d:s%d:e%d", tmdbID, seasonNum.Int64, episodeNum.Int64), runtimeMS, filterPath
		}
		return fmt.Sprintf("tmdb:%s:%d", itemType, tmdbID), runtimeMS, filterPath
	}
	if fileHash != "" {
		return "hash:" + fileHash, runtimeMS, filterPath
	}
	return "file:" + fileID, runtimeMS, filterPath
}

// SaveFilterCache persists a manifest under (media_key, engine) for instant reuse.
func SaveFilterCache(db *sql.DB, fileID, engine, jobID string, manifest *Manifest) {
	eng := NormalizeEngine(engine)
	if eng == "" || manifest == nil {
		return
	}
	mediaKey, runtimeMS, _ := ResolveMediaKey(db, fileID)
	if runtimeMS == 0 {
		runtimeMS = manifest.Media.RuntimeMS
	}
	b, err := json.Marshal(manifest)
	if err != nil {
		return
	}
	_, _ = db.Exec(`
		INSERT INTO filter_cache (media_key, engine, runtime_ms, manifest_json, job_id, updated_at)
		VALUES (?, ?, ?, ?, ?, datetime('now'))
		ON CONFLICT(media_key, engine) DO UPDATE SET
			runtime_ms = excluded.runtime_ms,
			manifest_json = excluded.manifest_json,
			job_id = excluded.job_id,
			updated_at = datetime('now')
	`, mediaKey, eng, runtimeMS, string(b), jobID)
}

// GetCachedFilter looks up a cached manifest for (fileID, engine).
func GetCachedFilter(db *sql.DB, fileID, engine string) (manifestJSON string, cachedRuntimeMS int64, mediaKey string, ok bool) {
	eng := NormalizeEngine(engine)
	if eng == "" {
		return "", 0, "", false
	}
	mediaKey, _, _ = ResolveMediaKey(db, fileID)
	err := db.QueryRow(`
		SELECT manifest_json, runtime_ms FROM filter_cache WHERE media_key = ? AND engine = ?
	`, mediaKey, eng).Scan(&manifestJSON, &cachedRuntimeMS)
	if err != nil || manifestJSON == "" {
		return "", 0, mediaKey, false
	}
	return manifestJSON, cachedRuntimeMS, mediaKey, true
}

// ListCachedEngines returns the list of engines with cached manifests for fileID.
func ListCachedEngines(db *sql.DB, fileID string) []string {
	mediaKey, _, _ := ResolveMediaKey(db, fileID)
	rows, err := db.Query(`SELECT engine FROM filter_cache WHERE media_key = ? ORDER BY updated_at DESC`, mediaKey)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := []string{}
	for rows.Next() {
		var eng string
		if rows.Scan(&eng) == nil && eng != "" {
			out = append(out, eng)
		}
	}
	return out
}

func (r *JobRunner) failJob(jobID, fileID, msg string) {
	log.Printf("job %s failed: %s", jobID, msg)
	_, _ = r.db.Exec(`UPDATE jobs SET status = 'failed', error_msg = ?, updated_at = datetime('now') WHERE id = ?`, msg, jobID)
	_, _ = r.db.Exec(`UPDATE media_files SET filter_status = 'error' WHERE id = ?`, fileID)
}

// RecheckResult describes the outcome of a targeted AI false-positive review.
type RecheckResult struct {
	AIUsed      bool      `json:"ai_used"`
	Confirmed   bool      `json:"confirmed"`
	Removed     bool      `json:"removed"`
	Explanation string    `json:"explanation"`
	Manifest    *Manifest `json:"manifest,omitempty"`
}

// RemoveSegment deletes a segment by ID from a .filter.json manifest on disk.
func RemoveSegment(filterPath, segID string) (*Manifest, bool, error) {
	m, err := ReadManifest(filterPath)
	if err != nil {
		return nil, false, err
	}
	kept := make([]Segment, 0, len(m.Segments))
	found := false
	for _, seg := range m.Segments {
		if seg.ID == segID {
			found = true
			continue
		}
		kept = append(kept, seg)
	}
	if !found {
		return m, false, nil
	}
	m.Segments = kept
	m.Status = "edited"
	if err := WriteManifest(filterPath, m); err != nil {
		return nil, false, err
	}
	return m, true, nil
}

// RecheckSegment asks ai-worker to re-verify a single flagged segment using higher-density sampling.
// If the AI concludes the segment is a false positive, it is automatically removed from the manifest.
func (r *JobRunner) RecheckSegment(ctx context.Context, filePath, filterPath, segID string) (*RecheckResult, error) {
	m, err := ReadManifest(filterPath)
	if err != nil {
		return nil, err
	}
	var target *Segment
	for i := range m.Segments {
		if m.Segments[i].ID == segID {
			target = &m.Segments[i]
			break
		}
	}
	if target == nil {
		return nil, fmt.Errorf("segment %s not found", segID)
	}

	var aiMode string
	_ = r.db.QueryRowContext(ctx, `SELECT value FROM app_settings WHERE key = 'ai_mode'`).Scan(&aiMode)
	workerURL := r.aiWorkerURL()
	if strings.TrimSpace(aiMode) == "none" || workerURL == "" {
		return &RecheckResult{
			AIUsed:      false,
			Confirmed:   true,
			Removed:     false,
			Explanation: "Local AI worker is not active (No-AI mode). You can dismiss this segment manually if you know it is safe.",
			Manifest:    m,
		}, nil
	}

	ollamaURL, ollamaModel, _ := r.ollamaOverrides()
	payload := map[string]any{
		"video_path":   filePath,
		"start_sec":    float64(target.StartMS) / 1000.0,
		"end_sec":      float64(target.EndMS) / 1000.0,
		"category":     target.Category,
		"subcategory":  target.Subcategory,
		"note":         target.Note,
		"ollama_url":   ollamaURL,
		"ollama_model": ollamaModel,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, workerURL+"/recheck", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")

	client := &http.Client{Timeout: 120 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("ai-worker unavailable: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 2048))
		return nil, fmt.Errorf("ai-worker returned %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
	}
	var workerRes struct {
		AIUsed      bool   `json:"ai_used"`
		Confirmed   bool   `json:"confirmed"`
		Explanation string `json:"explanation"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&workerRes); err != nil {
		return nil, err
	}

	res := &RecheckResult{
		AIUsed:      workerRes.AIUsed,
		Confirmed:   workerRes.Confirmed,
		Removed:     false,
		Explanation: workerRes.Explanation,
		Manifest:    m,
	}
	if workerRes.AIUsed && !workerRes.Confirmed {
		updated, removed, err := RemoveSegment(filterPath, segID)
		if err != nil {
			return nil, err
		}
		res.Removed = removed
		res.Manifest = updated
	}
	return res, nil
}

