package main

import (
	"context"
	"database/sql"
	"errors"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/google/uuid"

	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/api"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/auth"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/config"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/db"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/filter"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/stream"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/tmdb"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/torrent"
	"github.com/ItsAkshayR/ChaturaDarshan/backend/internal/web"
)

func main() {
	cfg := config.Load()

	for _, dir := range []string{cfg.ConfigDir, cfg.ImagesDir, cfg.MediaRoot, cfg.DownloadsDir} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			log.Printf("warning: could not create dir %s: %v", dir, err)
		}
	}

	conn, err := db.Open(cfg.DBPath)
	if err != nil {
		log.Fatalf("database init failed: %v", err)
	}
	defer conn.Close()

	if err := seedEnvAdmin(conn, cfg); err != nil {
		log.Printf("warning: env admin seed skipped: %v", err)
	}

	streams, err := stream.NewManager(cfg.FFmpegBin, cfg.HLSWorkDir, cfg.HWAccel)
	if err != nil {
		log.Fatalf("stream manager init failed: %v", err)
	}
	defer streams.CloseAll()

	jobs := filter.NewJobRunner(conn, cfg.AIWorkerURL)
	defer jobs.Stop()

	tmdbClient := tmdb.NewClient(cfg.ImagesDir)

	torrents := torrent.NewManager(conn, cfg.DownloadsDir, cfg.FFprobeBin, jobs)
	defer torrents.Close()

	srv := api.NewServer(cfg, conn, streams, jobs, tmdbClient, torrents, web.SPAHandler())
	httpServer := &http.Server{
		Addr:         ":" + cfg.Port,
		Handler:      srv.Router(),
		ReadTimeout:  30 * time.Second,
		WriteTimeout: 0, // Allow long-running streaming/SSE/range responses
		IdleTimeout:  120 * time.Second,
	}

	go func() {
		log.Printf("ChaturaDarshan listening on http://0.0.0.0:%s (media: %s)", cfg.Port, cfg.MediaRoot)
		if err := httpServer.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("server failed: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	log.Println("shutting down ChaturaDarshan...")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	_ = httpServer.Shutdown(ctx)
}

func seedEnvAdmin(conn *sql.DB, cfg config.Config) error {
	if cfg.AdminUser == "" || cfg.AdminPassword == "" {
		return nil
	}
	var count int
	if err := conn.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&count); err != nil {
		return err
	}
	if count > 0 {
		return nil
	}
	hash, err := auth.HashSecret(cfg.AdminPassword)
	if err != nil {
		return err
	}
	_, err = conn.Exec(
		`INSERT INTO users (id, username, password_hash, role, onboarding_completed, theme) VALUES (?, ?, ?, 'admin', 0, 'dark')`,
		uuid.NewString(), cfg.AdminUser, hash,
	)
	if err == nil {
		log.Printf("seeded initial admin user %q from environment", cfg.AdminUser)
	}
	return err
}
