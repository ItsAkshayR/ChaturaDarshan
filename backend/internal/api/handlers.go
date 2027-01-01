package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/google/uuid"

	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/auth"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/config"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/filter"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/media"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/stream"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/tmdb"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/torrent"
)

const (
	sessionCookieName = "cd_session"
	deviceCookieName  = "cd_device"
)

type ctxKey string

const userCtxKey ctxKey = "auth_user"

// AuthUser represents the authenticated user attached to a request context.
type AuthUser struct {
	ID                  string `json:"id"`
	Username            string `json:"username"`
	Role                string `json:"role"`
	OnboardingCompleted bool   `json:"onboarding_completed"`
	Theme               string `json:"theme"`
	HasPIN              bool   `json:"has_pin"`
}

// Server wires HTTP handlers to SQLite, streaming, filters, TMDB, and torrents.
type Server struct {
	cfg          config.Config
	db           *sql.DB
	streams      *stream.Manager
	jobs         *filter.JobRunner
	tmdb         *tmdb.Client
	torrents     *torrent.Manager
	spa          http.Handler
	authMu       sync.Mutex
	authFailures map[string][]time.Time
}

// NewServer constructs a configured API server.
func NewServer(
	cfg config.Config,
	conn *sql.DB,
	streams *stream.Manager,
	jobs *filter.JobRunner,
	tmdbClient *tmdb.Client,
	torrents *torrent.Manager,
	spa http.Handler,
) *Server {
	return &Server{
		cfg:          cfg,
		db:           conn,
		streams:      streams,
		jobs:         jobs,
		tmdb:         tmdbClient,
		torrents:     torrents,
		spa:          spa,
		authFailures: make(map[string][]time.Time),
	}
}

// Router returns the complete HTTP router for ChaturaDarshan.
func (s *Server) Router() http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(middleware.RealIP)
	r.Use(middleware.RequestID)

	// Long-lived SSE endpoint outside request timeout middleware.
	r.With(s.requireAuth).Get("/api/torrents/events", s.handleTorrentEvents)

	r.Route("/api", func(api chi.Router) {
		api.Use(middleware.Timeout(60 * time.Second))

		api.Get("/health", s.handleHealth)
		api.Get("/images/{filename}", s.handleCachedImage)

		// Public Auth endpoints
		api.Get("/auth/status", s.handleAuthStatus)
		api.Post("/auth/setup", s.handleAuthSetup)
		api.Post("/auth/login", s.handleLogin)
		api.Post("/auth/pin-login", s.handlePINLogin)
		api.Post("/auth/logout", s.handleLogout)
		api.Post("/auth/forget-device", s.handleForgetDevice)

		// Authenticated endpoints
		api.Group(func(priv chi.Router) {
			priv.Use(s.requireAuth)

			priv.Post("/auth/pin", s.handleSetPIN)
			priv.Post("/auth/verify-pin", s.requireAdmin(s.handleVerifyAdminPIN))
			priv.Put("/auth/theme", s.handleSetTheme)

			priv.Get("/settings", s.handleGetSettings)
			priv.Put("/settings", s.requireAdmin(s.handleUpdateSettings))

			priv.Get("/admin/users", s.requireAdmin(s.handleListUsers))
			priv.Post("/admin/users", s.requireAdmin(s.handleCreateUser))

			// Libraries & Media
			priv.Get("/libraries", s.handleListLibraries)
			priv.Post("/libraries", s.requireAdmin(s.handleCreateLibrary))
			priv.Post("/libraries/{id}/scan", s.requireAdmin(s.handleScanLibrary))
			priv.Delete("/libraries/{id}", s.requireAdmin(s.handleDeleteLibrary))

			priv.Get("/media", s.handleListMedia)
			priv.Get("/media/{id}", s.handleGetMedia)
			priv.Post("/media/{id}/progress", s.handleSaveProgress)
			priv.Delete("/media/{id}/progress", s.handleDeleteProgress)
			priv.Post("/media/{id}/tmdb-match", s.requireAdmin(s.handleTMDBMatch))

			// Scene Filters & Onboarding
			priv.Get("/filters/taxonomy", s.handleGetTaxonomy)
			priv.Get("/filters/preferences", s.handleGetFilterPrefs)
			priv.Put("/filters/preferences", s.handleSaveFilterPrefs)
			priv.Get("/filters/media/{fileId}", s.handleGetManifest)
			priv.Put("/filters/media/{fileId}", s.handleSaveManifest)
			priv.Post("/filters/media/{fileId}/generate", s.handleGenerateManifest)
			priv.Post("/filters/media/{fileId}/segments/{segId}/recheck", s.requireAdmin(s.handleRecheckSegment))
			priv.Delete("/filters/media/{fileId}/segments/{segId}", s.requireAdmin(s.handleDeleteSegment))
			priv.Get("/filters/media/{fileId}/export", s.handleExportManifest)
			priv.Post("/filters/media/{fileId}/import", s.handleImportManifest)

			priv.Get("/wordlists", s.handleListWordlists)
			priv.Post("/wordlists", s.requireAdmin(s.handleAddWordlist))
			priv.Delete("/wordlists/{id}", s.requireAdmin(s.handleDeleteWordlist))

			priv.Get("/jobs", s.handleListJobs)
			priv.Post("/jobs/{id}/cancel", s.requireAdmin(s.handleCancelJob))
			priv.Post("/jobs/{id}/restart", s.requireAdmin(s.handleRestartJob))
			priv.Delete("/jobs/{id}", s.requireAdmin(s.handleDeleteJob))
			priv.Get("/ai/status", s.handleAIStatus)

			// Torrents
			priv.Get("/torrents", s.handleListTorrents)
			priv.Post("/torrents/magnet", s.requireAdmin(s.handleAddMagnet))
			priv.Post("/torrents/upload", s.requireAdmin(s.handleUploadTorrent))
			priv.Post("/torrents/{hash}/pause", s.requireAdmin(s.handlePauseTorrent))
			priv.Post("/torrents/{hash}/resume", s.requireAdmin(s.handleResumeTorrent))
			priv.Delete("/torrents/{hash}", s.requireAdmin(s.handleRemoveTorrent))

			// Streaming
			priv.Post("/stream/{fileId}/start", s.handleStartStream)
			priv.Get("/stream/{fileId}/direct", s.handleDirectStream)
			priv.Get("/stream/{fileId}/subtitles/{trackIdx}.vtt", s.handleSubtitleVTT)
			priv.Get("/hls/{sessionId}/{filename}", s.handleHLSFile)
			priv.Delete("/hls/{sessionId}", s.handleStopHLS)
		})
	})

	if s.spa != nil {
		r.NotFound(s.spa.ServeHTTP)
	}
	return r
}

func (s *Server) effectiveAIMode() string {
	var engine string
	_ = s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'ai_engine'`).Scan(&engine)
	switch strings.ToLower(strings.TrimSpace(engine)) {
	case "none":
		return "none"
	case "onnx", "hybrid", "ollama", "external":
		if s.cfg.AIMode == "high" {
			return "high"
		}
		return "low"
	}
	mode := s.cfg.AIMode
	if mode == "high" || mode == "low" || mode == "none" {
		return mode
	}
	var workerURL string
	_ = s.db.QueryRow(`SELECT value FROM app_settings WHERE key = 'ai_worker_url'`).Scan(&workerURL)
	if strings.TrimSpace(workerURL) != "" || strings.TrimSpace(s.cfg.AIWorkerURL) != "" {
		return "low"
	}
	return "none"
}

func (s *Server) availableAutoCategories() []string {
	keys := make([]string, 0, len(filter.ValidRuleKeys))
	if s.effectiveAIMode() == "none" {
		for k := range filter.TextAutoRuleKeys {
			keys = append(keys, k)
		}
		return keys
	}
	for k := range filter.ValidRuleKeys {
		keys = append(keys, k)
	}
	return keys
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	_, ffErr := exec.LookPath(s.cfg.FFmpegBin)
	_, fpErr := exec.LookPath(s.cfg.FFprobeBin)
	writeJSON(w, http.StatusOK, map[string]any{
		"status":                    "ok",
		"version":                   "1.0.0",
		"ffmpeg_available":          ffErr == nil,
		"ffprobe_available":         fpErr == nil,
		"torrent_available":         s.torrents.Available(),
		"ai_mode":                   s.effectiveAIMode(),
		"available_auto_categories": s.availableAutoCategories(),
		"ai_worker_url":             s.cfg.AIWorkerURL,
		"media_root":                s.cfg.MediaRoot,
	})
}

func (s *Server) handleAIStatus(w http.ResponseWriter, r *http.Request) {
	mode := s.effectiveAIMode()
	if mode == "none" {
		writeJSON(w, http.StatusOK, map[string]any{
			"ai_mode":          "none",
			"worker_reachable": false,
			"model":            "",
			"model_status":     "disabled",
		})
		return
	}

	var workerURL string
	_ = s.db.QueryRowContext(r.Context(), `SELECT value FROM app_settings WHERE key = 'ai_worker_url'`).Scan(&workerURL)
	workerURL = strings.TrimRight(strings.TrimSpace(workerURL), "/")
	if workerURL == "" {
		workerURL = strings.TrimRight(strings.TrimSpace(s.cfg.AIWorkerURL), "/")
	}
	if workerURL == "" {
		writeJSON(w, http.StatusOK, map[string]any{
			"ai_mode":          mode,
			"worker_reachable": false,
			"model":            "",
			"model_status":     "not_configured",
		})
		return
	}

	var ollamaURL, ollamaModel string
	_ = s.db.QueryRowContext(r.Context(), `SELECT value FROM app_settings WHERE key = 'ollama_url'`).Scan(&ollamaURL)
	_ = s.db.QueryRowContext(r.Context(), `SELECT value FROM app_settings WHERE key = 'ollama_model'`).Scan(&ollamaModel)
	ollamaURL = strings.TrimSpace(ollamaURL)
	ollamaModel = strings.TrimSpace(ollamaModel)

	healthURL := workerURL + "/health"
	if ollamaURL != "" || ollamaModel != "" {
		qs := make([]string, 0, 2)
		if ollamaURL != "" {
			qs = append(qs, "ollama_url="+ollamaURL)
		}
		if ollamaModel != "" {
			qs = append(qs, "ollama_model="+ollamaModel)
		}
		healthURL += "?" + strings.Join(qs, "&")
	}

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, healthURL, nil)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ai_mode":          mode,
			"worker_reachable": false,
			"model":            ollamaModel,
			"model_status":     "unavailable",
			"available_models": []string{},
		})
		return
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ai_mode":          mode,
			"worker_reachable": false,
			"model":            ollamaModel,
			"model_status":     "offline",
			"available_models": []string{},
		})
		return
	}
	defer resp.Body.Close()

	var wh struct {
		Status           string   `json:"status"`
		OllamaConfigured bool     `json:"ollama_configured"`
		OllamaModel      string   `json:"ollama_model"`
		ModelStatus      string   `json:"model_status"`
		AvailableModels  []string `json:"available_models"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&wh); err != nil || resp.StatusCode != http.StatusOK {
		writeJSON(w, http.StatusOK, map[string]any{
			"ai_mode":          mode,
			"worker_reachable": false,
			"model":            ollamaModel,
			"model_status":     "unavailable",
			"available_models": []string{},
		})
		return
	}
	if wh.AvailableModels == nil {
		wh.AvailableModels = []string{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ai_mode":          mode,
		"worker_reachable": true,
		"model":            wh.OllamaModel,
		"model_status":     wh.ModelStatus,
		"available_models": wh.AvailableModels,
	})
}

func (s *Server) handleCachedImage(w http.ResponseWriter, r *http.Request) {
	name := filepath.Base(chi.URLParam(r, "filename"))
	target := filepath.Join(s.cfg.ImagesDir, name)
	if !strings.HasPrefix(target, s.cfg.ImagesDir+string(filepath.Separator)) {
		writeErr(w, http.StatusForbidden, "invalid image path")
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=86400")
	http.ServeFile(w, r, target)
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	var userCount int
	if err := s.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM users`).Scan(&userCount); err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}

	user := s.lookupSessionUser(r)
	type trustedProfile struct {
		Username string `json:"username"`
		Role     string `json:"role"`
		HasPIN   bool   `json:"has_pin"`
	}
	profiles := []trustedProfile{}

	if c, err := r.Cookie(deviceCookieName); err == nil && c.Value != "" {
		hash := auth.HashToken(c.Value)
		rows, err := s.db.QueryContext(r.Context(), `
			SELECT u.username, u.role, CASE WHEN u.pin_hash IS NOT NULL AND u.pin_hash != '' THEN 1 ELSE 0 END
			FROM trusted_devices td
			JOIN users u ON u.id = td.user_id
			WHERE td.device_token_hash = ? AND td.expires_at > datetime('now')
			ORDER BY td.last_seen_at DESC
		`, hash)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var p trustedProfile
				var hasPIN int
				if err := rows.Scan(&p.Username, &p.Role, &hasPIN); err == nil {
					p.HasPIN = hasPIN == 1
					profiles = append(profiles, p)
				}
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"setup_required":   userCount == 0,
		"user":             user,
		"trusted_profiles": profiles,
	})
}

func (s *Server) handleAuthSetup(w http.ResponseWriter, r *http.Request) {
	var userCount int
	if err := s.db.QueryRowContext(r.Context(), `SELECT COUNT(*) FROM users`).Scan(&userCount); err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	if userCount > 0 {
		writeErr(w, http.StatusConflict, "setup already completed")
		return
	}

	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
		PIN      string `json:"pin"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Username = strings.TrimSpace(req.Username)
	if len(req.Username) < 3 || len(req.Password) < 6 {
		writeErr(w, http.StatusBadRequest, "username must be >= 3 chars and password >= 6 chars")
		return
	}

	pwHash, err := auth.HashSecret(req.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to hash password")
		return
	}
	var pinHash any = nil
	if req.PIN != "" {
		if !auth.ValidPIN(req.PIN) {
			writeErr(w, http.StatusBadRequest, "PIN must be 4-6 digits")
			return
		}
		ph, err := auth.HashSecret(req.PIN)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "failed to hash PIN")
			return
		}
		pinHash = ph
	}

	userID := uuid.NewString()
	_, err = s.db.ExecContext(r.Context(),
		`INSERT INTO users (id, username, password_hash, pin_hash, role, onboarding_completed, theme) VALUES (?, ?, ?, ?, 'admin', 0, 'dark')`,
		userID, req.Username, pwHash, pinHash,
	)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to create admin user")
		return
	}

	if err := s.issueSessionAndDevice(w, r, userID); err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to create session")
		return
	}

	writeJSON(w, http.StatusCreated, map[string]any{
		"user": AuthUser{
			ID:       userID,
			Username: req.Username,
			Role:     "admin",
			Theme:    "dark",
			HasPIN:   pinHash != nil,
		},
	})
}

func (s *Server) authRateKey(r *http.Request, scope string) string {
	ip := strings.TrimSpace(r.RemoteAddr)
	if idx := strings.LastIndex(ip, ":"); idx > 0 {
		ip = ip[:idx]
	}
	return scope + ":" + ip
}

func (s *Server) isAuthRateLimited(key string) bool {
	cutoff := time.Now().Add(-60 * time.Second)
	s.authMu.Lock()
	defer s.authMu.Unlock()
	recent := s.authFailures[key][:0]
	for _, ts := range s.authFailures[key] {
		if ts.After(cutoff) {
			recent = append(recent, ts)
		}
	}
	if len(recent) == 0 {
		delete(s.authFailures, key)
		return false
	}
	s.authFailures[key] = recent
	return len(recent) >= 5
}

func (s *Server) recordAuthFailure(key string) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	s.authFailures[key] = append(s.authFailures[key], time.Now())
}

func (s *Server) clearAuthFailures(key string) {
	s.authMu.Lock()
	defer s.authMu.Unlock()
	delete(s.authFailures, key)
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	rateKey := s.authRateKey(r, "login")
	if s.isAuthRateLimited(rateKey) {
		writeErr(w, http.StatusTooManyRequests, "too many failed login attempts; please wait 1 minute")
		return
	}

	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}

	var u AuthUser
	var pwHash string
	var pinHash sql.NullString
	var onboarded int
	err := s.db.QueryRowContext(r.Context(),
		`SELECT id, username, password_hash, pin_hash, role, onboarding_completed, theme FROM users WHERE username = ?`,
		strings.TrimSpace(req.Username),
	).Scan(&u.ID, &u.Username, &pwHash, &pinHash, &u.Role, &onboarded, &u.Theme)
	if err != nil || !auth.VerifySecret(req.Password, pwHash) {
		s.recordAuthFailure(rateKey)
		writeErr(w, http.StatusUnauthorized, "invalid username or password")
		return
	}
	s.clearAuthFailures(rateKey)
	u.OnboardingCompleted = onboarded == 1
	u.HasPIN = pinHash.Valid && pinHash.String != ""

	if err := s.issueSessionAndDevice(w, r, u.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to create session")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": u})
}

func (s *Server) handlePINLogin(w http.ResponseWriter, r *http.Request) {
	rateKey := s.authRateKey(r, "pin_login")
	if s.isAuthRateLimited(rateKey) {
		writeErr(w, http.StatusTooManyRequests, "too many failed PIN attempts; please wait 1 minute")
		return
	}

	deviceCookie, err := r.Cookie(deviceCookieName)
	if err != nil || deviceCookie.Value == "" {
		writeErr(w, http.StatusUnauthorized, "device not trusted; sign in with username and password first")
		return
	}

	var req struct {
		Username string `json:"username"`
		PIN      string `json:"pin"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}

	devHash := auth.HashToken(deviceCookie.Value)
	var u AuthUser
	var pinHash sql.NullString
	var onboarded int
	err = s.db.QueryRowContext(r.Context(), `
		SELECT u.id, u.username, u.pin_hash, u.role, u.onboarding_completed, u.theme
		FROM trusted_devices td
		JOIN users u ON u.id = td.user_id
		WHERE td.device_token_hash = ? AND td.expires_at > datetime('now') AND u.username = ?
	`, devHash, strings.TrimSpace(req.Username)).Scan(&u.ID, &u.Username, &pinHash, &u.Role, &onboarded, &u.Theme)
	if err != nil || !pinHash.Valid || !auth.VerifySecret(req.PIN, pinHash.String) {
		s.recordAuthFailure(rateKey)
		writeErr(w, http.StatusUnauthorized, "invalid PIN or untrusted device")
		return
	}
	s.clearAuthFailures(rateKey)

	u.OnboardingCompleted = onboarded == 1
	u.HasPIN = true

	if err := s.issueSessionOnly(w, r, u.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to create session")
		return
	}
	_, _ = s.db.ExecContext(r.Context(),
		`UPDATE trusted_devices SET last_seen_at = datetime('now') WHERE device_token_hash = ? AND user_id = ?`,
		devHash, u.ID,
	)
	writeJSON(w, http.StatusOK, map[string]any{"user": u})
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		_, _ = s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE token_hash = ?`, auth.HashToken(c.Value))
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
	writeJSON(w, http.StatusOK, map[string]string{"status": "logged_out"})
}

func (s *Server) handleForgetDevice(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookieName); err == nil && c.Value != "" {
		_, _ = s.db.ExecContext(r.Context(), `DELETE FROM sessions WHERE token_hash = ?`, auth.HashToken(c.Value))
	}
	if c, err := r.Cookie(deviceCookieName); err == nil && c.Value != "" {
		_, _ = s.db.ExecContext(r.Context(), `DELETE FROM trusted_devices WHERE device_token_hash = ?`, auth.HashToken(c.Value))
	}
	for _, name := range []string{sessionCookieName, deviceCookieName} {
		http.SetCookie(w, &http.Cookie{
			Name:     name,
			Value:    "",
			Path:     "/",
			HttpOnly: true,
			SameSite: http.SameSiteLaxMode,
			MaxAge:   -1,
		})
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "device_forgotten"})
}

func (s *Server) handleSetPIN(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var req struct {
		PIN string `json:"pin"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !auth.ValidPIN(req.PIN) {
		writeErr(w, http.StatusBadRequest, "PIN must be 4-6 digits")
		return
	}
	ph, err := auth.HashSecret(req.PIN)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to hash PIN")
		return
	}
	if _, err := s.db.ExecContext(r.Context(), `UPDATE users SET pin_hash = ? WHERE id = ?`, ph, u.ID); err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to save PIN")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"has_pin": true})
}

func (s *Server) handleVerifyAdminPIN(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	rateKey := s.authRateKey(r, "verify_pin:"+u.ID)
	if s.isAuthRateLimited(rateKey) {
		writeErr(w, http.StatusTooManyRequests, "too many failed verification attempts; please wait 1 minute")
		return
	}

	var req struct {
		PIN      string `json:"pin"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	var pwHash string
	var pinHash sql.NullString
	if err := s.db.QueryRowContext(r.Context(), `SELECT password_hash, pin_hash FROM users WHERE id = ?`, u.ID).Scan(&pwHash, &pinHash); err != nil {
		writeErr(w, http.StatusNotFound, "user not found")
		return
	}
	if pinHash.Valid && pinHash.String != "" {
		if req.PIN == "" || !auth.VerifySecret(req.PIN, pinHash.String) {
			s.recordAuthFailure(rateKey)
			writeErr(w, http.StatusUnauthorized, "invalid PIN")
			return
		}
		s.clearAuthFailures(rateKey)
		writeJSON(w, http.StatusOK, map[string]bool{"verified": true})
		return
	}
	if req.Password == "" || !auth.VerifySecret(req.Password, pwHash) {
		s.recordAuthFailure(rateKey)
		writeErr(w, http.StatusUnauthorized, "invalid password")
		return
	}
	s.clearAuthFailures(rateKey)
	writeJSON(w, http.StatusOK, map[string]bool{"verified": true})
}

func (s *Server) handleSetTheme(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var req struct {
		Theme string `json:"theme"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Theme != "dark" && req.Theme != "light" {
		writeErr(w, http.StatusBadRequest, "theme must be dark or light")
		return
	}
	_, err := s.db.ExecContext(r.Context(), `UPDATE users SET theme = ? WHERE id = ?`, req.Theme, u.ID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to update theme")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"theme": req.Theme})
}

func (s *Server) handleListUsers(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(),
		`SELECT id, username, role, onboarding_completed, theme, CASE WHEN pin_hash IS NOT NULL AND pin_hash != '' THEN 1 ELSE 0 END FROM users ORDER BY created_at ASC`,
	)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()
	users := []AuthUser{}
	for rows.Next() {
		var u AuthUser
		var ob, hp int
		if err := rows.Scan(&u.ID, &u.Username, &u.Role, &ob, &u.Theme, &hp); err == nil {
			u.OnboardingCompleted = ob == 1
			u.HasPIN = hp == 1
			users = append(users, u)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"users": users})
}

func (s *Server) handleCreateUser(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Username string `json:"username"`
		Password string `json:"password"`
		Role     string `json:"role"`
		PIN      string `json:"pin"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Username = strings.TrimSpace(req.Username)
	if len(req.Username) < 3 || len(req.Password) < 6 {
		writeErr(w, http.StatusBadRequest, "username must be >= 3 chars and password >= 6 chars")
		return
	}
	role := "user"
	if req.Role == "admin" {
		role = "admin"
	}
	pwHash, err := auth.HashSecret(req.Password)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to hash password")
		return
	}
	var pinHash any = nil
	if req.PIN != "" {
		if !auth.ValidPIN(req.PIN) {
			writeErr(w, http.StatusBadRequest, "PIN must be 4-6 digits")
			return
		}
		ph, err := auth.HashSecret(req.PIN)
		if err != nil {
			writeErr(w, http.StatusInternalServerError, "failed to hash PIN")
			return
		}
		pinHash = ph
	}
	id := uuid.NewString()
	_, err = s.db.ExecContext(r.Context(),
		`INSERT INTO users (id, username, password_hash, pin_hash, role, onboarding_completed, theme) VALUES (?, ?, ?, ?, ?, 0, 'dark')`,
		id, req.Username, pwHash, pinHash, role,
	)
	if err != nil {
		writeErr(w, http.StatusConflict, "username already exists")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"user": AuthUser{ID: id, Username: req.Username, Role: role, Theme: "dark", HasPIN: pinHash != nil},
	})
}

func (s *Server) handleGetSettings(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	isAdmin := u != nil && u.Role == "admin"

	rows, err := s.db.QueryContext(r.Context(), `SELECT key, value FROM app_settings`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()
	settings := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err == nil {
			if !isAdmin {
				if k == "torrent_seeding_policy" || k == "ai_engine" || k == "ollama_model" || k == "ai_mode" {
					settings[k] = v
				}
				continue
			}
			if (k == "external_api_key" || k == "tmdb_api_key") && v != "" {
				settings[k] = "***"
			} else {
				settings[k] = v
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": settings})
}

func (s *Server) handleUpdateSettings(w http.ResponseWriter, r *http.Request) {
	var req map[string]string
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	for k, v := range req {
		if (k == "external_api_key" || k == "tmdb_api_key") && strings.TrimSpace(v) == "***" {
			continue
		}
		if k == "torrent_seeding_policy" && v != "off" && v != "until_complete" && v != "always" {
			writeErr(w, http.StatusBadRequest, "invalid torrent_seeding_policy; use off, until_complete, or always")
			return
		}
		_, _ = s.db.ExecContext(r.Context(),
			`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
			k, strings.TrimSpace(v),
		)
	}
	s.handleGetSettings(w, r)
}

func (s *Server) handleListLibraries(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT
			l.id, l.name, l.path, l.type, COALESCE(l.last_scanned_at, ''),
			COUNT(mf.id) AS video_count,
			SUM(CASE WHEN mf.filter_status = 'present' THEN 1 ELSE 0 END) AS manifest_count,
			SUM(CASE WHEN mf.filter_status = 'missing' THEN 1 ELSE 0 END) AS missing_count
		FROM libraries l
		LEFT JOIN media_items mi ON mi.library_id = l.id
		LEFT JOIN media_files mf ON mf.media_item_id = mi.id
		GROUP BY l.id
		ORDER BY l.created_at ASC
	`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()

	type libRow struct {
		ID            string `json:"id"`
		Name          string `json:"name"`
		Path          string `json:"path"`
		Type          string `json:"type"`
		LastScannedAt string `json:"last_scanned_at"`
		VideoCount    int    `json:"video_count"`
		ManifestCount int    `json:"manifest_count"`
		MissingCount  int    `json:"missing_count"`
	}
	libs := []libRow{}
	for rows.Next() {
		var row libRow
		var mc, ms sql.NullInt64
		if err := rows.Scan(&row.ID, &row.Name, &row.Path, &row.Type, &row.LastScannedAt, &row.VideoCount, &mc, &ms); err == nil {
			row.ManifestCount = int(mc.Int64)
			row.MissingCount = int(ms.Int64)
			libs = append(libs, row)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"libraries": libs})
}

func (s *Server) handleCreateLibrary(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Name string `json:"name"`
		Path string `json:"path"`
		Type string `json:"type"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Path = filepath.Clean(strings.TrimSpace(req.Path))
	if req.Name == "" || req.Path == "" {
		writeErr(w, http.StatusBadRequest, "name and path are required")
		return
	}
	if req.Type != "tv" {
		req.Type = "movie"
	}
	st, err := os.Stat(req.Path)
	if err != nil || !st.IsDir() {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("directory does not exist: %s", req.Path))
		return
	}

	id := uuid.NewString()
	_, err = s.db.ExecContext(r.Context(),
		`INSERT INTO libraries (id, name, path, type) VALUES (?, ?, ?, ?)`,
		id, req.Name, req.Path, req.Type,
	)
	if err != nil {
		writeErr(w, http.StatusConflict, "library path already registered")
		return
	}

	scanRes, scanErr := media.ScanLibrary(r.Context(), s.db, s.cfg.FFprobeBin, id, req.Path, req.Type)
	if scanErr != nil {
		log.Printf("initial scan error for %s: %v", req.Path, scanErr)
	}
	// Auto-enqueue .filter.json generation for any newly discovered videos missing sidecars.
	s.enqueueMissingInLibrary(r.Context(), id)

	writeJSON(w, http.StatusCreated, map[string]any{
		"library": map[string]string{"id": id, "name": req.Name, "path": req.Path, "type": req.Type},
		"scan":    scanRes,
	})
}

func (s *Server) handleScanLibrary(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var libPath, libType string
	if err := s.db.QueryRowContext(r.Context(), `SELECT path, type FROM libraries WHERE id = ?`, id).Scan(&libPath, &libType); err != nil {
		writeErr(w, http.StatusNotFound, "library not found")
		return
	}
	res, err := media.ScanLibrary(r.Context(), s.db, s.cfg.FFprobeBin, id, libPath, libType)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("scan failed: %v", err))
		return
	}
	s.enqueueMissingInLibrary(r.Context(), id)
	writeJSON(w, http.StatusOK, map[string]any{"scan": res})
}

func (s *Server) enqueueMissingInLibrary(ctx context.Context, libraryID string) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT mf.id FROM media_files mf
		JOIN media_items mi ON mi.id = mf.media_item_id
		WHERE mi.library_id = ? AND mf.filter_status = 'missing'
	`, libraryID)
	if err != nil {
		return
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var fid string
		if err := rows.Scan(&fid); err == nil {
			ids = append(ids, fid)
		}
	}
	for _, fid := range ids {
		_, _ = s.jobs.Enqueue(ctx, fid)
	}
}

func (s *Server) handleDeleteLibrary(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	res, err := s.db.ExecContext(r.Context(), `DELETE FROM libraries WHERE id = ?`, id)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	affected, _ := res.RowsAffected()
	if affected == 0 {
		writeErr(w, http.StatusNotFound, "library not found")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleListMedia(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	libID := strings.TrimSpace(r.URL.Query().Get("library_id"))

	query := `
		SELECT
			mi.id, mi.library_id, mi.type, mi.title, COALESCE(mi.year, 0), mi.runtime_ms,
			mf.id, mf.folder_path, mf.file_path, mf.size_bytes, mf.container, mf.video_codec,
			mf.width, mf.height, mf.filter_json_path, mf.filter_status,
			COALESCE(wp.position_ms, 0), COALESCE(wp.completed, 0),
			COALESCE(tm.poster_file, ''), COALESCE(tm.overview, ''), COALESCE(tm.rating, 0)
		FROM media_items mi
		JOIN media_files mf ON mf.media_item_id = mi.id
		LEFT JOIN watch_progress wp ON wp.media_item_id = mi.id AND wp.user_id = ?
		LEFT JOIN tmdb_metadata tm ON tm.media_item_id = mi.id
		WHERE 1=1
	`
	args := []any{u.ID}
	if libID != "" {
		query += " AND mi.library_id = ?"
		args = append(args, libID)
	}
	if q != "" {
		query += " AND mi.title LIKE ?"
		args = append(args, "%"+q+"%")
	}
	query += " ORDER BY mi.title ASC"

	rows, err := s.db.QueryContext(r.Context(), query, args...)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()

	type mediaRow struct {
		ID             string  `json:"id"`
		LibraryID      string  `json:"library_id"`
		Type           string  `json:"type"`
		Title          string  `json:"title"`
		Year           int     `json:"year"`
		RuntimeMS      int64   `json:"runtime_ms"`
		FileID         string  `json:"file_id"`
		FolderPath     string  `json:"folder_path"`
		FilePath       string  `json:"file_path"`
		SizeBytes      int64   `json:"size_bytes"`
		Container      string  `json:"container"`
		VideoCodec     string  `json:"video_codec"`
		Width          int     `json:"width"`
		Height         int     `json:"height"`
		FilterJSONPath string  `json:"filter_json_path"`
		FilterStatus   string  `json:"filter_status"`
		PositionMS     int64   `json:"position_ms"`
		Completed      bool    `json:"completed"`
		PosterURL      string  `json:"poster_url,omitempty"`
		Overview       string  `json:"overview,omitempty"`
		Rating         float64 `json:"rating,omitempty"`
	}
	items := []mediaRow{}
	for rows.Next() {
		var m mediaRow
		var comp int
		var posterFile string
		if err := rows.Scan(
			&m.ID, &m.LibraryID, &m.Type, &m.Title, &m.Year, &m.RuntimeMS,
			&m.FileID, &m.FolderPath, &m.FilePath, &m.SizeBytes, &m.Container, &m.VideoCodec,
			&m.Width, &m.Height, &m.FilterJSONPath, &m.FilterStatus,
			&m.PositionMS, &comp, &posterFile, &m.Overview, &m.Rating,
		); err == nil {
			m.Completed = comp == 1
			if posterFile != "" {
				m.PosterURL = "/api/images/" + posterFile
			}
			items = append(items, m)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) handleGetMedia(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	id := chi.URLParam(r, "id")

	var (
		title, itemType, libID, fileID, folderPath, filePath string
		container, videoCodec, audioJSON, subJSON            string
		filterJSONPath, filterStatus, posterFile, overview   string
		year, width, height, completed                       int
		runtimeMS, sizeBytes, bitrate, posMS                 int64
		rating                                               float64
	)
	err := s.db.QueryRowContext(r.Context(), `
		SELECT
			mi.library_id, mi.type, mi.title, COALESCE(mi.year, 0), mi.runtime_ms,
			mf.id, mf.folder_path, mf.file_path, mf.size_bytes, mf.container, mf.video_codec,
			mf.audio_codecs_json, mf.subtitle_tracks_json, mf.bitrate, mf.width, mf.height,
			mf.filter_json_path, mf.filter_status,
			COALESCE(wp.position_ms, 0), COALESCE(wp.completed, 0),
			COALESCE(tm.poster_file, ''), COALESCE(tm.overview, ''), COALESCE(tm.rating, 0)
		FROM media_items mi
		JOIN media_files mf ON mf.media_item_id = mi.id
		LEFT JOIN watch_progress wp ON wp.media_item_id = mi.id AND wp.user_id = ?
		LEFT JOIN tmdb_metadata tm ON tm.media_item_id = mi.id
		WHERE mi.id = ?
	`, u.ID, id).Scan(
		&libID, &itemType, &title, &year, &runtimeMS,
		&fileID, &folderPath, &filePath, &sizeBytes, &container, &videoCodec,
		&audioJSON, &subJSON, &bitrate, &width, &height,
		&filterJSONPath, &filterStatus, &posMS, &completed,
		&posterFile, &overview, &rating,
	)
	if err != nil {
		writeErr(w, http.StatusNotFound, "media item not found")
		return
	}

	liveStatus := filterStatus
	if st, err := os.Stat(filterJSONPath); err == nil && !st.IsDir() {
		liveStatus = "present"
	} else if filterStatus == "present" {
		liveStatus = "missing"
	}
	if liveStatus != filterStatus {
		_, _ = s.db.ExecContext(r.Context(), `UPDATE media_files SET filter_status = ? WHERE id = ?`, liveStatus, fileID)
		filterStatus = liveStatus
	}

	var audioCodecs []string
	var subs []media.SubtitleTrack
	_ = json.Unmarshal([]byte(audioJSON), &audioCodecs)
	_ = json.Unmarshal([]byte(subJSON), &subs)

	posterURL := ""
	if posterFile != "" {
		posterURL = "/api/images/" + posterFile
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"item": map[string]any{
			"id":               id,
			"library_id":       libID,
			"type":             itemType,
			"title":            title,
			"year":             year,
			"runtime_ms":       runtimeMS,
			"file_id":          fileID,
			"folder_path":      folderPath,
			"file_path":        filePath,
			"size_bytes":       sizeBytes,
			"container":        container,
			"video_codec":      videoCodec,
			"audio_codecs":     audioCodecs,
			"subtitle_tracks":  subs,
			"bitrate":          bitrate,
			"width":            width,
			"height":           height,
			"filter_json_path": filterJSONPath,
			"filter_status":    filterStatus,
			"position_ms":      posMS,
			"completed":        completed == 1,
			"poster_url":       posterURL,
			"overview":         overview,
			"rating":           rating,
		},
	})
}

func (s *Server) handleTMDBMatch(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	var title, itemType string
	var year sql.NullInt64
	if err := s.db.QueryRowContext(r.Context(), `SELECT title, type, year FROM media_items WHERE id = ?`, id).Scan(&title, &itemType, &year); err != nil {
		writeErr(w, http.StatusNotFound, "media item not found")
		return
	}
	var apiKey string
	_ = s.db.QueryRowContext(r.Context(), `SELECT value FROM app_settings WHERE key = 'tmdb_api_key'`).Scan(&apiKey)
	if apiKey == "" {
		apiKey = s.cfg.TMDBAPIKey
	}
	res, err := s.tmdb.SearchAndCache(r.Context(), apiKey, title, int(year.Int64), itemType)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	genresJSON, _ := json.Marshal(res.Genres)
	_, err = s.db.ExecContext(r.Context(), `
		INSERT INTO tmdb_metadata (media_item_id, tmdb_id, overview, poster_file, backdrop_file, genres_json, release_date, rating, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
		ON CONFLICT(media_item_id) DO UPDATE SET
			tmdb_id = excluded.tmdb_id, overview = excluded.overview,
			poster_file = excluded.poster_file, backdrop_file = excluded.backdrop_file,
			genres_json = excluded.genres_json, release_date = excluded.release_date,
			rating = excluded.rating, updated_at = datetime('now')
	`, id, res.TMDBID, res.Overview, res.PosterFile, res.BackdropFile, string(genresJSON), res.ReleaseDate, res.Rating)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to save TMDB metadata")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"metadata": res})
}

func (s *Server) handleSaveProgress(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	id := chi.URLParam(r, "id")
	var req struct {
		PositionMS int64 `json:"position_ms"`
		Completed  bool  `json:"completed"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	comp := 0
	if req.Completed {
		comp = 1
	}
	_, err := s.db.ExecContext(r.Context(), `
		INSERT INTO watch_progress (user_id, media_item_id, position_ms, completed, updated_at)
		VALUES (?, ?, ?, ?, datetime('now'))
		ON CONFLICT(user_id, media_item_id) DO UPDATE SET
			position_ms = excluded.position_ms,
			completed = excluded.completed,
			updated_at = datetime('now')
	`, u.ID, id, req.PositionMS, comp)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to save progress")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "saved"})
}

func (s *Server) handleDeleteProgress(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	id := chi.URLParam(r, "id")
	if _, err := s.db.ExecContext(r.Context(), `DELETE FROM watch_progress WHERE user_id = ? AND media_item_id = ?`, u.ID, id); err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to remove watch progress")
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "removed"})
}

// --- Scene Filtering Preferences & Sidecar Manifests ---

func (s *Server) handleGetTaxonomy(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"taxonomy": filter.LoadedTaxonomy,
	})
}

func (s *Server) handleGetFilterPrefs(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	rules := map[string]string{}
	for _, cat := range filter.Categories {
		rules[cat] = "allow"
	}
	rows, err := s.db.QueryContext(r.Context(), `SELECT category, action FROM user_filter_rules WHERE user_id = ?`, u.ID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var cat, act string
			if err := rows.Scan(&cat, &act); err == nil {
				rules[cat] = act
			}
		}
	}
	avail := s.availableAutoCategories()
	writeJSON(w, http.StatusOK, map[string]any{
		"categories":                filter.Categories,
		"taxonomy":                  filter.LoadedTaxonomy,
		"available_auto_categories": avail,
		"ai_mode":                   s.effectiveAIMode(),
		"rules":                     rules,
		"onboarding_completed":      u.OnboardingCompleted,
	})
}

func (s *Server) handleSaveFilterPrefs(w http.ResponseWriter, r *http.Request) {
	u := currentUser(r)
	var req struct {
		Rules map[string]string `json:"rules"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	availSet := map[string]bool{}
	for _, c := range s.availableAutoCategories() {
		availSet[c] = true
	}
	sanitized := map[string]string{}
	for cat, act := range req.Rules {
		if !filter.ValidRuleKeys[cat] {
			continue
		}
		if !filter.ValidActions[act] {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("invalid action %q for %s", act, cat))
			return
		}
		if !availSet[cat] {
			act = "allow"
		}
		sanitized[cat] = act
		_, _ = s.db.ExecContext(r.Context(), `
			INSERT INTO user_filter_rules (user_id, category, action, updated_at)
			VALUES (?, ?, ?, datetime('now'))
			ON CONFLICT(user_id, category) DO UPDATE SET action = excluded.action, updated_at = datetime('now')
		`, u.ID, cat, act)
	}
	_, _ = s.db.ExecContext(r.Context(), `UPDATE users SET onboarding_completed = 1 WHERE id = ?`, u.ID)
	writeJSON(w, http.StatusOK, map[string]any{
		"onboarding_completed":      true,
		"ai_mode":                   s.effectiveAIMode(),
		"available_auto_categories": s.availableAutoCategories(),
		"rules":                     sanitized,
	})
}

func (s *Server) handleGetManifest(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	var filterPath string
	if err := s.db.QueryRowContext(r.Context(), `SELECT filter_json_path FROM media_files WHERE id = ?`, fileID).Scan(&filterPath); err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	cachedEngines := filter.ListCachedEngines(s.db, fileID)
	m, err := filter.ReadManifest(filterPath)
	if err != nil {
		writeJSON(w, http.StatusOK, map[string]any{"status": "missing", "path": filterPath, "manifest": nil, "cached_engines": cachedEngines})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "present", "path": filterPath, "manifest": m, "cached_engines": cachedEngines})
}

func (s *Server) handleSaveManifest(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	var (
		filterPath, fileHash, title string
		runtimeMS                   int64
	)
	err := s.db.QueryRowContext(r.Context(), `
		SELECT mf.filter_json_path, mf.file_hash, mi.title, mi.runtime_ms
		FROM media_files mf
		JOIN media_items mi ON mi.id = mf.media_item_id
		WHERE mf.id = ?
	`, fileID).Scan(&filterPath, &fileHash, &title, &runtimeMS)
	if err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	var m filter.Manifest
	if err := json.NewDecoder(r.Body).Decode(&m); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid manifest JSON")
		return
	}
	if m.Media.Title == "" {
		m.Media.Title = title
	}
	if m.Media.RuntimeMS == 0 {
		m.Media.RuntimeMS = runtimeMS
	}
	if m.Media.FileHash == "" {
		m.Media.FileHash = fileHash
	}
	m.Status = "edited"
	if err := filter.WriteManifest(filterPath, &m); err != nil {
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("failed to save manifest: %v", err))
		return
	}
	_, _ = s.db.ExecContext(r.Context(),
		`UPDATE media_files SET filter_status = 'present', filter_updated_at = ? WHERE id = ?`,
		time.Now().UTC().Format(time.RFC3339), fileID,
	)
	writeJSON(w, http.StatusOK, map[string]any{"status": "present", "manifest": m})
}

func (s *Server) handleGenerateManifest(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	var req struct {
		AIEngine             string `json:"ai_engine"`
		Replace              bool   `json:"replace"`
		Force                bool   `json:"force"`
		AllowRuntimeMismatch bool   `json:"allow_runtime_mismatch"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	targetEngine := filter.NormalizeEngine(req.AIEngine)
	if targetEngine == "" {
		var defEng string
		_ = s.db.QueryRowContext(r.Context(), `SELECT value FROM app_settings WHERE key = 'ai_engine'`).Scan(&defEng)
		targetEngine = filter.NormalizeEngine(defEng)
		if targetEngine == "" && s.effectiveAIMode() == "none" {
			targetEngine = "none"
		}
	}

	if !req.Force && targetEngine != "" {
		if cachedJSON, cachedRT, _, ok := filter.GetCachedFilter(s.db, fileID, targetEngine); ok {
			_, newRT, filterPath := filter.ResolveMediaKey(s.db, fileID)
			diff := newRT - cachedRT
			if diff < 0 {
				diff = -diff
			}
			if newRT > 0 && cachedRT > 0 && diff > 3000 && !req.AllowRuntimeMismatch {
				writeJSON(w, http.StatusConflict, map[string]any{
					"runtime_mismatch":  true,
					"diff_ms":           diff,
					"cached_runtime_ms": cachedRT,
					"new_runtime_ms":    newRT,
					"error":             fmt.Sprintf("Cached %s filter runtime differs by %ds from this file (possible different cut).", targetEngine, diff/1000),
				})
				return
			}
			var m filter.Manifest
			if json.Unmarshal([]byte(cachedJSON), &m) == nil && filterPath != "" {
				if err := filter.WriteManifest(filterPath, &m); err == nil {
					_, _ = s.db.ExecContext(r.Context(),
						`UPDATE media_files SET filter_status = 'present', filter_updated_at = ? WHERE id = ?`,
						time.Now().UTC().Format(time.RFC3339), fileID,
					)
					writeJSON(w, http.StatusOK, map[string]any{
						"status":   "restored",
						"cached":   true,
						"manifest": m,
					})
					return
				}
			}
		}
	}

	// Keep existing .filter.json intact until the new job completes (so canceling never loses the old filter).
	jobID, err := s.jobs.EnqueueWithEngine(r.Context(), fileID, req.AIEngine)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"job_id": jobID, "status": "queued"})
}

func (s *Server) handleRecheckSegment(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	segID := chi.URLParam(r, "segId")
	var filePath, filterPath string
	if err := s.db.QueryRowContext(r.Context(), `SELECT file_path, filter_json_path FROM media_files WHERE id = ?`, fileID).Scan(&filePath, &filterPath); err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	res, err := s.jobs.RecheckSegment(r.Context(), filePath, filterPath, segID)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if res.Removed {
		_, _ = s.db.ExecContext(r.Context(),
			`UPDATE media_files SET filter_status = 'present', filter_updated_at = ? WHERE id = ?`,
			time.Now().UTC().Format(time.RFC3339), fileID,
		)
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleDeleteSegment(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	segID := chi.URLParam(r, "segId")
	var filterPath string
	if err := s.db.QueryRowContext(r.Context(), `SELECT filter_json_path FROM media_files WHERE id = ?`, fileID).Scan(&filterPath); err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	m, removed, err := filter.RemoveSegment(filterPath, segID)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	if removed {
		_, _ = s.db.ExecContext(r.Context(),
			`UPDATE media_files SET filter_status = 'present', filter_updated_at = ? WHERE id = ?`,
			time.Now().UTC().Format(time.RFC3339), fileID,
		)
	}
	writeJSON(w, http.StatusOK, map[string]any{"removed": removed, "manifest": m})
}

func (s *Server) handleExportManifest(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	var filterPath string
	if err := s.db.QueryRowContext(r.Context(), `SELECT filter_json_path FROM media_files WHERE id = ?`, fileID).Scan(&filterPath); err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	data, err := os.ReadFile(filterPath)
	if err != nil {
		writeErr(w, http.StatusNotFound, "manifest file missing")
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", filepath.Base(filterPath)))
	_, _ = w.Write(data)
}

func (s *Server) handleImportManifest(w http.ResponseWriter, r *http.Request) {
	s.handleSaveManifest(w, r)
}

func (s *Server) handleListWordlists(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(), `SELECT id, term, category, enabled FROM wordlists ORDER BY term ASC`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()
	type row struct {
		ID       string `json:"id"`
		Term     string `json:"term"`
		Category string `json:"category"`
		Enabled  bool   `json:"enabled"`
	}
	out := []row{}
	for rows.Next() {
		var item row
		var en int
		if err := rows.Scan(&item.ID, &item.Term, &item.Category, &en); err == nil {
			item.Enabled = en == 1
			out = append(out, item)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"terms": out})
}

func (s *Server) handleAddWordlist(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Term     string `json:"term"`
		Category string `json:"category"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid request body")
		return
	}
	req.Term = strings.TrimSpace(req.Term)
	if req.Term == "" {
		writeErr(w, http.StatusBadRequest, "term required")
		return
	}
	if req.Category == "" {
		req.Category = "profanity_blasphemy"
	}
	id := uuid.NewString()
	_, err := s.db.ExecContext(r.Context(), `INSERT INTO wordlists (id, term, category, enabled) VALUES (?, ?, ?, 1)`, id, req.Term, req.Category)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "failed to save term")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"id": id, "term": req.Term, "category": req.Category, "enabled": true})
}

func (s *Server) handleDeleteWordlist(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	_, _ = s.db.ExecContext(r.Context(), `DELETE FROM wordlists WHERE id = ?`, id)
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

func (s *Server) handleListJobs(w http.ResponseWriter, r *http.Request) {
	rows, err := s.db.QueryContext(r.Context(), `
		SELECT j.id, j.type, COALESCE(j.media_file_id, ''), j.status, j.progress_pct, COALESCE(j.stage, ''), COALESCE(j.stats_json, ''), j.error_msg, COALESCE(j.started_at, ''), j.updated_at, COALESCE(mi.title, '')
		FROM jobs j
		LEFT JOIN media_files mf ON mf.id = j.media_file_id
		LEFT JOIN media_items mi ON mi.id = mf.media_item_id
		ORDER BY j.created_at DESC
		LIMIT 50
	`)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "database error")
		return
	}
	defer rows.Close()
	type jobRow struct {
		ID          string                `json:"id"`
		Type        string                `json:"type"`
		MediaFileID string                `json:"media_file_id"`
		Title       string                `json:"title"`
		Status      string                `json:"status"`
		ProgressPct float64               `json:"progress_pct"`
		Stage       string                `json:"stage"`
		Stats       *filter.AnalysisStats `json:"stats,omitempty"`
		ErrorMsg    string                `json:"error_msg"`
		StartedAt   string                `json:"started_at"`
		UpdatedAt   string                `json:"updated_at"`
	}
	out := []jobRow{}
	for rows.Next() {
		var jr jobRow
		var statsRaw string
		if err := rows.Scan(&jr.ID, &jr.Type, &jr.MediaFileID, &jr.Status, &jr.ProgressPct, &jr.Stage, &statsRaw, &jr.ErrorMsg, &jr.StartedAt, &jr.UpdatedAt, &jr.Title); err == nil {
			if statsRaw != "" {
				var st filter.AnalysisStats
				if json.Unmarshal([]byte(statsRaw), &st) == nil {
					jr.Stats = &st
				}
			}
			out = append(out, jr)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"jobs": out})
}

func (s *Server) handleCancelJob(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := s.jobs.CancelJob(id); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "canceled"})
}

func (s *Server) handleRestartJob(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	newID, err := s.jobs.RestartJob(r.Context(), id)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusAccepted, map[string]string{"job_id": newID, "status": "queued"})
}

func (s *Server) handleDeleteJob(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if err := s.jobs.DeleteJob(id); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "deleted"})
}

// --- Torrent Endpoints & Live SSE ---

func (s *Server) handleListTorrents(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"available":      s.torrents.Available(),
		"seeding_policy": s.torrents.SeedingPolicy(),
		"torrents":       s.torrents.ListSnapshots(),
	})
}

func (s *Server) handleTorrentEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeErr(w, http.StatusInternalServerError, "streaming unsupported")
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")

	send := func() {
		payload, _ := json.Marshal(map[string]any{
			"seeding_policy": s.torrents.SeedingPolicy(),
			"torrents":       s.torrents.ListSnapshots(),
		})
		_, _ = fmt.Fprintf(w, "data: %s\n\n", payload)
		flusher.Flush()
	}

	send()
	ticker := time.NewTicker(1 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			send()
		}
	}
}

func (s *Server) handleAddMagnet(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Magnet string `json:"magnet"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !strings.HasPrefix(strings.TrimSpace(req.Magnet), "magnet:?") {
		writeErr(w, http.StatusBadRequest, "valid magnet:? URI required")
		return
	}
	snap, err := s.torrents.AddMagnet(r.Context(), strings.TrimSpace(req.Magnet))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"torrent": snap})
}

func (s *Server) handleUploadTorrent(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseMultipartForm(12 << 20); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid multipart upload")
		return
	}
	f, _, err := r.FormFile("file")
	if err != nil {
		writeErr(w, http.StatusBadRequest, "missing .torrent file")
		return
	}
	defer f.Close()
	snap, err := s.torrents.AddTorrentFile(r.Context(), f)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"torrent": snap})
}

func (s *Server) handlePauseTorrent(w http.ResponseWriter, r *http.Request) {
	if err := s.torrents.Pause(chi.URLParam(r, "hash")); err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "paused"})
}

func (s *Server) handleResumeTorrent(w http.ResponseWriter, r *http.Request) {
	if err := s.torrents.Resume(chi.URLParam(r, "hash")); err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "resumed"})
}

func (s *Server) handleRemoveTorrent(w http.ResponseWriter, r *http.Request) {
	del := r.URL.Query().Get("delete_files") == "1"
	if err := s.torrents.Remove(chi.URLParam(r, "hash"), del); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "removed"})
}

// --- Streaming Endpoints ---

func (s *Server) handleStartStream(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	var req struct {
		StartSec     float64 `json:"start_sec"`
		SupportsHEVC bool    `json:"supports_hevc"`
		SupportsAV1  bool    `json:"supports_av1"`
		SupportsVP9  bool    `json:"supports_vp9"`
	}
	_ = json.NewDecoder(r.Body).Decode(&req)

	var filePath, container, videoCodec, audioJSON, filterJSONPath string
	err := s.db.QueryRowContext(r.Context(),
		`SELECT file_path, container, video_codec, audio_codecs_json, filter_json_path FROM media_files WHERE id = ?`,
		fileID,
	).Scan(&filePath, &container, &videoCodec, &audioJSON, &filterJSONPath)
	if err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	if _, err := os.Stat(filePath); err != nil {
		writeErr(w, http.StatusNotFound, "video file missing on disk")
		return
	}

	filterStatus := "missing"
	if st, err := os.Stat(filterJSONPath); err == nil && !st.IsDir() {
		filterStatus = "present"
	}
	if u := currentUser(r); u.Role != "admin" && filterStatus != "present" {
		writeErr(w, http.StatusForbidden, "Filter file (.filter.json) is missing. Only an admin can play unfiltered media.")
		return
	}

	var audioCodecs []string
	_ = json.Unmarshal([]byte(audioJSON), &audioCodecs)
	decision := stream.DecidePlayback(container, videoCodec, audioCodecs, stream.ClientCaps{
		SupportsHEVC: req.SupportsHEVC,
		SupportsAV1:  req.SupportsAV1,
		SupportsVP9:  req.SupportsVP9,
	})

	if decision.Mode == stream.ModeDirectPlay {
		writeJSON(w, http.StatusOK, map[string]any{
			"mode":             decision.Mode,
			"reason":           decision.Reason,
			"url":              fmt.Sprintf("/api/stream/%s/direct", fileID),
			"filter_status":    filterStatus,
			"filter_json_path": filterJSONPath,
		})
		return
	}

	sess, err := s.streams.StartHLSSession(fileID, filePath, decision.Mode, req.StartSec)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, fmt.Sprintf("failed to start FFmpeg HLS stream: %v", err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"mode":             decision.Mode,
		"reason":           decision.Reason,
		"session_id":       sess.ID,
		"url":              fmt.Sprintf("/api/hls/%s/index.m3u8", sess.ID),
		"start_sec":        req.StartSec,
		"filter_status":    filterStatus,
		"filter_json_path": filterJSONPath,
	})
}

func (s *Server) handleDirectStream(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	var filePath, filterJSONPath string
	if err := s.db.QueryRowContext(r.Context(), `SELECT file_path, COALESCE(filter_json_path, '') FROM media_files WHERE id = ?`, fileID).Scan(&filePath, &filterJSONPath); err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	if u := currentUser(r); u.Role != "admin" {
		if st, err := os.Stat(filterJSONPath); err != nil || st.IsDir() {
			writeErr(w, http.StatusForbidden, "Filter file (.filter.json) is missing. Only an admin can play unfiltered media.")
			return
		}
	}
	f, err := os.Open(filePath)
	if err != nil {
		writeErr(w, http.StatusNotFound, "file not readable")
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "stat error")
		return
	}
	http.ServeContent(w, r, filepath.Base(filePath), st.ModTime(), f)
}

func (s *Server) handleHLSFile(w http.ResponseWriter, r *http.Request) {
	sessionID := chi.URLParam(r, "sessionId")
	filename := filepath.Base(chi.URLParam(r, "filename"))

	sess, ok := s.streams.GetSession(sessionID)
	if !ok {
		writeErr(w, http.StatusNotFound, "stream session expired")
		return
	}
	target := filepath.Join(sess.Dir, filename)
	if !strings.HasPrefix(target, sess.Dir+string(filepath.Separator)) {
		writeErr(w, http.StatusForbidden, "invalid path")
		return
	}
	switch strings.ToLower(filepath.Ext(filename)) {
	case ".m3u8":
		w.Header().Set("Content-Type", "application/vnd.apple.mpegurl")
		w.Header().Set("Cache-Control", "no-store")
	case ".ts":
		w.Header().Set("Content-Type", "video/mp2t")
		w.Header().Set("Cache-Control", "public, max-age=3600")
	}
	http.ServeFile(w, r, target)
}

func (s *Server) handleStopHLS(w http.ResponseWriter, r *http.Request) {
	s.streams.StopSession(chi.URLParam(r, "sessionId"))
	writeJSON(w, http.StatusOK, map[string]string{"status": "stopped"})
}

func (s *Server) handleSubtitleVTT(w http.ResponseWriter, r *http.Request) {
	fileID := chi.URLParam(r, "fileId")
	idx, err := strconv.Atoi(chi.URLParam(r, "trackIdx"))
	if err != nil {
		writeErr(w, http.StatusBadRequest, "invalid track index")
		return
	}
	var filePath, subJSON string
	if err := s.db.QueryRowContext(r.Context(), `SELECT file_path, subtitle_tracks_json FROM media_files WHERE id = ?`, fileID).Scan(&filePath, &subJSON); err != nil {
		writeErr(w, http.StatusNotFound, "media file not found")
		return
	}
	var subs []media.SubtitleTrack
	_ = json.Unmarshal([]byte(subJSON), &subs)

	var found *media.SubtitleTrack
	for i := range subs {
		if subs[i].Index == idx {
			found = &subs[i]
			break
		}
	}
	if found == nil {
		writeErr(w, http.StatusNotFound, "subtitle track not found")
		return
	}
	input := filePath
	if found.External && found.Path != "" {
		input = found.Path
	}
	vtt, err := s.streams.ExtractSubtitleVTT(r.Context(), input, found.Index, found.External)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	w.Header().Set("Content-Type", "text/vtt; charset=utf-8")
	_, _ = w.Write(vtt)
}

func (s *Server) issueSessionAndDevice(w http.ResponseWriter, r *http.Request, userID string) error {
	if err := s.issueSessionOnly(w, r, userID); err != nil {
		return err
	}
	var devRaw string
	if c, err := r.Cookie(deviceCookieName); err == nil && c.Value != "" {
		devRaw = c.Value
	}
	if devRaw == "" {
		var devHash string
		var err error
		devRaw, devHash, err = auth.NewToken()
		if err != nil {
			return err
		}
		expires := time.Now().UTC().Add(time.Duration(s.cfg.DeviceTTLDays) * 24 * time.Hour)
		_, err = s.db.ExecContext(r.Context(),
			`INSERT INTO trusted_devices (id, user_id, device_token_hash, device_label, expires_at) VALUES (?, ?, ?, ?, ?)`,
			uuid.NewString(), userID, devHash, r.UserAgent(), expires.Format("2006-01-02 15:04:05"),
		)
		if err != nil {
			return err
		}
	} else {
		devHash := auth.HashToken(devRaw)
		var existing string
		expires := time.Now().UTC().Add(time.Duration(s.cfg.DeviceTTLDays) * 24 * time.Hour)
		err := s.db.QueryRowContext(r.Context(),
			`SELECT id FROM trusted_devices WHERE user_id = ? AND device_token_hash = ?`,
			userID, devHash,
		).Scan(&existing)
		if errors.Is(err, sql.ErrNoRows) {
			_, _ = s.db.ExecContext(r.Context(),
				`INSERT INTO trusted_devices (id, user_id, device_token_hash, device_label, expires_at) VALUES (?, ?, ?, ?, ?)`,
				uuid.NewString(), userID, devHash, r.UserAgent(), expires.Format("2006-01-02 15:04:05"),
			)
		} else {
			_, _ = s.db.ExecContext(r.Context(),
				`UPDATE trusted_devices SET last_seen_at = datetime('now'), expires_at = ? WHERE id = ?`,
				expires.Format("2006-01-02 15:04:05"), existing,
			)
		}
	}
	http.SetCookie(w, &http.Cookie{
		Name:     deviceCookieName,
		Value:    devRaw,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   s.cfg.DeviceTTLDays * 86400,
	})
	return nil
}

func (s *Server) issueSessionOnly(w http.ResponseWriter, r *http.Request, userID string) error {
	raw, hash, err := auth.NewToken()
	if err != nil {
		return err
	}
	expires := time.Now().UTC().Add(time.Duration(s.cfg.SessionTTLHours) * time.Hour)
	_, err = s.db.ExecContext(r.Context(),
		`INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`,
		uuid.NewString(), userID, hash, expires.Format("2006-01-02 15:04:05"),
	)
	if err != nil {
		return err
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookieName,
		Value:    raw,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   s.cfg.SessionTTLHours * 3600,
	})
	return nil
}

func (s *Server) lookupSessionUser(r *http.Request) *AuthUser {
	c, err := r.Cookie(sessionCookieName)
	if err != nil || c.Value == "" {
		return nil
	}
	var u AuthUser
	var onboarded, hasPIN int
	err = s.db.QueryRowContext(r.Context(), `
		SELECT u.id, u.username, u.role, u.onboarding_completed, u.theme,
		       CASE WHEN u.pin_hash IS NOT NULL AND u.pin_hash != '' THEN 1 ELSE 0 END
		FROM sessions s
		JOIN users u ON u.id = s.user_id
		WHERE s.token_hash = ? AND s.expires_at > datetime('now')
	`, auth.HashToken(c.Value)).Scan(&u.ID, &u.Username, &u.Role, &onboarded, &u.Theme, &hasPIN)
	if err != nil {
		return nil
	}
	u.OnboardingCompleted = onboarded == 1
	u.HasPIN = hasPIN == 1
	return &u
}

func (s *Server) requireAuth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		u := s.lookupSessionUser(r)
		if u == nil {
			writeErr(w, http.StatusUnauthorized, "authentication required")
			return
		}
		ctx := context.WithValue(r.Context(), userCtxKey, u)
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

func (s *Server) requireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		u := currentUser(r)
		if u == nil || u.Role != "admin" {
			writeErr(w, http.StatusForbidden, "admin access required")
			return
		}
		next(w, r)
	}
}

func currentUser(r *http.Request) *AuthUser {
	u, _ := r.Context().Value(userCtxKey).(*AuthUser)
	return u
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
