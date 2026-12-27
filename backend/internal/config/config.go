package config

import (
	"os"
	"path/filepath"
	"strconv"
)

// Config holds server configuration loaded from environment variables.
type Config struct {
	Port            string
	ConfigDir       string
	DBPath          string
	ImagesDir       string
	MediaRoot       string
	DownloadsDir    string
	HLSWorkDir      string
	FFmpegBin       string
	FFprobeBin      string
	HWAccel         string // auto, none, vaapi, nvenc, qsv, videotoolbox
	AIMode          string // high, low, none
	AIWorkerURL     string
	TMDBAPIKey      string
	AdminUser       string
	AdminPassword   string
	SessionTTLHours int
	DeviceTTLDays   int
}

// Load reads environment variables and returns populated Config with safe defaults.
func Load() Config {
	configDir := env("CD_CONFIG_DIR", "./config")
	hlsDir := env("CD_HLS_DIR", filepath.Join(os.TempDir(), "chaturadarshan-hls"))
	return Config{
		Port:            env("CD_PORT", "8080"),
		ConfigDir:       configDir,
		DBPath:          env("CD_DB_PATH", filepath.Join(configDir, "chaturadarshan.db")),
		ImagesDir:       env("CD_IMAGES_DIR", filepath.Join(configDir, "images")),
		MediaRoot:       env("CD_MEDIA_ROOT", "./media"),
		DownloadsDir:    env("CD_DOWNLOADS_DIR", "./downloads"),
		HLSWorkDir:      hlsDir,
		FFmpegBin:       env("CD_FFMPEG_BIN", "ffmpeg"),
		FFprobeBin:      env("CD_FFPROBE_BIN", "ffprobe"),
		HWAccel:         env("CD_HW_ACCEL", "auto"),
		AIMode:          loadAIMode(),
		AIWorkerURL:     env("CD_AI_WORKER_URL", ""),
		TMDBAPIKey:      env("CD_TMDB_API_KEY", ""),
		AdminUser:       env("CD_ADMIN_USER", ""),
		AdminPassword:   env("CD_ADMIN_PASSWORD", ""),
		SessionTTLHours: envInt("CD_SESSION_TTL_HOURS", 24*14),
		DeviceTTLDays:   envInt("CD_DEVICE_TTL_DAYS", 90),
	}
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func loadAIMode() string {
	switch os.Getenv("CD_AI_MODE") {
	case "high", "low", "none":
		return os.Getenv("CD_AI_MODE")
	default:
		if os.Getenv("CD_AI_WORKER_URL") != "" {
			return "low"
		}
		return "none"
	}
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil && n > 0 {
			return n
		}
	}
	return fallback
}
