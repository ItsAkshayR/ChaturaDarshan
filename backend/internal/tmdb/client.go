package tmdb

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"time"
)

// Result contains normalized TMDB metadata returned for a movie or TV series.
type Result struct {
	TMDBID       int      `json:"tmdb_id"`
	Title        string   `json:"title"`
	Overview     string   `json:"overview"`
	ReleaseDate  string   `json:"release_date"`
	Rating       float64  `json:"rating"`
	Genres       []string `json:"genres"`
	PosterFile   string   `json:"poster_file"`
	BackdropFile string   `json:"backdrop_file"`
}

// Client talks to TMDB v3 API and caches poster/backdrop images locally.
type Client struct {
	imagesDir  string
	httpClient *http.Client
}

// NewClient constructs a TMDB client storing cached artwork inside imagesDir.
func NewClient(imagesDir string) *Client {
	_ = os.MkdirAll(imagesDir, 0o755)
	return &Client{
		imagesDir:  imagesDir,
		httpClient: &http.Client{Timeout: 15 * time.Second},
	}
}

// SearchAndCache queries TMDB by title/year and caches poster/backdrop images locally.
func (c *Client) SearchAndCache(ctx context.Context, apiKey, title string, year int, mediaType string) (*Result, error) {
	if apiKey == "" {
		return nil, fmt.Errorf("tmdb_api_key is not configured")
	}
	endpoint := "movie"
	if mediaType == "tv" || mediaType == "series" || mediaType == "episode" {
		endpoint = "tv"
	}

	q := url.Values{}
	q.Set("api_key", apiKey)
	q.Set("query", title)
	if year > 0 {
		if endpoint == "movie" {
			q.Set("year", strconv.Itoa(year))
		} else {
			q.Set("first_air_date_year", strconv.Itoa(year))
		}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://api.themoviedb.org/3/search/"+endpoint+"?"+q.Encode(), nil)
	if err != nil {
		return nil, err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("tmdb search returned HTTP %d", resp.StatusCode)
	}

	var searchResp struct {
		Results []struct {
			ID           int     `json:"id"`
			Title        string  `json:"title"`
			Name         string  `json:"name"`
			Overview     string  `json:"overview"`
			ReleaseDate  string  `json:"release_date"`
			FirstAirDate string  `json:"first_air_date"`
			VoteAverage  float64 `json:"vote_average"`
			PosterPath   string  `json:"poster_path"`
			BackdropPath string  `json:"backdrop_path"`
		} `json:"results"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&searchResp); err != nil {
		return nil, err
	}
	if len(searchResp.Results) == 0 {
		return nil, fmt.Errorf("no TMDB match found for %q", title)
	}

	top := searchResp.Results[0]
	res := &Result{
		TMDBID:      top.ID,
		Title:       top.Title,
		Overview:    top.Overview,
		ReleaseDate: top.ReleaseDate,
		Rating:      top.VoteAverage,
		Genres:      []string{},
	}
	if res.Title == "" {
		res.Title = top.Name
	}
	if res.ReleaseDate == "" {
		res.ReleaseDate = top.FirstAirDate
	}

	if top.PosterPath != "" {
		if fn, err := c.downloadImage(ctx, "https://image.tmdb.org/t/p/w500"+top.PosterPath, fmt.Sprintf("poster_%d%s", top.ID, filepath.Ext(top.PosterPath))); err == nil {
			res.PosterFile = fn
		}
	}
	if top.BackdropPath != "" {
		if fn, err := c.downloadImage(ctx, "https://image.tmdb.org/t/p/w1280"+top.BackdropPath, fmt.Sprintf("backdrop_%d%s", top.ID, filepath.Ext(top.BackdropPath))); err == nil {
			res.BackdropFile = fn
		}
	}
	return res, nil
}

func (c *Client) downloadImage(ctx context.Context, imgURL, filename string) (string, error) {
	dst := filepath.Join(c.imagesDir, filepath.Base(filename))
	if _, err := os.Stat(dst); err == nil {
		return filepath.Base(filename), nil
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, imgURL, nil)
	if err != nil {
		return "", err
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("image download HTTP %d", resp.StatusCode)
	}
	f, err := os.Create(dst)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if _, err := io.Copy(f, resp.Body); err != nil {
		return "", err
	}
	return filepath.Base(filename), nil
}
