package db

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	_ "modernc.org/sqlite"
)

// Open initializes the SQLite database in WAL mode and runs schema migrations.
func Open(path string) (*sql.DB, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, fmt.Errorf("create db dir: %w", err)
	}

	dsn := fmt.Sprintf("file:%s?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)", path)
	conn, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	conn.SetMaxOpenConns(4)

	if err := conn.Ping(); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("ping sqlite: %w", err)
	}

	if err := migrate(conn); err != nil {
		_ = conn.Close()
		return nil, fmt.Errorf("migrate sqlite: %w", err)
	}

	return conn, nil
}

func migrate(conn *sql.DB) error {
	schema := `
CREATE TABLE IF NOT EXISTS app_settings (
	key TEXT PRIMARY KEY,
	value TEXT NOT NULL,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
	id TEXT PRIMARY KEY,
	username TEXT NOT NULL UNIQUE COLLATE NOCASE,
	password_hash TEXT NOT NULL,
	pin_hash TEXT,
	role TEXT NOT NULL CHECK(role IN ('admin', 'user')) DEFAULT 'user',
	onboarding_completed INTEGER NOT NULL DEFAULT 0,
	theme TEXT NOT NULL CHECK(theme IN ('dark', 'light')) DEFAULT 'dark',
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS user_filter_rules (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	category TEXT NOT NULL,
	action TEXT NOT NULL CHECK(action IN ('allow', 'mute', 'blur', 'blur_mute', 'blackout', 'blackout_mute', 'skip')) DEFAULT 'allow',
	updated_at TEXT NOT NULL DEFAULT (datetime('now')),
	PRIMARY KEY (user_id, category)
);

CREATE TABLE IF NOT EXISTS wordlists (
	id TEXT PRIMARY KEY,
	term TEXT NOT NULL,
	category TEXT NOT NULL DEFAULT 'profanity_blasphemy',
	is_regex INTEGER NOT NULL DEFAULT 0,
	enabled INTEGER NOT NULL DEFAULT 1,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS sessions (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	token_hash TEXT NOT NULL UNIQUE,
	expires_at TEXT NOT NULL,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS trusted_devices (
	id TEXT PRIMARY KEY,
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	device_token_hash TEXT NOT NULL UNIQUE,
	device_label TEXT NOT NULL DEFAULT '',
	last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
	expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS libraries (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	path TEXT NOT NULL UNIQUE,
	type TEXT NOT NULL CHECK(type IN ('movie', 'tv')) DEFAULT 'movie',
	last_scanned_at TEXT,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS media_items (
	id TEXT PRIMARY KEY,
	library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
	parent_id TEXT REFERENCES media_items(id) ON DELETE CASCADE,
	type TEXT NOT NULL CHECK(type IN ('movie', 'series', 'season', 'episode')) DEFAULT 'movie',
	title TEXT NOT NULL,
	year INTEGER,
	season_num INTEGER,
	episode_num INTEGER,
	runtime_ms INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tmdb_metadata (
	media_item_id TEXT PRIMARY KEY REFERENCES media_items(id) ON DELETE CASCADE,
	tmdb_id INTEGER NOT NULL,
	overview TEXT NOT NULL DEFAULT '',
	poster_file TEXT NOT NULL DEFAULT '',
	backdrop_file TEXT NOT NULL DEFAULT '',
	genres_json TEXT NOT NULL DEFAULT '[]',
	release_date TEXT NOT NULL DEFAULT '',
	rating REAL NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS media_files (
	id TEXT PRIMARY KEY,
	media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
	folder_path TEXT NOT NULL,
	file_path TEXT NOT NULL UNIQUE,
	size_bytes INTEGER NOT NULL DEFAULT 0,
	file_hash TEXT NOT NULL DEFAULT '',
	container TEXT NOT NULL DEFAULT '',
	video_codec TEXT NOT NULL DEFAULT '',
	audio_codecs_json TEXT NOT NULL DEFAULT '[]',
	subtitle_tracks_json TEXT NOT NULL DEFAULT '[]',
	bitrate INTEGER NOT NULL DEFAULT 0,
	width INTEGER NOT NULL DEFAULT 0,
	height INTEGER NOT NULL DEFAULT 0,
	filter_json_path TEXT NOT NULL DEFAULT '',
	filter_status TEXT NOT NULL CHECK(filter_status IN ('present', 'missing', 'queued', 'analyzing', 'error')) DEFAULT 'missing',
	filter_updated_at TEXT
);

CREATE TABLE IF NOT EXISTS watch_progress (
	user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	media_item_id TEXT NOT NULL REFERENCES media_items(id) ON DELETE CASCADE,
	position_ms INTEGER NOT NULL DEFAULT 0,
	completed INTEGER NOT NULL DEFAULT 0,
	updated_at TEXT NOT NULL DEFAULT (datetime('now')),
	PRIMARY KEY (user_id, media_item_id)
);

CREATE TABLE IF NOT EXISTS jobs (
	id TEXT PRIMARY KEY,
	type TEXT NOT NULL,
	media_file_id TEXT REFERENCES media_files(id) ON DELETE SET NULL,
	status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'canceled')) DEFAULT 'queued',
	progress_pct REAL NOT NULL DEFAULT 0,
	stage TEXT NOT NULL DEFAULT '',
	stats_json TEXT NOT NULL DEFAULT '',
	error_msg TEXT NOT NULL DEFAULT '',
	started_at TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS torrents (
	id TEXT PRIMARY KEY,
	info_hash TEXT NOT NULL UNIQUE,
	name TEXT NOT NULL DEFAULT '',
	magnet_uri TEXT NOT NULL DEFAULT '',
	save_path TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'fetching_metadata',
	progress_pct REAL NOT NULL DEFAULT 0,
	downloaded_bytes INTEGER NOT NULL DEFAULT 0,
	total_bytes INTEGER NOT NULL DEFAULT 0,
	uploaded_bytes INTEGER NOT NULL DEFAULT 0,
	download_bps INTEGER NOT NULL DEFAULT 0,
	upload_bps INTEGER NOT NULL DEFAULT 0,
	seeding_stopped INTEGER NOT NULL DEFAULT 0,
	filter_enqueued INTEGER NOT NULL DEFAULT 0,
	paused INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL DEFAULT (datetime('now')),
	updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS filter_cache (
	media_key TEXT NOT NULL,
	engine TEXT NOT NULL,
	runtime_ms INTEGER NOT NULL DEFAULT 0,
	manifest_json TEXT NOT NULL,
	job_id TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL DEFAULT (datetime('now')),
	PRIMARY KEY (media_key, engine)
);

CREATE INDEX IF NOT EXISTS idx_media_items_library ON media_items(library_id);
CREATE INDEX IF NOT EXISTS idx_media_files_item ON media_files(media_item_id);
CREATE INDEX IF NOT EXISTS idx_media_files_folder ON media_files(folder_path);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE INDEX IF NOT EXISTS idx_trusted_devices_token ON trusted_devices(device_token_hash);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_filter_cache_job ON filter_cache(job_id);

INSERT OR IGNORE INTO app_settings (key, value) VALUES ('torrent_seeding_policy', 'until_complete');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('tmdb_api_key', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ai_worker_url', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ollama_url', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ollama_model', '');
INSERT OR IGNORE INTO app_settings (key, value) VALUES ('ai_sample_interval_sec', '2');
`
	if _, err := conn.Exec(schema); err != nil {
		return err
	}

	// Safely upgrade existing user_filter_rules tables that predate blur / blur_mute actions.
	var tableSQL string
	if err := conn.QueryRow(`SELECT COALESCE(sql, '') FROM sqlite_master WHERE type='table' AND name='user_filter_rules'`).Scan(&tableSQL); err == nil {
		if tableSQL != "" && !strings.Contains(tableSQL, "'blur'") {
			_, _ = conn.Exec(`
				PRAGMA foreign_keys=OFF;
				CREATE TABLE user_filter_rules_new (
					user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
					category TEXT NOT NULL,
					action TEXT NOT NULL CHECK(action IN ('allow', 'mute', 'blur', 'blur_mute', 'blackout', 'blackout_mute', 'skip')) DEFAULT 'allow',
					updated_at TEXT NOT NULL DEFAULT (datetime('now')),
					PRIMARY KEY (user_id, category)
				);
				INSERT INTO user_filter_rules_new (user_id, category, action, updated_at)
				SELECT user_id, category, action, updated_at FROM user_filter_rules;
				DROP TABLE user_filter_rules;
				ALTER TABLE user_filter_rules_new RENAME TO user_filter_rules;
				PRAGMA foreign_keys=ON;
			`)
		}
	}

	var jobsSQL string
	if err := conn.QueryRow(`SELECT COALESCE(sql, '') FROM sqlite_master WHERE type='table' AND name='jobs'`).Scan(&jobsSQL); err == nil {
		if jobsSQL != "" && !strings.Contains(jobsSQL, "'canceled'") {
			_, _ = conn.Exec(`
				PRAGMA foreign_keys=OFF;
				CREATE TABLE jobs_new (
					id TEXT PRIMARY KEY,
					type TEXT NOT NULL,
					media_file_id TEXT REFERENCES media_files(id) ON DELETE SET NULL,
					status TEXT NOT NULL CHECK(status IN ('queued', 'running', 'completed', 'failed', 'canceled')) DEFAULT 'queued',
					progress_pct INTEGER NOT NULL DEFAULT 0,
					error_msg TEXT NOT NULL DEFAULT '',
					created_at TEXT NOT NULL DEFAULT (datetime('now')),
					updated_at TEXT NOT NULL DEFAULT (datetime('now'))
				);
				INSERT INTO jobs_new (id, type, media_file_id, status, progress_pct, error_msg, created_at, updated_at)
				SELECT id, type, media_file_id, status, progress_pct, error_msg, created_at, updated_at FROM jobs;
				DROP TABLE jobs;
				ALTER TABLE jobs_new RENAME TO jobs;
				PRAGMA foreign_keys=ON;
			`)
		}
	}
	_, _ = conn.Exec(`ALTER TABLE jobs ADD COLUMN stage TEXT NOT NULL DEFAULT ''`)
	_, _ = conn.Exec(`ALTER TABLE jobs ADD COLUMN stats_json TEXT NOT NULL DEFAULT ''`)
	_, _ = conn.Exec(`ALTER TABLE jobs ADD COLUMN started_at TEXT NOT NULL DEFAULT ''`)
	return nil
}
