package stream

import (
	"bytes"
	"context"
	"fmt"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Mode represents the 3-tier streaming decision.
type Mode string

const (
	ModeDirectPlay Mode = "direct_play"
	ModeRemux      Mode = "remux"
	ModeTranscode  Mode = "transcode"
)

// Decision holds the chosen playback mode and human-readable reason.
type Decision struct {
	Mode   Mode   `json:"mode"`
	Reason string `json:"reason"`
}

// ClientCaps describes browser/TV decoding capabilities reported by the client.
type ClientCaps struct {
	SupportsHEVC bool
	SupportsAV1  bool
	SupportsVP9  bool
}

// DecidePlayback determines Direct Play vs. Remux vs. Full Transcode to minimize CPU usage.
func DecidePlayback(container, videoCodec string, audioCodecs []string, caps ClientCaps) Decision {
	c := strings.ToLower(container)
	v := strings.ToLower(videoCodec)

	// Container check for native browser HTML5 <video> Direct Play.
	directContainer := c == "mp4" || c == "mov" || c == "m4v" || c == "webm"
	if strings.Contains(c, "matroska") || c == "mkv" || c == "avi" || c == "wmv" || c == "mpegts" || c == "ts" {
		directContainer = false
	}

	videoCompatible := false
	switch v {
	case "h264", "avc", "avc1":
		videoCompatible = true
	case "hevc", "h265":
		videoCompatible = caps.SupportsHEVC
	case "vp9":
		videoCompatible = caps.SupportsVP9
	case "av1":
		videoCompatible = caps.SupportsAV1
	case "":
		// Unknown probe info (e.g. ffprobe absent): try direct play for mp4/webm/mov.
		if directContainer {
			return Decision{Mode: ModeDirectPlay, Reason: "Browser-native container (unprobed codecs)"}
		}
		return Decision{Mode: ModeTranscode, Reason: "Unknown codecs in non-native container"}
	}

	audioCompatible := true
	for _, a := range audioCodecs {
		al := strings.ToLower(a)
		if al != "aac" && al != "mp3" && al != "opus" && al != "vorbis" && al != "flac" {
			audioCompatible = false
			break
		}
	}

	if directContainer && videoCompatible && audioCompatible {
		return Decision{Mode: ModeDirectPlay, Reason: fmt.Sprintf("Native %s (%s)", c, v)}
	}
	if videoCompatible {
		if !directContainer && !audioCompatible {
			return Decision{Mode: ModeRemux, Reason: fmt.Sprintf("Copy %s video, remux %s and transcode audio to AAC", v, c)}
		}
		if !directContainer {
			return Decision{Mode: ModeRemux, Reason: fmt.Sprintf("Copy %s video, remux %s container to HLS", v, c)}
		}
		return Decision{Mode: ModeRemux, Reason: fmt.Sprintf("Copy %s video, transcode audio to AAC", v)}
	}
	return Decision{Mode: ModeTranscode, Reason: fmt.Sprintf("Transcode %s video to H.264 HLS", v)}
}

// Session tracks a running FFmpeg HLS transcode/remux process.
type Session struct {
	ID         string
	FileID     string
	FilePath   string
	Mode       Mode
	Dir        string
	StartSec   float64
	LastAccess time.Time

	cmd    *exec.Cmd
	cancel context.CancelFunc
}

// Manager owns all active HLS sessions and handles cleanup.
type Manager struct {
	ffmpegBin string
	workDir   string
	hwAccel   string

	mu       sync.Mutex
	sessions map[string]*Session
}

// NewManager creates a streaming Manager and ensures the temp HLS directory exists.
func NewManager(ffmpegBin, workDir, hwAccel string) (*Manager, error) {
	if err := os.MkdirAll(workDir, 0o755); err != nil {
		return nil, fmt.Errorf("create hls work dir: %w", err)
	}
	m := &Manager{
		ffmpegBin: ffmpegBin,
		workDir:   workDir,
		hwAccel:   strings.ToLower(hwAccel),
		sessions:  make(map[string]*Session),
	}
	go m.reapLoop()
	return m, nil
}

// StartHLSSession spawns FFmpeg to produce an on-the-fly HLS stream and waits
// briefly for index.m3u8 to appear on disk.
func (m *Manager) StartHLSSession(fileID, filePath string, mode Mode, startSec float64) (*Session, error) {
	if startSec < 0 {
		startSec = 0
	}

	sessionID := uuid.NewString()
	dir := filepath.Join(m.workDir, sessionID)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create session dir: %w", err)
	}

	playlistPath := filepath.Join(dir, "index.m3u8")
	segmentPattern := filepath.Join(dir, "seg_%05d.ts")

	args := []string{"-hide_banner", "-loglevel", "warning"}
	if startSec > 0 {
		args = append(args, "-ss", fmt.Sprintf("%.3f", startSec))
	}
	args = append(args, "-i", filePath)

	// Map first video stream and first optional audio stream.
	args = append(args, "-map", "0:v:0", "-map", "0:a:0?")

	if mode == ModeRemux {
		args = append(args, "-c:v", "copy")
	} else {
		args = append(args, m.videoEncoderArgs()...)
	}

	args = append(args,
		"-c:a", "aac",
		"-ac", "2",
		"-b:a", "192k",
		"-f", "hls",
		"-hls_time", "4",
		"-hls_list_size", "0",
		"-hls_playlist_type", "event",
		"-hls_flags", "independent_segments+append_list",
		"-hls_segment_filename", segmentPattern,
		playlistPath,
	)

	ctx, cancel := context.WithCancel(context.Background())
	cmd := exec.CommandContext(ctx, m.ffmpegBin, args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr

	if err := cmd.Start(); err != nil {
		cancel()
		_ = os.RemoveAll(dir)
		return nil, fmt.Errorf("start ffmpeg: %w", err)
	}

	sess := &Session{
		ID:         sessionID,
		FileID:     fileID,
		FilePath:   filePath,
		Mode:       mode,
		Dir:        dir,
		StartSec:   startSec,
		LastAccess: time.Now(),
		cmd:        cmd,
		cancel:     cancel,
	}

	m.mu.Lock()
	m.sessions[sessionID] = sess
	m.mu.Unlock()

	// Monitor exit cleanly.
	go func() {
		if err := cmd.Wait(); err != nil && ctx.Err() == nil {
			log.Printf("ffmpeg session %s exited with error: %v (%s)", sessionID, err, strings.TrimSpace(stderr.String()))
		}
	}()

	// Wait up to 10s for the initial playlist + first segment.
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if data, err := os.ReadFile(playlistPath); err == nil && strings.Contains(string(data), ".ts") {
			return sess, nil
		}
		if cmd.ProcessState != nil && cmd.ProcessState.Exited() {
			m.StopSession(sessionID)
			return nil, fmt.Errorf("ffmpeg exited early: %s", strings.TrimSpace(stderr.String()))
		}
		time.Sleep(150 * time.Millisecond)
	}

	return sess, nil
}

func (m *Manager) videoEncoderArgs() []string {
	switch m.hwAccel {
	case "videotoolbox":
		return []string{"-c:v", "h264_videotoolbox", "-b:v", "6M", "-pix_fmt", "yuv420p"}
	case "nvenc":
		return []string{"-c:v", "h264_nvenc", "-preset", "p4", "-cq", "23", "-pix_fmt", "yuv420p"}
	case "qsv":
		return []string{"-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "23"}
	default:
		// Reliable CPU software fallback with low latency.
		return []string{
			"-c:v", "libx264",
			"-preset", "veryfast",
			"-crf", "22",
			"-pix_fmt", "yuv420p",
			"-g", "96",
			"-keyint_min", "96",
			"-sc_threshold", "0",
		}
	}
}

// GetSession returns an active session and updates its LastAccess timestamp.
func (m *Manager) GetSession(sessionID string) (*Session, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	sess, ok := m.sessions[sessionID]
	if ok {
		sess.LastAccess = time.Now()
	}
	return sess, ok
}

// StopSession terminates FFmpeg and deletes the session's temporary segments.
func (m *Manager) StopSession(sessionID string) {
	m.mu.Lock()
	sess, ok := m.sessions[sessionID]
	if ok {
		delete(m.sessions, sessionID)
	}
	m.mu.Unlock()

	if !ok {
		return
	}
	sess.cancel()
	if sess.cmd != nil && sess.cmd.Process != nil {
		_ = sess.cmd.Process.Kill()
	}
	_ = os.RemoveAll(sess.Dir)
}

// CloseAll shuts down all active FFmpeg sessions on server exit.
func (m *Manager) CloseAll() {
	m.mu.Lock()
	ids := make([]string, 0, len(m.sessions))
	for id := range m.sessions {
		ids = append(ids, id)
	}
	m.mu.Unlock()
	for _, id := range ids {
		m.StopSession(id)
	}
}

func (m *Manager) reapLoop() {
	ticker := time.NewTicker(1 * time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		cutoff := time.Now().Add(-5 * time.Minute)
		m.mu.Lock()
		var stale []string
		for id, s := range m.sessions {
			if s.LastAccess.Before(cutoff) {
				stale = append(stale, id)
			}
		}
		m.mu.Unlock()
		for _, id := range stale {
			m.StopSession(id)
		}
	}
}

// ExtractSubtitleVTT converts an embedded subtitle stream or external subtitle file into WebVTT bytes.
func (m *Manager) ExtractSubtitleVTT(ctx context.Context, inputPath string, streamIndex int, external bool) ([]byte, error) {
	if external && strings.EqualFold(filepath.Ext(inputPath), ".vtt") {
		return os.ReadFile(inputPath)
	}

	subCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
	defer cancel()

	args := []string{"-hide_banner", "-loglevel", "error", "-i", inputPath}
	if !external {
		args = append(args, "-map", "0:"+strconv.Itoa(streamIndex))
	}
	args = append(args, "-f", "webvtt", "pipe:1")

	cmd := exec.CommandContext(subCtx, m.ffmpegBin, args...)
	var out, errBuf bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &errBuf
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("subtitle extract failed: %w (%s)", err, strings.TrimSpace(errBuf.String()))
	}
	return out.Bytes(), nil
}
