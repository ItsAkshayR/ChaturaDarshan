import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import Hls from 'hls.js';
import {
  ArrowLeft,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Subtitles,
  Scissors,
  Download,
  Plus,
  Trash2,
  Save,
  Sparkles,
  ListFilter,
  Play,
  Pause,
  Volume2,
  VolumeX,
  Maximize,
  Minimize,
  RotateCcw,
  RotateCw,
  Clock,
  SkipForward,
  Flag,
  X,
} from 'lucide-react';
import {
  ACTION_LABELS,
  api,
  FilterAction,
  FilterManifest,
  FilterSegment,
  formatEndsAt,
  formatTimestamp,
  getCategoryLabel,
  getSubcategoryLabel,
  MediaItem,
  StreamStartResponse,
  TAXONOMY_CATEGORIES,
} from '../lib/api';
import { useAuthStore } from '../store/auth';
import { useToastStore } from '../store/toast';

const ACTION_PRIORITY: Record<FilterAction, number> = {
  allow: 0,
  mute: 1,
  blur: 2,
  blur_mute: 3,
  blackout: 4,
  blackout_mute: 5,
  skip: 6,
};

interface ActiveRule {
  id: string;
  start_ms: number;
  end_ms: number;
  category: string;
  subcategory?: string;
  action: FilterAction;
}

function resolveSegmentAction(rules: Record<string, FilterAction>, category: string, subcategory?: string): FilterAction {
  if (subcategory) {
    const dotted = `${category}.${subcategory}`;
    if (rules[dotted] !== undefined) return rules[dotted];
  }
  return rules[category] || 'allow';
}

interface SubtitleCue {
  start: number;
  end: number;
  text: string;
}

function parseVttTime(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':');
  if (parts.length === 3) {
    return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]);
  }
  if (parts.length === 2) {
    return Number(parts[0]) * 60 + Number(parts[1]);
  }
  return NaN;
}

function parseWebVTT(vttText: string): SubtitleCue[] {
  const normalized = vttText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const cues: SubtitleCue[] = [];
  for (const blk of blocks) {
    const lines = blk.split('\n').map((l) => l.trimEnd());
    const timingIdx = lines.findIndex((l) => l.includes('-->'));
    if (timingIdx < 0) continue;
    const timingLine = lines[timingIdx];
    const [startRaw, endRest] = timingLine.split('-->');
    if (!startRaw || !endRest) continue;
    const endRaw = endRest.trim().split(/\s+/)[0];
    const start = parseVttTime(startRaw);
    const end = parseVttTime(endRaw);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    const rawText = lines
      .slice(timingIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .replace(/\{\\[^}]*\}/g, '')
      .trim();
    if (rawText) {
      cues.push({ start, end, text: rawText });
    }
  }
  return cues;
}

export function PlayerPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const addToast = useToastStore((s) => s.show);
  const tParam = searchParams.get('t');
  const previewParam = user?.role === 'admin' ? searchParams.get('preview') : null;
  const reviewParam = user?.role === 'admin' && searchParams.get('review') === '1';
  const reviewCatParam = user?.role === 'admin' ? searchParams.get('cat') : null;
  const parsedTSec = tParam !== null ? Number(tParam) : NaN;
  const hasExplicitTSec = Number.isFinite(parsedTSec) && parsedTSec >= 0;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const userMutedRef = useRef<boolean>(false);
  const filterMutedRef = useRef<boolean>(false);
  const bypassedSegIdRef = useRef<string | null>(previewParam);
  const reviewJumpingRef = useRef<boolean>(false);
  const reviewReadySegIdRef = useRef<string | null>(null);
  const initialSeekSecRef = useRef<number | null>(null);

  const [previewSeg, setPreviewSeg] = useState<FilterSegment | null>(null);
  const [dismissedSkipBtn, setDismissedSkipBtn] = useState(false);
  const [recheckingPreview, setRecheckingPreview] = useState(false);
  const [reviewActive, setReviewActive] = useState(false);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [reviewDone, setReviewDone] = useState(false);

  const [item, setItem] = useState<MediaItem | null>(null);
  const [streamInfo, setStreamInfo] = useState<StreamStartResponse | null>(null);
  const [manifest, setManifest] = useState<FilterManifest | null>(null);
  const [manifestStatus, setManifestStatus] = useState<'loading' | 'present' | 'missing'>('loading');
  const [rules, setRules] = useState<Record<string, FilterAction>>({});

  const [selectedSub, setSelectedSub] = useState<string>('off');
  const [showSubMenu, setShowSubMenu] = useState(false);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [subLoading, setSubLoading] = useState(false);
  const subtitleCacheRef = useRef<Record<string, SubtitleCue[]>>({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [dismissMissingWarn, setDismissMissingWarn] = useState(false);

  useEffect(() => {
    if (!item || selectedSub === 'off') {
      setSubtitleCues([]);
      setSubLoading(false);
      return;
    }
    const cacheKey = `${item.file_id}:${selectedSub}`;
    const cached = subtitleCacheRef.current[cacheKey];
    if (cached) {
      setSubtitleCues(cached);
      setSubLoading(false);
      return;
    }
    let cancelled = false;
    setSubLoading(true);
    fetch(`/api/stream/${item.file_id}/subtitles/${selectedSub}.vtt`, {
      credentials: 'include',
    })
      .then(async (res) => {
        if (!res.ok) {
          const msg = await res.text().catch(() => '');
          throw new Error(msg || `HTTP ${res.status}`);
        }
        return res.text();
      })
      .then((text) => {
        if (cancelled) return;
        const parsed = parseWebVTT(text);
        subtitleCacheRef.current[cacheKey] = parsed;
        setSubtitleCues(parsed);
        if (parsed.length === 0) {
          addToast('Selected subtitle track is empty or unsupported.', 'info');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setSubtitleCues([]);
        addToast(
          `Failed to load subtitles: ${err instanceof Error ? err.message : 'unknown error'}`,
          'error',
        );
      })
      .finally(() => {
        if (!cancelled) setSubLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [item?.file_id, selectedSub, addToast]);

  // Custom Player UI state
  const [playing, setPlaying] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [mediaDurationSec, setMediaDurationSec] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [hoverPct, setHoverPct] = useState(0);
  const [nowTick, setNowTick] = useState(Date.now());

  // Real-time filter overlay state
  const [blackoutActive, setBlackoutActive] = useState(false);
  const [blurActive, setBlurActive] = useState(false);
  const [activeLabel, setActiveLabel] = useState('');
  const [skipToast, setSkipToast] = useState('');

  // Per-video Scene Breakdown Dashboard filter
  const [breakdownCat, setBreakdownCat] = useState<string>('all');

  // Timestamp Editor state
  const [editorOpen, setEditorOpen] = useState(false);
  const [markStart, setMarkStart] = useState<number | null>(null);
  const [markEnd, setMarkEnd] = useState<number | null>(null);
  const [editCategory, setEditCategory] = useState(TAXONOMY_CATEGORIES[0].id);
  const [editSubcategory, setEditSubcategory] = useState(TAXONOMY_CATEGORIES[0].subcategories[0]?.id || '');
  const [editNote, setEditNote] = useState('');
  const [editorMsg, setEditorMsg] = useState('');
  const [generating, setGenerating] = useState(false);

  const revealControls = () => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (videoRef.current && !videoRef.current.paused) {
        setControlsVisible(false);
        setShowSubMenu(false);
      }
    }, 3000);
  };

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    if (!id) return;
    let active = true;

    const init = async () => {
      setLoading(true);
      setError('');
      try {
        const [{ item: mediaItem }, prefs] = await Promise.all([api.getMedia(id), api.getFilterPrefs()]);
        if (!active) return;
        setItem(mediaItem);
        setRules(prefs.rules || {});

        const mf = await api.getManifest(mediaItem.file_id);
        if (!active) return;
        setManifest(mf.manifest);
        setManifestStatus(mf.status);

        let reviewStartSec: number | null = null;
        if (reviewParam && mf.manifest?.segments?.length) {
          const queue = mf.manifest.segments
            .filter((s) => !reviewCatParam || s.category === reviewCatParam)
            .slice()
            .sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
          if (queue.length > 0) {
            setReviewActive(true);
            setReviewIndex(0);
            setReviewDone(false);
            reviewReadySegIdRef.current = queue[0].id;
            reviewStartSec = Math.max(0, Math.floor(queue[0].start_ms / 1000) - 2);
          } else {
            setReviewActive(false);
            reviewReadySegIdRef.current = null;
          }
          bypassedSegIdRef.current = null;
          setPreviewSeg(null);
        } else if (previewParam && mf.manifest?.segments) {
          setReviewActive(false);
          reviewReadySegIdRef.current = null;
          const targetSeg = mf.manifest.segments.find((s) => s.id === previewParam) || null;
          bypassedSegIdRef.current = targetSeg ? targetSeg.id : null;
          setPreviewSeg(targetSeg);
          setDismissedSkipBtn(false);
        } else {
          setReviewActive(false);
          reviewReadySegIdRef.current = null;
          bypassedSegIdRef.current = null;
          setPreviewSeg(null);
        }

        const startSec = hasExplicitTSec
          ? parsedTSec
          : reviewStartSec !== null
            ? reviewStartSec
            : mediaItem.position_ms > 5000 && !mediaItem.completed
              ? mediaItem.position_ms / 1000
              : 0;
        initialSeekSecRef.current = startSec;
        const stream = await api.startStream(mediaItem.file_id, startSec);
        if (!active) {
          if (stream.session_id) void api.stopHLS(stream.session_id);
          return;
        }
        setStreamInfo(stream);
        setCurrentTimeSec(startSec);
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

  // Compile active sorted filter timeline using parent->child inheritance
  const activeTimeline = useMemo<ActiveRule[]>(() => {
    if (!manifest?.segments?.length) return [];
    const list: ActiveRule[] = [];
    for (const seg of manifest.segments) {
      const action = resolveSegmentAction(rules, seg.category, seg.subcategory);
      if (action === 'allow' || seg.end_ms <= seg.start_ms) continue;
      list.push({
        id: seg.id,
        start_ms: seg.start_ms,
        end_ms: seg.end_ms,
        category: seg.category,
        subcategory: seg.subcategory,
        action,
      });
    }
    list.sort((a, b) => a.start_ms - b.start_ms || ACTION_PRIORITY[b.action] - ACTION_PRIORITY[a.action]);
    return list;
  }, [manifest, rules]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const seg of manifest?.segments || []) {
      counts[seg.category] = (counts[seg.category] || 0) + 1;
    }
    return counts;
  }, [manifest]);

  const breakdownSegments = useMemo(() => {
    const segs = manifest?.segments || [];
    if (breakdownCat === 'all') return segs;
    return segs.filter((s) => s.category === breakdownCat);
  }, [manifest, breakdownCat]);

  const reviewQueue = useMemo(() => {
    if (!reviewParam || !manifest?.segments?.length) return [];
    return manifest.segments
      .filter((s) => !reviewCatParam || s.category === reviewCatParam)
      .slice()
      .sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms);
  }, [reviewParam, reviewCatParam, manifest]);

  const safeReviewIdx = reviewQueue.length > 0 ? Math.min(reviewIndex, reviewQueue.length - 1) : 0;
  const currentReviewSeg = reviewActive && reviewQueue.length > 0 ? reviewQueue[safeReviewIdx] : null;

  // Attach Direct Play or HLS stream
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !streamInfo) return;
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (streamInfo.mode === 'direct_play') {
      video.src = streamInfo.url;
      const resumeSec =
        initialSeekSecRef.current !== null
          ? initialSeekSecRef.current
          : hasExplicitTSec
            ? parsedTSec
            : item && item.position_ms > 5000 && !item.completed && !streamInfo.start_sec
              ? item.position_ms / 1000
              : 0;
      initialSeekSecRef.current = null;
      if (resumeSec > 0 && !streamInfo.start_sec) {
        video.addEventListener('loadedmetadata', () => {
          video.currentTime = resumeSec;
        }, { once: true });
      }
      void video.play().catch(() => {});
      return;
    }
    initialSeekSecRef.current = null;
    if (Hls.isSupported()) {
      const hls = new Hls({ enableWorker: true, lowLatencyMode: false });
      hls.loadSource(streamInfo.url);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        void video.play().catch(() => {});
      });
      hlsRef.current = hls;
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = streamInfo.url;
      void video.play().catch(() => {});
    } else {
      setError('This browser does not support HLS playback.');
    }
  }, [streamInfo, item]);

  // Millisecond-accurate Scene Filtering Engine + custom player clock sync
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const offsetMs = (streamInfo?.start_sec || 0) * 1000;
    let rafId = 0;

    const tick = () => {
      const absSec = (video.currentTime * 1000 + offsetMs) / 1000;
      setCurrentTimeSec(absSec);
      if (Number.isFinite(video.duration) && video.duration > 0) {
        setMediaDurationSec((streamInfo?.start_sec || 0) + video.duration);
      }
      setPlaying(!video.paused && !video.ended);

      if (reviewActive) {
        setBlackoutActive(false);
        setBlurActive(false);
        setActiveLabel('');
        if (filterMutedRef.current) {
          video.muted = userMutedRef.current;
          filterMutedRef.current = false;
        }
        const nowMs = absSec * 1000;
        if (
          !reviewDone &&
          currentReviewSeg &&
          !video.paused &&
          !video.seeking &&
          video.readyState >= 2 &&
          !reviewJumpingRef.current &&
          reviewReadySegIdRef.current === currentReviewSeg.id &&
          nowMs >= currentReviewSeg.end_ms + 1500
        ) {
          if (safeReviewIdx + 1 < reviewQueue.length) {
            void jumpToReviewScene(safeReviewIdx + 1);
          } else {
            reviewReadySegIdRef.current = null;
            video.pause();
            setReviewDone(true);
            addToast(`Finished reviewing all ${reviewQueue.length} filtered scene(s).`, 'success');
          }
        }
      } else if (!editorOpen && activeTimeline.length > 0 && !video.seeking) {
        const nowMs = absSec * 1000;
        if (previewSeg && (nowMs >= previewSeg.end_ms || nowMs < Math.max(0, previewSeg.start_ms - 15000))) {
          bypassedSegIdRef.current = null;
          setPreviewSeg(null);
        }

        let winning: ActiveRule | null = null;

        for (const r of activeTimeline) {
          if (bypassedSegIdRef.current && r.id === bypassedSegIdRef.current) continue;
          if (nowMs >= r.start_ms && nowMs < r.end_ms) {
            if (!winning || ACTION_PRIORITY[r.action] > ACTION_PRIORITY[winning.action]) {
              winning = r;
            }
          }
        }

        if (winning) {
          const friendlyName =
            getSubcategoryLabel(winning.category, winning.subcategory) || getCategoryLabel(winning.category);
          if (winning.action === 'skip') {
            let targetMs = winning.end_ms;
            for (const r of activeTimeline) {
              if (r.action === 'skip' && r.start_ms <= targetMs + 250 && r.end_ms > targetMs) {
                targetMs = r.end_ms;
              }
            }
            video.currentTime = Math.max(0, (targetMs - offsetMs) / 1000 + 0.05);
            setSkipToast(`Skipped: ${friendlyName}`);
            setTimeout(() => setSkipToast(''), 2200);
          } else {
            const shouldBlackout = winning.action === 'blackout' || winning.action === 'blackout_mute';
            const shouldBlur = winning.action === 'blur' || winning.action === 'blur_mute';
            const shouldMute =
              winning.action === 'mute' || winning.action === 'blackout_mute' || winning.action === 'blur_mute';
            setBlackoutActive(shouldBlackout);
            setBlurActive(shouldBlur);
            setActiveLabel(friendlyName);
            if (shouldMute && !filterMutedRef.current) {
              userMutedRef.current = video.muted;
              video.muted = true;
              filterMutedRef.current = true;
            }
          }
        } else {
          setBlackoutActive(false);
          setBlurActive(false);
          setActiveLabel('');
          if (filterMutedRef.current) {
            video.muted = userMutedRef.current;
            filterMutedRef.current = false;
          }
        }
      } else {
        setBlackoutActive(false);
        setBlurActive(false);
        setActiveLabel('');
        if (filterMutedRef.current) {
          video.muted = userMutedRef.current;
          filterMutedRef.current = false;
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [activeTimeline, editorOpen, streamInfo, previewSeg, reviewActive, reviewDone, currentReviewSeg, safeReviewIdx, reviewQueue]);

  // True full movie duration (fixes HLS live/event buffered duration showing 10-15m instead of 2h+)
  const trueDurationSec = useMemo(() => {
    const runtimeSec = item?.runtime_ms ? item.runtime_ms / 1000 : 0;
    return Math.max(runtimeSec, mediaDurationSec, 1);
  }, [item?.runtime_ms, mediaDurationSec]);

  const remainingMs = Math.max(0, (trueDurationSec - currentTimeSec) * 1000);
  const endsAtClock = remainingMs > 1000 ? formatEndsAt(remainingMs + (nowTick - nowTick)) : '';

  const seekToAbsSec = async (targetSec: number) => {
    const video = videoRef.current;
    if (!video || !item) return;
    const clamped = Math.max(0, Math.min(trueDurationSec - 0.5, targetSec));
    const offsetSec = streamInfo?.start_sec || 0;

    if (streamInfo?.mode === 'direct_play') {
      video.currentTime = clamped;
      return;
    }

    // For HLS: if target falls inside already-generated segments, seek natively; otherwise restart FFmpeg at -ss
    const relTarget = clamped - offsetSec;
    const bufferedMax = Number.isFinite(video.duration) ? video.duration : 0;
    if (relTarget >= 0 && relTarget <= bufferedMax - 1) {
      video.currentTime = relTarget;
      return;
    }

    if (sessionIdRef.current) {
      void api.stopHLS(sessionIdRef.current);
      sessionIdRef.current = null;
    }
    const nextStream = await api.startStream(item.file_id, clamped);
    sessionIdRef.current = nextStream.session_id || null;
    setStreamInfo(nextStream);
    setCurrentTimeSec(clamped);
  };

  const jumpToReviewScene = async (nextIdx: number) => {
    if (nextIdx >= reviewQueue.length) {
      reviewReadySegIdRef.current = null;
      videoRef.current?.pause();
      setReviewDone(true);
      addToast(`Finished reviewing all ${reviewQueue.length} filtered scene(s).`, 'success');
      return;
    }
    const clampedIdx = Math.max(0, nextIdx);
    const nextSeg = reviewQueue[clampedIdx];
    reviewJumpingRef.current = true;
    reviewReadySegIdRef.current = nextSeg.id;
    setReviewIndex(clampedIdx);
    setReviewDone(false);
    const targetSec = Math.max(0, (nextSeg.start_ms - 2000) / 1000);
    try {
      await seekToAbsSec(targetSec);
      void videoRef.current?.play().catch(() => {});
    } finally {
      window.setTimeout(() => {
        reviewJumpingRef.current = false;
      }, 600);
    }
  };

  const skipCurrentReviewScene = () => {
    if (!currentReviewSeg) return;
    const targetSec = (currentReviewSeg.end_ms + 50) / 1000;
    reviewReadySegIdRef.current = null;
    setReviewActive(false);
    setReviewDone(false);
    addToast('Skipped scene — resumed filtered playback.', 'info');
    void seekToAbsSec(targetSec);
  };

  const closeReviewMode = () => {
    reviewReadySegIdRef.current = null;
    setReviewActive(false);
    setReviewDone(false);
    if (item) {
      navigate(`/media/${item.id}`);
    }
  };

  const trimCurrentReviewScene = (field: 'start_ms' | 'end_ms', deltaMs: number) => {
    if (!currentReviewSeg || !manifest) return;
    const maxMs = Math.max(0, Math.round(trueDurationSec * 1000));
    setManifest({
      ...manifest,
      segments: manifest.segments.map((s) => {
        if (s.id !== currentReviewSeg.id) return s;
        if (field === 'start_ms') {
          const nextStart = Math.max(0, Math.min(s.end_ms - 250, s.start_ms + deltaMs));
          return { ...s, start_ms: nextStart };
        }
        const upper = maxMs > 0 ? maxMs : s.end_ms + Math.max(0, deltaMs);
        const nextEnd = Math.min(upper, Math.max(s.start_ms + 250, s.end_ms + deltaMs));
        return { ...s, end_ms: nextEnd };
      }),
    });
  };

  const saveReviewManifest = async () => {
    if (!item || !manifest) return;
    try {
      await api.saveManifest(item.file_id, manifest);
      addToast('Saved trimmed timestamps to .filter.json.', 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to save .filter.json', 'error');
    }
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
    revealControls();
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    userMutedRef.current = v.muted;
    setMuted(v.muted);
  };

  const toggleFullscreen = () => {
    const el = containerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen();
    }
  };

  // Keyboard shortcuts (Player + Timestamp Editor)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const video = videoRef.current;
      if (!video) return;
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'SELECT') return;
      if (editorOpen) {
        const offsetMs = (streamInfo?.start_sec || 0) * 1000;
        const nowMs = Math.floor(video.currentTime * 1000 + offsetMs);
        if (e.key === '[') { setMarkStart(nowMs); return; }
        if (e.key === ']') { setMarkEnd(nowMs); return; }
      }
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        void seekToAbsSec(currentTimeSec + 10);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        void seekToAbsSec(currentTimeSec - 10);
      } else if (e.key.toLowerCase() === 'm') {
        toggleMute();
      } else if (e.key.toLowerCase() === 'f') {
        toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editorOpen, streamInfo, currentTimeSec, trueDurationSec]);

  // Save watch progress periodically
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !id) return;
    const offset = streamInfo?.start_sec || 0;
    const timer = setInterval(() => {
      if (video.paused || video.currentTime <= 0) return;
      const posMs = Math.floor((video.currentTime + offset) * 1000);
      const durMs = trueDurationSec * 1000;
      const completed = durMs > 0 && posMs / durMs > 0.92;
      void api.saveProgress(id, posMs, completed);
    }, 10000);
    return () => clearInterval(timer);
  }, [id, trueDurationSec, streamInfo]);

  const onGenerateNow = async () => {
    if (!item) return;
    setGenerating(true);
    setEditorMsg('Generating .filter.json…');
    try {
      await api.generateManifest(item.file_id);
      useToastStore.getState().show('Filter analysis job queued.', 'info');
      setTimeout(async () => {
        const mf = await api.getManifest(item.file_id);
        setManifest(mf.manifest);
        setManifestStatus(mf.status);
        setGenerating(false);
        setEditorMsg(mf.status === 'present' ? 'Filter manifest generated!' : 'Job queued — check Downloads dashboard.');
      }, 1800);
    } catch (err) {
      setGenerating(false);
      const msg = err instanceof Error ? err.message : 'Generation failed';
      setEditorMsg(msg);
      useToastStore.getState().show(msg, 'error');
    }
  };

  const addSegment = () => {
    if (markStart === null || markEnd === null || markEnd <= markStart) {
      setEditorMsg('Mark a valid Start ([) and End (]) timestamp first.');
      return;
    }
    const newSeg: FilterSegment = {
      id: `manual_${Date.now()}`,
      start_ms: markStart,
      end_ms: markEnd,
      category: editCategory,
      subcategory: editSubcategory || undefined,
      severity: 'medium',
      confidence: 1,
      source: 'manual',
      note: editNote.trim(),
    };
    const base: FilterManifest = manifest || {
      schema_version: '2.0',
      media: { title: item?.title || '', runtime_ms: item?.runtime_ms || 0, file_hash: '', release_label: '' },
      status: 'edited',
      generated_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      segments: [],
    };
    setManifest({ ...base, segments: [...base.segments, newSeg].sort((a, b) => a.start_ms - b.start_ms) });
    setMarkStart(null);
    setMarkEnd(null);
    setEditNote('');
    setEditorMsg('Segment added (remember to click Save to .filter.json).');
  };

  const removeSegment = (segId: string) => {
    if (!manifest) return;
    setManifest({ ...manifest, segments: manifest.segments.filter((s) => s.id !== segId) });
  };

  const saveManifestToDisk = async () => {
    if (!item || !manifest) return;
    try {
      const res = await api.saveManifest(item.file_id, manifest);
      setManifest(res.manifest);
      setManifestStatus('present');
      setEditorMsg('Saved directly to .filter.json in media folder.');
      useToastStore.getState().show('Saved timestamps to .filter.json!', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to save manifest';
      setEditorMsg(msg);
      useToastStore.getState().show(msg, 'error');
    }
  };

  const missingManifest = manifestStatus === 'missing';
  const durationMs = trueDurationSec * 1000;
  const progressPct = Math.min(100, Math.max(0, (currentTimeSec / trueDurationSec) * 100));
  const currentEditorCat = TAXONOMY_CATEGORIES.find((c) => c.id === editCategory) || TAXONOMY_CATEGORIES[0];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            to={item ? `/media/${item.id}` : '/'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 bg-zinc-100 px-3 py-1.5 text-xs font-medium hover:bg-zinc-200 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Details
          </Link>
          <div>
            <h1 className="text-lg font-semibold">{item?.title || 'Player'}</h1>
            {streamInfo && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Mode: <span className="font-medium uppercase text-indigo-400">{streamInfo.mode.replace('_', ' ')}</span> — {streamInfo.reason}
              </p>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setEditorOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              editorOpen
                ? 'border-indigo-500 bg-indigo-600 text-white'
                : 'border-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
            }`}
          >
            <Scissors className="h-3.5 w-3.5" />
            {editorOpen ? 'Close Editor' : 'Timestamp Editor'}
          </button>
          {missingManifest ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-3 py-1 text-xs font-medium text-amber-400">
              <AlertTriangle className="h-3.5 w-3.5" />
              .filter.json Missing
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-medium text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {manifest?.segments.length ?? 0} detected scene(s)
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
              <h2 className="text-sm font-semibold text-amber-600 dark:text-amber-200">
                Filter manifest (.filter.json) not found in this media folder
              </h2>
              <p className="mt-0.5 text-xs text-amber-700/80 dark:text-amber-100/80">
                Expected at <code className="rounded bg-black/20 px-1 py-0.5">{item?.filter_json_path}</code>. Scenes will play unfiltered until generated.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <button
              onClick={() => void onGenerateNow()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {generating ? 'Generating…' : 'Generate Now'}
            </button>
            <button
              onClick={() => { setEditorOpen(true); setDismissMissingWarn(true); }}
              className="rounded-lg border border-amber-500/40 px-3 py-1.5 text-xs font-medium hover:bg-amber-500/20"
            >
              Open Editor
            </button>
            <button
              onClick={() => setDismissMissingWarn(true)}
              className="rounded-lg border border-zinc-400/40 px-3 py-1.5 text-xs font-medium hover:bg-black/10"
            >
              Play Anyway
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 text-sm text-red-400">{error}</div>
      )}

      {/* Custom Modern Video Player */}
      <div
        ref={containerRef}
        onMouseMove={revealControls}
        onMouseLeave={() => playing && setControlsVisible(false)}
        className="group relative overflow-hidden rounded-2xl border border-zinc-800 bg-black shadow-2xl select-none"
      >
        {loading ? (
          <div className="flex aspect-video items-center justify-center text-sm text-zinc-400">Preparing stream…</div>
        ) : (
          <video
            ref={videoRef}
            playsInline
            crossOrigin="use-credentials"
            onClick={togglePlay}
            onDoubleClick={toggleFullscreen}
            style={blurActive ? { filter: 'blur(28px)' } : undefined}
            className="aspect-video w-full bg-black cursor-pointer transition-[filter] duration-150"
          />
        )}

        {/* Custom WebVTT Subtitle Overlay (synced to absolute movie time, works in Direct Play & HLS seek) */}
        {!blackoutActive && !blurActive && selectedSub !== 'off' && (() => {
          const activeLines = subtitleCues
            .filter((c) => currentTimeSec >= c.start && currentTimeSec < c.end)
            .map((c) => c.text);
          if (subLoading) {
            return (
              <div className="pointer-events-none absolute inset-x-0 bottom-20 z-10 flex justify-center px-6">
                <span className="rounded bg-black/70 px-3 py-1 text-xs text-zinc-300">
                  Loading subtitles…
                </span>
              </div>
            );
          }
          if (activeLines.length === 0) return null;
          return (
            <div
              className={`pointer-events-none absolute inset-x-0 z-10 flex justify-center px-6 transition-all duration-150 ${
                controlsVisible || !playing ? 'bottom-24' : 'bottom-8'
              }`}
            >
              <div className="max-w-3xl whitespace-pre-line rounded-md bg-black/70 px-3.5 py-1.5 text-center text-sm sm:text-base font-medium leading-snug text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.95)]">
                {activeLines.join('\n')}
              </div>
            </div>
          );
        })()}

        {/* GPU-accelerated Blackout layer */}
        <div
          className={`pointer-events-none absolute inset-0 flex items-center justify-center bg-black transition-opacity duration-75 ${
            blackoutActive ? 'opacity-100' : 'opacity-0'
          }`}
        >
          {activeLabel && (
            <span className="rounded-full border border-zinc-700 bg-zinc-900/90 px-4 py-1.5 text-xs font-medium text-zinc-200">
              Blacked Out: {activeLabel}
            </span>
          )}
        </div>

        {/* Soft Blur overlay badge */}
        {blurActive && !blackoutActive && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/25 backdrop-blur-2xl">
            {activeLabel && (
              <span className="rounded-full border border-white/20 bg-black/70 px-4 py-1.5 text-xs font-medium text-white shadow">
                Blurred: {activeLabel}
              </span>
            )}
          </div>
        )}

        {/* Non-blocking Skip toast */}
        {skipToast && (
          <div className="pointer-events-none absolute right-4 top-14 rounded-lg bg-zinc-900/90 border border-indigo-500/40 px-3 py-1.5 text-xs font-medium text-indigo-200 shadow-lg">
            {skipToast}
          </div>
        )}

        {/* Admin Preview floating Skip Scene + Close + Report False Positive pill */}
        {previewSeg &&
          !dismissedSkipBtn &&
          currentTimeSec * 1000 >= previewSeg.start_ms - 3500 &&
          currentTimeSec * 1000 < previewSeg.end_ms && (
            <div className="absolute bottom-24 right-4 z-20 flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-zinc-950/90 p-1.5 text-xs text-white shadow-2xl backdrop-blur">
              <button
                type="button"
                onClick={() => {
                  const targetSec = (previewSeg.end_ms + 50) / 1000;
                  bypassedSegIdRef.current = null;
                  setPreviewSeg(null);
                  void seekToAbsSec(targetSec);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-400"
              >
                <SkipForward className="h-3.5 w-3.5" />
                Skip Scene
              </button>
              <button
                type="button"
                disabled={recheckingPreview}
                onClick={async () => {
                  if (!item) return;
                  setRecheckingPreview(true);
                  try {
                    const res = await api.recheckSegment(item.file_id, previewSeg.id);
                    if (res.manifest) setManifest(res.manifest);
                    if (res.removed) {
                      bypassedSegIdRef.current = null;
                      setPreviewSeg(null);
                      addToast(res.explanation || 'AI confirmed false positive and removed segment.', 'success');
                    } else {
                      addToast(res.explanation || 'AI confirmed this scene.', 'info');
                    }
                  } catch (err) {
                    addToast(err instanceof Error ? err.message : 'AI re-check failed', 'error');
                  } finally {
                    setRecheckingPreview(false);
                  }
                }}
                title="Report false positive to AI"
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-medium text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
              >
                <Flag className="h-3.5 w-3.5 text-amber-400" />
                {recheckingPreview ? 'Checking…' : 'False Positive'}
              </button>
              <button
                type="button"
                onClick={() => setDismissedSkipBtn(true)}
                aria-label="Close skip button"
                title="Hide skip button for this scene"
                className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

        {/* Admin Back-to-Back Filtered Scenes Review Bar (Next / Skip / Trim / Save / Close) */}
        {reviewActive && reviewQueue.length > 0 && (
          <div className="absolute bottom-24 right-4 z-30 flex max-w-[calc(100%-2rem)] flex-col gap-2 rounded-xl border border-amber-500/45 bg-zinc-950/90 px-3 py-2 text-xs text-white shadow-2xl backdrop-blur">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0 pr-1">
                {reviewDone || !currentReviewSeg ? (
                  <div className="font-semibold text-emerald-400">
                    All {reviewQueue.length} scene{reviewQueue.length === 1 ? '' : 's'} reviewed
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="rounded bg-amber-500/20 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                      Scene {safeReviewIdx + 1}/{reviewQueue.length}
                    </span>
                    <span className="font-semibold truncate max-w-[160px]">
                      {getSubcategoryLabel(currentReviewSeg.category, currentReviewSeg.subcategory) ||
                        getCategoryLabel(currentReviewSeg.category)}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-400">
                      {formatTimestamp(currentReviewSeg.start_ms)} – {formatTimestamp(currentReviewSeg.end_ms)}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {!reviewDone && currentReviewSeg && (
                  <>
                    <button
                      type="button"
                      onClick={() => void jumpToReviewScene(safeReviewIdx + 1)}
                      title={
                        safeReviewIdx + 1 < reviewQueue.length
                          ? 'Jump to the next filtered scene (2s pre-roll)'
                          : 'Finish reviewing scenes'
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
                    >
                      {safeReviewIdx + 1 < reviewQueue.length ? 'Next' : 'Finish'}
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={skipCurrentReviewScene}
                      title="Skip past this scene and resume normal filtered playback"
                      className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 font-semibold text-zinc-950 hover:bg-amber-400"
                    >
                      <SkipForward className="h-3.5 w-3.5" />
                      Skip
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={closeReviewMode}
                  title="Close review mode and return to media details"
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-medium text-zinc-200 hover:bg-zinc-800 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                  Close
                </button>
              </div>
            </div>

            {!reviewDone && currentReviewSeg && (
              <div className="flex flex-wrap items-center gap-2 border-t border-zinc-800 pt-1.5 text-[11px]">
                <div className="flex items-center gap-1">
                  <span className="text-zinc-400">Start</span>
                  <button
                    type="button"
                    onClick={() => trimCurrentReviewScene('start_ms', -500)}
                    className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono hover:bg-zinc-800"
                  >
                    −0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => trimCurrentReviewScene('start_ms', 500)}
                    className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono hover:bg-zinc-800"
                  >
                    +0.5s
                  </button>
                </div>
                <div className="flex items-center gap-1">
                  <span className="text-zinc-400">End</span>
                  <button
                    type="button"
                    onClick={() => trimCurrentReviewScene('end_ms', -500)}
                    className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono hover:bg-zinc-800"
                  >
                    −0.5s
                  </button>
                  <button
                    type="button"
                    onClick={() => trimCurrentReviewScene('end_ms', 500)}
                    className="rounded border border-zinc-700 bg-zinc-900 px-1.5 py-0.5 font-mono hover:bg-zinc-800"
                  >
                    +0.5s
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void saveReviewManifest()}
                  className="ml-auto inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 font-medium text-emerald-300 hover:bg-emerald-500/25"
                >
                  <Save className="h-3 w-3" />
                  Save
                </button>
              </div>
            )}
          </div>
        )}

        {/* Top Gradient Bar: Title + Ends At Clock */}
        <div
          className={`absolute inset-x-0 top-0 flex items-center justify-between bg-gradient-to-b from-black/85 via-black/40 to-transparent px-5 py-4 text-white transition-opacity duration-200 ${
            controlsVisible || !playing ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{item?.title}</div>
          </div>
          {endsAtClock && (
            <div className="inline-flex items-center gap-1.5 rounded-full bg-white/10 backdrop-blur px-3 py-1 text-xs font-medium text-indigo-200">
              <Clock className="h-3.5 w-3.5 text-indigo-400" />
              Ends at {endsAtClock}
            </div>
          )}
        </div>

        {/* Bottom Custom Controller Bar */}
        <div
          className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-4 pb-4 pt-10 text-white transition-opacity duration-200 ${
            controlsVisible || !playing ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        >
          {/* Interactive Full-Movie Seekbar with Filter Markers */}
          <div
            className="relative mb-3 h-3 cursor-pointer flex items-center group/bar"
            onMouseMove={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              setHoverPct(pct * 100);
              setHoverSec(pct * trueDurationSec);
            }}
            onMouseLeave={() => setHoverSec(null)}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              const pct = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
              void seekToAbsSec(pct * trueDurationSec);
            }}
          >
            {hoverSec !== null && (
              <div
                className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-zinc-900/95 px-2 py-0.5 text-[11px] font-mono text-white shadow"
                style={{ left: `${hoverPct}%` }}
              >
                {formatTimestamp(hoverSec * 1000)}
              </div>
            )}
            <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-white/25 transition-all group-hover/bar:h-2">
              <div className="h-full bg-indigo-500" style={{ width: `${progressPct}%` }} />
              {manifest?.segments.map((seg) => {
                const left = Math.min(100, (seg.start_ms / durationMs) * 100);
                const width = Math.max(0.4, ((seg.end_ms - seg.start_ms) / durationMs) * 100);
                return (
                  <div
                    key={seg.id}
                    className="absolute top-0 h-full bg-amber-400/90"
                    style={{ left: `${left}%`, width: `${width}%` }}
                  />
                );
              })}
            </div>
            <div
              className="pointer-events-none absolute h-3.5 w-3.5 -translate-x-1/2 rounded-full bg-white shadow opacity-0 group-hover/bar:opacity-100 transition-opacity"
              style={{ left: `${progressPct}%` }}
            />
          </div>

          {/* Controls Row */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 sm:gap-3">
              <button
                onClick={togglePlay}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-white text-black transition hover:scale-105"
                title="Play / Pause (Space)"
              >
                {playing ? <Pause className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current ml-0.5" />}
              </button>
              <button
                onClick={() => void seekToAbsSec(currentTimeSec - 10)}
                className="rounded-lg p-1.5 hover:bg-white/15"
                title="Rewind 10s"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
              <button
                onClick={() => void seekToAbsSec(currentTimeSec + 10)}
                className="rounded-lg p-1.5 hover:bg-white/15"
                title="Forward 10s"
              >
                <RotateCw className="h-4 w-4" />
              </button>

              {/* Volume */}
              <div className="hidden sm:flex items-center gap-1.5">
                <button onClick={toggleMute} className="rounded-lg p-1.5 hover:bg-white/15" title="Mute (M)">
                  {muted || volume === 0 ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setVolume(val);
                    if (videoRef.current) {
                      videoRef.current.volume = val;
                      videoRef.current.muted = val === 0;
                      userMutedRef.current = val === 0;
                      setMuted(val === 0);
                    }
                  }}
                  className="w-20 accent-indigo-500 cursor-pointer"
                />
              </div>

              {/* Current / True Movie Duration */}
              <span className="font-mono text-xs text-zinc-200">
                {formatTimestamp(currentTimeSec * 1000)} <span className="text-zinc-400">/</span>{' '}
                {formatTimestamp(trueDurationSec * 1000)}
              </span>
            </div>

            <div className="flex items-center gap-2 relative">
              {endsAtClock && (
                <span className="hidden md:inline-block text-xs text-indigo-300 font-medium">
                  Ends {endsAtClock}
                </span>
              )}
              {item?.subtitle_tracks && item.subtitle_tracks.length > 0 && (
                <div className="relative">
                  <button
                    onClick={() => setShowSubMenu((v) => !v)}
                    className={`rounded-lg p-1.5 hover:bg-white/15 ${selectedSub !== 'off' ? 'text-indigo-400' : ''}`}
                    title="Subtitles"
                  >
                    <Subtitles className="h-4 w-4" />
                  </button>
                  {showSubMenu && (
                    <div className="absolute bottom-10 right-0 z-20 w-48 rounded-xl border border-zinc-700 bg-zinc-900/95 p-1.5 text-xs shadow-xl">
                      <button
                        onClick={() => { setSelectedSub('off'); setShowSubMenu(false); }}
                        className={`block w-full rounded-lg px-2.5 py-1.5 text-left ${
                          selectedSub === 'off' ? 'bg-indigo-600 text-white' : 'hover:bg-zinc-800'
                        }`}
                      >
                        Off
                      </button>
                      {item.subtitle_tracks.map((t) => (
                        <button
                          key={t.index}
                          onClick={() => { setSelectedSub(String(t.index)); setShowSubMenu(false); }}
                          className={`block w-full truncate rounded-lg px-2.5 py-1.5 text-left ${
                            selectedSub === String(t.index) ? 'bg-indigo-600 text-white' : 'hover:bg-zinc-800'
                          }`}
                        >
                          {t.title || t.language || `Track ${t.index}`} ({t.codec})
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <button
                onClick={toggleFullscreen}
                className="rounded-lg p-1.5 hover:bg-white/15"
                title="Fullscreen (F)"
              >
                {isFullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Built-in Timestamp Editor Panel */}
      {editorOpen && (
        <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Timestamp Editor (Active skips paused while editing)</h2>
              <p className="text-xs text-zinc-500">
                Use hotkeys <kbd className="rounded border px-1">[</kbd> Mark Start and <kbd className="rounded border px-1">]</kbd> Mark End while playing.
              </p>
            </div>
            <div className="flex gap-2">
              {item && manifest && (
                <a
                  href={`/api/filters/media/${item.file_id}/export`}
                  className="inline-flex items-center gap-1 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export JSON
                </a>
              )}
              <button
                onClick={() => void saveManifestToDisk()}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
              >
                <Save className="h-3.5 w-3.5" />
                Save to .filter.json
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-6">
            <button
              type="button"
              onClick={() => setMarkStart(Math.floor(currentTimeSec * 1000))}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-950"
            >
              Start: {markStart !== null ? formatTimestamp(markStart) : 'Click / ['}
            </button>
            <button
              type="button"
              onClick={() => setMarkEnd(Math.floor(currentTimeSec * 1000))}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs font-medium dark:border-zinc-700 dark:bg-zinc-950"
            >
              End: {markEnd !== null ? formatTimestamp(markEnd) : 'Click / ]'}
            </button>
            <select
              value={editCategory}
              onChange={(e) => {
                const nextCat = e.target.value;
                setEditCategory(nextCat);
                const found = TAXONOMY_CATEGORIES.find((c) => c.id === nextCat);
                setEditSubcategory(found?.subcategories[0]?.id || '');
              }}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              {TAXONOMY_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            <select
              value={editSubcategory}
              onChange={(e) => setEditSubcategory(e.target.value)}
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            >
              {currentEditorCat.subcategories.map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
            <input
              type="text"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="Optional note"
              className="rounded-lg border border-zinc-300 bg-zinc-50 px-3 py-2 text-xs dark:border-zinc-700 dark:bg-zinc-950"
            />
            <button
              type="button"
              onClick={addSegment}
              className="inline-flex items-center justify-center gap-1 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-medium text-white hover:bg-indigo-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Range
            </button>
          </div>

          {editorMsg && <p className="text-xs text-indigo-400">{editorMsg}</p>}
        </section>
      )}

      {/* Per-Video Scene Breakdown Dashboard */}
      <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/70 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-sm font-semibold">
              <ListFilter className="h-4 w-4 text-indigo-400" />
              Scene Breakdown for This Video
            </h2>
            <p className="text-xs text-zinc-500">
              See every detected or manually marked scene in this video, how your profile handles it, and jump to inspect.
            </p>
          </div>
          {!missingManifest && item && (
            <button
              onClick={() => void onGenerateNow()}
              disabled={generating}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-300 px-3 py-1.5 text-xs font-medium hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              <Sparkles className="h-3.5 w-3.5 text-indigo-400" />
              {generating ? 'Re-analyzing…' : 'Re-run AI Scan'}
            </button>
          )}
        </div>

        {manifest && manifest.segments.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setBreakdownCat('all')}
              className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                breakdownCat === 'all'
                  ? 'border-indigo-500 bg-indigo-600 text-white'
                  : 'border-zinc-300 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950'
              }`}
            >
              All Scenes ({manifest.segments.length})
            </button>
            {Object.entries(categoryCounts).map(([catId, count]) => (
              <button
                key={catId}
                onClick={() => setBreakdownCat(catId)}
                className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                  breakdownCat === catId
                    ? 'border-indigo-500 bg-indigo-600 text-white'
                    : 'border-zinc-300 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-950'
                }`}
              >
                {getCategoryLabel(catId)} ({count})
              </button>
            ))}
          </div>
        )}

        <div className="max-h-72 overflow-y-auto divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {!manifest?.segments?.length ? (
            <div className="p-4 text-xs text-zinc-500">
              {missingManifest
                ? 'No .filter.json manifest yet. Click "Generate Now" above or use the Timestamp Editor.'
                : 'No flagged scenes detected in this video — clean playback!'}
            </div>
          ) : (
            breakdownSegments.map((seg) => {
              const userAction = resolveSegmentAction(rules, seg.category, seg.subcategory);
              const subLabel = getSubcategoryLabel(seg.category, seg.subcategory);
              return (
                <div key={seg.id} className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-medium text-indigo-400">
                        {formatTimestamp(seg.start_ms)} – {formatTimestamp(seg.end_ms)}
                      </span>
                      <span className="font-semibold">{getCategoryLabel(seg.category)}</span>
                      {subLabel && (
                        <span className="rounded bg-zinc-200 px-2 py-0.5 text-[11px] dark:bg-zinc-800">
                          {subLabel}
                        </span>
                      )}
                    </div>
                    {seg.note && <div className="text-[11px] text-zinc-500">{seg.note}</div>}
                  </div>

                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-medium ${
                        userAction === 'allow'
                          ? 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                          : 'bg-indigo-500/20 text-indigo-400'
                      }`}
                    >
                      {ACTION_LABELS[userAction]}
                    </span>
                    <button
                      onClick={() => void seekToAbsSec(seg.start_ms / 1000)}
                      className="inline-flex items-center gap-1 rounded-md border border-zinc-300 px-2 py-1 text-[11px] hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
                      title="Jump to scene"
                    >
                      <Play className="h-3 w-3" />
                      Jump
                    </button>
                    {editorOpen && (
                      <button
                        onClick={() => removeSegment(seg.id)}
                        className="text-red-400 hover:text-red-300"
                        title="Remove segment"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
