package media

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// SubtitleTrack describes an embedded or sidecar subtitle stream.
type SubtitleTrack struct {
	Index    int    `json:"index"`
	Codec    string `json:"codec"`
	Language string `json:"language"`
	Title    string `json:"title"`
	External bool   `json:"external"`
	Path     string `json:"path,omitempty"`
}

// ProbeInfo holds cached media metadata extracted via ffprobe.
type ProbeInfo struct {
	Container      string          `json:"container"`
	VideoCodec     string          `json:"video_codec"`
	AudioCodecs    []string        `json:"audio_codecs"`
	SubtitleTracks []SubtitleTrack `json:"subtitle_tracks"`
	RuntimeMS      int64           `json:"runtime_ms"`
	Bitrate        int64           `json:"bitrate"`
	Width          int             `json:"width"`
	Height         int             `json:"height"`
}

type ffprobeOutput struct {
	Format struct {
		FormatName string `json:"format_name"`
		Duration   string `json:"duration"`
		BitRate    string `json:"bit_rate"`
	} `json:"format"`
	Streams []struct {
		Index     int    `json:"index"`
		CodecName string `json:"codec_name"`
		CodecType string `json:"codec_type"`
		Width     int    `json:"width"`
		Height    int    `json:"height"`
		Tags      struct {
			Language string `json:"language"`
			Title    string `json:"title"`
		} `json:"tags"`
	} `json:"streams"`
}

// ProbeFile executes ffprobe on a video file and also detects adjacent .srt/.vtt sidecars.
func ProbeFile(ctx context.Context, ffprobeBin, filePath string) (ProbeInfo, error) {
	info := ProbeInfo{
		Container:      strings.TrimPrefix(strings.ToLower(filepath.Ext(filePath)), "."),
		AudioCodecs:    []string{},
		SubtitleTracks: []SubtitleTrack{},
	}

	probeCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	cmd := exec.CommandContext(
		probeCtx,
		ffprobeBin,
		"-v", "quiet",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		filePath,
	)
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		// Still attach sidecar subtitles even if ffprobe is unavailable.
		info.SubtitleTracks = append(info.SubtitleTracks, findSidecarSubtitles(filePath, 1000)...)
		return info, fmt.Errorf("ffprobe failed for %s: %w", filePath, err)
	}

	var parsed ffprobeOutput
	if err := json.Unmarshal(out.Bytes(), &parsed); err != nil {
		info.SubtitleTracks = append(info.SubtitleTracks, findSidecarSubtitles(filePath, 1000)...)
		return info, fmt.Errorf("parse ffprobe json: %w", err)
	}

	if parsed.Format.FormatName != "" {
		info.Container = strings.Split(parsed.Format.FormatName, ",")[0]
	}
	if sec, err := strconv.ParseFloat(parsed.Format.Duration, 64); err == nil && sec > 0 {
		info.RuntimeMS = int64(sec * 1000)
	}
	if br, err := strconv.ParseInt(parsed.Format.BitRate, 10, 64); err == nil && br > 0 {
		info.Bitrate = br
	}

	for _, s := range parsed.Streams {
		switch s.CodecType {
		case "video":
			if info.VideoCodec == "" && s.CodecName != "mjpeg" && s.CodecName != "png" {
				info.VideoCodec = strings.ToLower(s.CodecName)
				info.Width = s.Width
				info.Height = s.Height
			}
		case "audio":
			if s.CodecName != "" {
				info.AudioCodecs = append(info.AudioCodecs, strings.ToLower(s.CodecName))
			}
		case "subtitle":
			codec := strings.ToLower(s.CodecName)
			if codec == "subrip" || codec == "srt" || codec == "ass" || codec == "ssa" || codec == "webvtt" || codec == "mov_text" {
				info.SubtitleTracks = append(info.SubtitleTracks, SubtitleTrack{
					Index:    s.Index,
					Codec:    codec,
					Language: s.Tags.Language,
					Title:    s.Tags.Title,
					External: false,
				})
			}
		}
	}

	info.SubtitleTracks = append(info.SubtitleTracks, findSidecarSubtitles(filePath, 1000)...)
	return info, nil
}

func findSidecarSubtitles(videoPath string, startIdx int) []SubtitleTrack {
	dir := filepath.Dir(videoPath)
	base := strings.TrimSuffix(filepath.Base(videoPath), filepath.Ext(videoPath))
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil
	}
	var tracks []SubtitleTrack
	idx := startIdx
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		ext := strings.ToLower(filepath.Ext(name))
		if ext != ".srt" && ext != ".vtt" && ext != ".ass" {
			continue
		}
		if !strings.HasPrefix(name, base) {
			continue
		}
		lang := strings.TrimPrefix(strings.TrimSuffix(name, ext), base)
		lang = strings.TrimLeft(lang, "._- ")
		if lang == "" {
			lang = "und"
		}
		tracks = append(tracks, SubtitleTrack{
			Index:    idx,
			Codec:    strings.TrimPrefix(ext, "."),
			Language: lang,
			Title:    name,
			External: true,
			Path:     filepath.Join(dir, name),
		})
		idx++
	}
	return tracks
}

// PartialFileHash computes a fast SHA-256 fingerprint from file size + first 1MB + last 1MB.
func PartialFileHash(filePath string) (string, int64, error) {
	f, err := os.Open(filePath)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()

	st, err := f.Stat()
	if err != nil {
		return "", 0, err
	}
	size := st.Size()

	h := sha256.New()
	_, _ = fmt.Fprintf(h, "size:%d;", size)

	const chunk = 1024 * 1024
	if _, err := io.CopyN(h, f, chunk); err != nil && err != io.EOF {
		return "", size, err
	}
	if size > chunk {
		offset := size - chunk
		if _, err := f.Seek(offset, io.SeekStart); err == nil {
			_, _ = io.CopyN(h, f, chunk)
		}
	}
	return "sha256:" + hex.EncodeToString(h.Sum(nil)), size, nil
}
