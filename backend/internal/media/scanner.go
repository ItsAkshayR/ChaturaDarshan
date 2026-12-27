package media

import (
	"context"
	"database/sql"
	"encoding/json"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

var videoExts = map[string]bool{
	".mp4":  true,
	".mkv":  true,
	".avi":  true,
	".mov":  true,
	".webm": true,
	".m4v":  true,
	".ts":   true,
	".wmv":  true,
}

var yearRegex = regexp.MustCompile(`\b(19\d{2}|20\d{2})\b`)

// ScanResult reports counts from a library scan including .filter.json parity.
type ScanResult struct {
	LibraryID      string `json:"library_id"`
	FilesFound     int    `json:"files_found"`
	FilesAdded     int    `json:"files_added"`
	FilesUpdated   int    `json:"files_updated"`
	ManifestsFound int    `json:"manifests_found"`
	ManifestsMiss  int    `json:"manifests_missing"`
	ProbeWarnings  int    `json:"probe_warnings"`
}

// FilterJSONPath returns the expected 1:1 sidecar path in the same folder as videoPath.
func FilterJSONPath(videoPath string) string {
	dir := filepath.Dir(videoPath)
	base := strings.TrimSuffix(filepath.Base(videoPath), filepath.Ext(videoPath))
	return filepath.Join(dir, base+".filter.json")
}

// ScanLibrary walks a library directory, indexes video files, caches ffprobe info,
// and checks 1:1 .filter.json parity inside each folder.
func ScanLibrary(ctx context.Context, conn *sql.DB, ffprobeBin, libraryID, libraryPath, libraryType string) (ScanResult, error) {
	res := ScanResult{LibraryID: libraryID}

	err := filepath.WalkDir(libraryPath, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			log.Printf("scan walk warning %s: %v", path, walkErr)
			return nil
		}
		if d.IsDir() {
			// Skip hidden directories
			if strings.HasPrefix(d.Name(), ".") && path != libraryPath {
				return filepath.SkipDir
			}
			return nil
		}
		ext := strings.ToLower(filepath.Ext(d.Name()))
		if !videoExts[ext] {
			return nil
		}
		res.FilesFound++

		folderPath := filepath.Dir(path)
		filterPath := FilterJSONPath(path)
		filterStatus := "missing"
		if st, err := os.Stat(filterPath); err == nil && !st.IsDir() {
			filterStatus = "present"
			res.ManifestsFound++
		} else {
			res.ManifestsMiss++
		}

		fileHash, sizeBytes, err := PartialFileHash(path)
		if err != nil {
			log.Printf("hash warning %s: %v", path, err)
		}

		var existingID, existingItemID, existingHash string
		err = conn.QueryRowContext(ctx,
			`SELECT id, media_item_id, file_hash FROM media_files WHERE file_path = ?`,
			path,
		).Scan(&existingID, &existingItemID, &existingHash)

		title, year := ParseTitleYear(filepath.Base(path))
		itemType := "movie"
		if libraryType == "tv" {
			itemType = "episode"
		}

		if err == sql.ErrNoRows {
			probe, probeErr := ProbeFile(ctx, ffprobeBin, path)
			if probeErr != nil {
				res.ProbeWarnings++
				log.Printf("probe warning: %v", probeErr)
			}
			audioJSON, _ := json.Marshal(probe.AudioCodecs)
			subJSON, _ := json.Marshal(probe.SubtitleTracks)

			itemID := uuid.NewString()
			fileID := uuid.NewString()
			var yearVal any = nil
			if year > 0 {
				yearVal = year
			}

			_, err = conn.ExecContext(ctx,
				`INSERT INTO media_items (id, library_id, type, title, year, runtime_ms) VALUES (?, ?, ?, ?, ?, ?)`,
				itemID, libraryID, itemType, title, yearVal, probe.RuntimeMS,
			)
			if err != nil {
				return err
			}

			_, err = conn.ExecContext(ctx,
				`INSERT INTO media_files (
					id, media_item_id, folder_path, file_path, size_bytes, file_hash,
					container, video_codec, audio_codecs_json, subtitle_tracks_json,
					bitrate, width, height, filter_json_path, filter_status, filter_updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
				fileID, itemID, folderPath, path, sizeBytes, fileHash,
				probe.Container, probe.VideoCodec, string(audioJSON), string(subJSON),
				probe.Bitrate, probe.Width, probe.Height, filterPath, filterStatus, time.Now().UTC().Format(time.RFC3339),
			)
			if err != nil {
				return err
			}
			res.FilesAdded++
		} else if err == nil {
			if existingHash != fileHash {
				probe, probeErr := ProbeFile(ctx, ffprobeBin, path)
				if probeErr != nil {
					res.ProbeWarnings++
					log.Printf("probe warning: %v", probeErr)
				}
				audioJSON, _ := json.Marshal(probe.AudioCodecs)
				subJSON, _ := json.Marshal(probe.SubtitleTracks)
				_, _ = conn.ExecContext(ctx,
					`UPDATE media_items SET runtime_ms = ? WHERE id = ?`,
					probe.RuntimeMS, existingItemID,
				)
				_, _ = conn.ExecContext(ctx,
					`UPDATE media_files SET
						folder_path = ?, size_bytes = ?, file_hash = ?, container = ?, video_codec = ?,
						audio_codecs_json = ?, subtitle_tracks_json = ?, bitrate = ?, width = ?, height = ?,
						filter_json_path = ?, filter_status = ?, filter_updated_at = ?
					 WHERE id = ?`,
					folderPath, sizeBytes, fileHash, probe.Container, probe.VideoCodec,
					string(audioJSON), string(subJSON), probe.Bitrate, probe.Width, probe.Height,
					filterPath, filterStatus, time.Now().UTC().Format(time.RFC3339), existingID,
				)
			} else {
				_, _ = conn.ExecContext(ctx,
					`UPDATE media_files SET filter_json_path = ?, filter_status = ?, filter_updated_at = ? WHERE id = ?`,
					filterPath, filterStatus, time.Now().UTC().Format(time.RFC3339), existingID,
				)
			}
			res.FilesUpdated++
		} else {
			return err
		}
		return nil
	})
	if err != nil {
		return res, err
	}

	_, _ = conn.ExecContext(ctx,
		`UPDATE libraries SET last_scanned_at = ? WHERE id = ?`,
		time.Now().UTC().Format(time.RFC3339), libraryID,
	)
	return res, nil
}

// ParseTitleYear turns a filename like "My.Movie.2024.1080p.mkv" into ("My Movie", 2024).
func ParseTitleYear(filename string) (string, int) {
	base := strings.TrimSuffix(filename, filepath.Ext(filename))
	cleaned := strings.NewReplacer(".", " ", "_", " ").Replace(base)
	year := 0
	if loc := yearRegex.FindStringIndex(cleaned); loc != nil {
		if y, err := strconv.Atoi(cleaned[loc[0]:loc[1]]); err == nil {
			year = y
			if loc[0] > 0 {
				cleaned = cleaned[:loc[0]]
			}
		}
	}
	title := strings.Join(strings.Fields(cleaned), " ")
	title = strings.Trim(title, " -([")
	if title == "" {
		title = base
	}
	return title, year
}
