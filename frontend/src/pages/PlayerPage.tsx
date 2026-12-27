import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import Hls from 'hls.js';
import { ArrowLeft, AlertTriangle, CheckCircle2, Subtitles } from 'lucide-react';
import { api, MediaItem, StreamStartResponse } from '../lib/api';

export function PlayerPage() {
  const { id } = useParams<{ id: string }>();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const sessionIdRef = useRef<string | null>(null);

  const [item, setItem] = useState<MediaItem | null>(null);
  const [streamInfo, setStreamInfo] = useState<StreamStartResponse | null>(null);
  const [selectedSub, setSelectedSub] = useState<string>('off');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [dismissMissingWarn, setDismissMissingWarn] = useState(false);

  useEffect(() => {
    if (!id) return;
    let active = true;

    const init = async () => {
      setLoading(true);
      setError('');
      try {
        const { item: mediaItem } = await api.getMedia(id);
        if (!active) return;
        setItem(mediaItem);

        const startSec = mediaItem.position_ms > 5000 && !mediaItem.completed ? mediaItem.position_ms / 1000 : 0;
        const stream = await api.startStream(mediaItem.file_id, startSec);
        if (!active) {
          if (stream.session_id) void api.stopHLS(stream.session_id);
          return;
        }
        setStreamInfo(stream);
        sessionIdRef.current = stream.session_id || null;
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'Unable to start playback');
      } finally {
        if (active) setLoading(false);
      }
    };

    void init();

    return () => {
      active = false;
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (sessionIdRef.current) {
        void api.stopHLS(sessionIdRef.current);
        sessionIdRef.current = null;
      }
    };
  }, [id]);

  // Attach video source (Direct Play or HLS)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamInfo) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    if (streamInfo.mode === 'direct_play') {
      video.src = streamInfo.url;
      if (item && item.position_ms > 5000 && !item.completed) {
        video.addEventListener(
          'loadedmetadata',
          () => {
            video.currentTime = item.position_ms / 1000;
          },
          { once: true },
        );
      }
      return;
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hls.loadSource(streamInfo.url);
      hls.attachMedia(video);
      hlsRef.current = hls;
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamInfo.url;
    } else {
      setError('This browser does not support HLS playback.');
    }
  }, [streamInfo, item]);

  // Save watch progress periodically
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !id) return;
    const offset = streamInfo?.start_sec || 0;
    const timer = setInterval(() => {
      if (video.paused || video.currentTime <= 0) return;
      const posMs = Math.floor((video.currentTime + offset) * 1000);
      const durMs = item?.runtime_ms || (Number.isFinite(video.duration) ? video.duration * 1000 : 0);
      const completed = durMs > 0 && posMs / durMs > 0.92;
      void api.saveProgress(id, posMs, completed);
    }, 10000);
    return () => clearInterval(timer);
  }, [id, item, streamInfo]);

  const missingManifest = streamInfo?.filter_status === 'missing' || item?.filter_status === 'missing';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-300 hover:bg-zinc-800 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Library
          </Link>
          <div>
            <h1 className="text-lg font-semibold text-white">{item?.title || 'Player'}</h1>
            {streamInfo && (
              <p className="text-xs text-zinc-400">
                Mode:{' '}
                <span className="font-medium uppercase text-indigo-300">
                  {streamInfo.mode.replace('_', ' ')}
                </span>{' '}
                — {streamInfo.reason}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {missingManifest ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-300">
              <AlertTriangle className="h-3.5 w-3.5" />
              .filter.json Missing
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              .filter.json Ready
            </span>
          )}
        </div>
      </div>

      {/* Missing .filter.json notification banner */}
      {missingManifest && !dismissMissingWarn && !loading && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <h2 className="text-sm font-semibold text-amber-200">
                Filter manifest (.filter.json) not found in this media folder
              </h2>
              <p className="mt-0.5 text-xs text-amber-100/80">
                Expected at <code className="rounded bg-black/30 px-1 py-0.5">{item?.filter_json_path}</code>. Scenes will
                play unfiltered until generated (Local AI analyzer arrives in Phase 3).
              </p>
            </div>
          </div>
          <button
            onClick={() => setDismissMissingWarn(true)}
            className="shrink-0 rounded-lg border border-amber-400/40 bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-100 hover:bg-amber-500/30"
          >
            Play Unfiltered
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-300">{error}</div>
      )}

      <div className="overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl">
        {loading ? (
          <div className="flex aspect-video items-center justify-center text-sm text-zinc-400">
            Preparing stream…
          </div>
        ) : (
          <video
            ref={videoRef}
            controls
            playsInline
            crossOrigin="use-credentials"
            className="aspect-video w-full bg-black"
          >
            {item?.subtitle_tracks
              ?.filter((t) => selectedSub === String(t.index))
              .map((t) => (
                <track
                  key={t.index}
                  kind="subtitles"
                  label={t.title || t.language || `Track ${t.index}`}
                  srcLang={t.language || 'en'}
                  src={`/api/stream/${item.file_id}/subtitles/${t.index}.vtt`}
                  default
                />
              ))}
          </video>
        )}
      </div>

      {item?.subtitle_tracks && item.subtitle_tracks.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 px-4 py-3 text-xs">
          <Subtitles className="h-4 w-4 text-zinc-400" />
          <span className="text-zinc-400">Subtitles:</span>
          <button
            onClick={() => setSelectedSub('off')}
            className={`rounded-md px-2.5 py-1 transition ${
              selectedSub === 'off' ? 'bg-indigo-600 text-white' : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            Off
          </button>
          {item.subtitle_tracks.map((t) => (
            <button
              key={t.index}
              onClick={() => setSelectedSub(String(t.index))}
              className={`rounded-md px-2.5 py-1 transition ${
                selectedSub === String(t.index)
                  ? 'bg-indigo-600 text-white'
                  : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
              }`}
            >
              {t.title || t.language || `Track ${t.index}`} ({t.codec})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
