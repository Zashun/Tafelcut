import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  FastForward,
  Headphones,
  ListChecks,
  Pause,
  Play,
  Rewind,
  RotateCcw,
  Volume2,
  VolumeX,
  X,
  XCircle,
} from 'lucide-react';
import { toMediaSrc } from '../services/tauriBridge';
import type { CutSegment, ProjectState } from '../types/project';
import { CATEGORY_LABELS, formatDurationHuman, formatTimecode } from '../utils/timelineMath';

interface CutReviewModalProps {
  open: boolean;
  project: ProjectState;
  onClose: () => void;
  onUpdateCut: (id: string, patch: Partial<CutSegment>) => void;
  onSeekTimeline: (sec: number) => void;
  onShowToast: (msg: string) => void;
}

interface ReviewFilters {
  offTopicPrivate: boolean;
  lowConfidence: boolean;
  menuAfk: boolean;
  techRepetition: boolean;
  pauses: boolean;
  onlyUnreviewed: boolean;
}

const PREROLL_OPTIONS = [2, 3, 5, 8];
const MINI_TIMELINE_PAD_SEC = 25;

export function CutReviewModal({
  open,
  project,
  onClose,
  onUpdateCut,
  onSeekTimeline,
  onShowToast,
}: CutReviewModalProps) {
  const [filters, setFilters] = useState<ReviewFilters>({
    offTopicPrivate: true,
    lowConfidence: true,
    menuAfk: true,
    techRepetition: true,
    pauses: false,
    onlyUnreviewed: false,
  });
  const [prerollSec, setPrerollSec] = useState<number>(3);
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  const [playMode, setPlayMode] = useState<'transition' | 'inside' | 'free'>('transition');
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [muted, setMuted] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(0.9);
  const [skippingHint, setSkippingHint] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fadeInUntilRef = useRef<number>(0);
  const skipLockRef = useRef<number>(0);
  const baseVolRef = useRef<number>(volume);
  const playModeRef = useRef(playMode);
  const activeCutRef = useRef<CutSegment | null>(null);
  const prerollRef = useRef(prerollSec);
  const stopAtRef = useRef<number | null>(null);
  baseVolRef.current = volume;
  playModeRef.current = playMode;
  prerollRef.current = prerollSec;

  const filteredCuts = useMemo(() => {
    return [...project.cuts]
      .filter((c) => {
        if (filters.onlyUnreviewed && c.reviewed) return false;
        const isLowConf = (c.confidence ?? 0) < 0.85;
        if (c.category === 'pause') {
          return filters.pauses || (filters.lowConfidence && isLowConf);
        }
        if (c.category === 'off_topic' || c.category === 'private_talk') {
          return filters.offTopicPrivate || (filters.lowConfidence && isLowConf);
        }
        if (c.category === 'inventory_menu' || c.category === 'afk_loading') {
          return filters.menuAfk || (filters.lowConfidence && isLowConf);
        }
        if (c.category === 'tech_issue' || c.category === 'repetition') {
          return filters.techRepetition || (filters.lowConfidence && isLowConf);
        }
        return true;
      })
      .sort((a, b) => a.start - b.start);
  }, [filters, project.cuts]);

  const safeIdx = filteredCuts.length > 0 ? Math.min(currentIdx, filteredCuts.length - 1) : 0;
  const activeCut = filteredCuts[safeIdx] ?? null;
  activeCutRef.current = activeCut;

  const totalReviewed = useMemo(
    () => project.cuts.filter((c) => c.reviewed).length,
    [project.cuts]
  );

  // Load media URL when opened
  useEffect(() => {
    if (!open) {
      videoRef.current?.pause();
      setIsPlaying(false);
      return;
    }
    let cancelled = false;
    const path = project.proxyVideoPath || project.sourceVideoPath || null;
    toMediaSrc(path).then((url) => {
      if (!cancelled) setVideoSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [open, project.proxyVideoPath, project.sourceVideoPath]);

  const playTransition = useCallback(
    (cut: CutSegment | null, customPreroll?: number) => {
      const v = videoRef.current;
      if (!v || !cut) return;
      const pr = customPreroll ?? prerollRef.current;
      const startPos = Math.max(0, cut.start - pr);
      stopAtRef.current = Math.min(project.durationSec, cut.end + pr);
      skipLockRef.current = 0;
      setPlayMode('transition');
      setSkippingHint(null);
      v.currentTime = startPos;
      setCurrentTime(startPos);
      v.volume = baseVolRef.current;
      v.play().catch(() => {});
      setIsPlaying(true);
    },
    [project.durationSec]
  );

  const playInsideCut = useCallback((cut: CutSegment | null) => {
    const v = videoRef.current;
    if (!v || !cut) return;
    stopAtRef.current = cut.end;
    setPlayMode('inside');
    setSkippingHint('Höre direkt in den rausgeschnittenen Bereich rein…');
    v.currentTime = cut.start;
    setCurrentTime(cut.start);
    v.volume = baseVolRef.current;
    v.play().catch(() => {});
    setIsPlaying(true);
  }, []);

  const seekBy = useCallback(
    (deltaSec: number) => {
      const v = videoRef.current;
      if (!v) return;
      stopAtRef.current = null;
      setPlayMode('free');
      setSkippingHint(null);
      const next = Math.max(0, Math.min(project.durationSec, v.currentTime + deltaSec));
      v.currentTime = next;
      setCurrentTime(next);
    },
    [project.durationSec]
  );

  const jumpToTime = useCallback(
    (sec: number) => {
      const v = videoRef.current;
      if (!v) return;
      stopAtRef.current = null;
      setPlayMode('free');
      setSkippingHint(null);
      const next = Math.max(0, Math.min(project.durationSec, sec));
      v.currentTime = next;
      setCurrentTime(next);
      v.play().catch(() => {});
      setIsPlaying(true);
    },
    [project.durationSec]
  );

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  }, []);

  // Auto-cue transition whenever the active cut changes while modal is open
  useEffect(() => {
    if (!open || !activeCut || !videoSrc) return;
    const v = videoRef.current;
    if (!v) return;
    const startPos = Math.max(0, activeCut.start - prerollRef.current);
    stopAtRef.current = Math.min(project.durationSec, activeCut.end + prerollRef.current);
    skipLockRef.current = 0;
    setPlayMode('transition');
    setSkippingHint(null);
    v.currentTime = startPos;
    setCurrentTime(startPos);
    v.play().catch(() => {});
    setIsPlaying(true);
  }, [activeCut?.id, open, videoSrc]); // eslint-disable-line react-hooks/exhaustive-deps

  // Smooth de-click fade + transition skip loop
  useEffect(() => {
    if (!open) return;
    let rafId = 0;
    const tick = () => {
      const v = videoRef.current;
      const cut = activeCutRef.current;
      if (v && !v.paused && cut) {
        const t = v.currentTime;
        setCurrentTime(t);
        const nowMs = performance.now();

        if (playModeRef.current === 'transition') {
          if (t >= cut.start && t < cut.end && nowMs > skipLockRef.current) {
            v.volume = 0;
            fadeInUntilRef.current = nowMs + 45;
            skipLockRef.current = nowMs + 300;
            const target = Math.min(project.durationSec, cut.end + 0.05);
            v.currentTime = target;
            setCurrentTime(target);
            setSkippingHint(`Schnitt übersprungen (-${(cut.end - cut.start).toFixed(1)}s)`);
            window.setTimeout(() => setSkippingHint(null), 1300);
          } else if (cut.start > t && cut.start - t <= 0.045) {
            v.volume = baseVolRef.current * Math.max(0, (cut.start - t) / 0.045);
          } else if (nowMs < fadeInUntilRef.current) {
            v.volume =
              baseVolRef.current * Math.max(0, Math.min(1, 1 - (fadeInUntilRef.current - nowMs) / 45));
          } else if (Math.abs(v.volume - baseVolRef.current) > 0.01) {
            v.volume = baseVolRef.current;
          }
        } else if (Math.abs(v.volume - baseVolRef.current) > 0.01) {
          v.volume = baseVolRef.current;
        }

        if (stopAtRef.current !== null && t >= stopAtRef.current) {
          v.pause();
          setIsPlaying(false);
          stopAtRef.current = null;
          if (playModeRef.current === 'inside') {
            setSkippingHint(null);
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [open, project.durationSec]);

  const goPrev = useCallback(() => {
    setCurrentIdx((i) => Math.max(0, i - 1));
  }, []);

  const goNext = useCallback(() => {
    setCurrentIdx((i) => (filteredCuts.length > 0 ? Math.min(filteredCuts.length - 1, i + 1) : 0));
  }, [filteredCuts.length]);

  const handleApproveAndNext = useCallback(() => {
    if (!activeCut) return;
    onUpdateCut(activeCut.id, { enabled: true, reviewed: true });
    onShowToast('Schnitt bestätigt ✓');
    if (filters.onlyUnreviewed) {
      // List shrinks automatically, keeping current index moves to next cut
      setCurrentIdx((i) => Math.max(0, Math.min(i, Math.max(0, filteredCuts.length - 2))));
    } else if (safeIdx + 1 < filteredCuts.length) {
      setCurrentIdx(safeIdx + 1);
    } else {
      onShowToast('Letzter gefilterter Schnitt erreicht!');
    }
  }, [activeCut, filteredCuts.length, filters.onlyUnreviewed, onShowToast, onUpdateCut, safeIdx]);

  const handleRejectAndNext = useCallback(() => {
    if (!activeCut) return;
    onUpdateCut(activeCut.id, {
      enabled: false,
      reviewed: true,
      userOverride: activeCut.source === 'ai' ? true : activeCut.userOverride,
    });
    onShowToast('Stelle wird behalten (Schnitt verworfen)');
    if (filters.onlyUnreviewed) {
      setCurrentIdx((i) => Math.max(0, Math.min(i, Math.max(0, filteredCuts.length - 2))));
    } else if (safeIdx + 1 < filteredCuts.length) {
      setCurrentIdx(safeIdx + 1);
    } else {
      onShowToast('Letzter gefilterter Schnitt erreicht!');
    }
  }, [activeCut, filteredCuts.length, filters.onlyUnreviewed, onShowToast, onUpdateCut, safeIdx]);

  // Hotkeys inside Review Window
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      const k = e.key.toLowerCase();
      if (k === 'escape') {
        e.preventDefault();
        onClose();
      } else if (k === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (k === 'enter') {
        e.preventDefault();
        handleApproveAndNext();
      } else if (k === 'x' || k === 'delete') {
        e.preventDefault();
        handleRejectAndNext();
      } else if (k === 'w') {
        e.preventDefault();
        playTransition(activeCutRef.current);
      } else if (k === 'f') {
        e.preventDefault();
        playInsideCut(activeCutRef.current);
      } else if (k === 'p') {
        e.preventDefault();
        goPrev();
      } else if (k === 'n') {
        e.preventDefault();
        goNext();
      } else if (k === 'arrowleft') {
        e.preventDefault();
        seekBy(e.shiftKey ? -10 : -5);
      } else if (k === 'arrowright') {
        e.preventDefault();
        seekBy(e.shiftKey ? 10 : 5);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    goNext,
    goPrev,
    handleApproveAndNext,
    handleRejectAndNext,
    onClose,
    open,
    playInsideCut,
    playTransition,
    seekBy,
    togglePlay,
  ]);

  // 3-part transcript context around active cut
  const transcriptContext = useMemo(() => {
    if (!activeCut || project.transcript.length === 0) {
      return { before: [], inside: [], after: [] };
    }
    const before = project.transcript
      .filter((s) => s.end <= activeCut.start + 0.3)
      .slice(-3);
    const inside = project.transcript.filter(
      (s) => s.end > activeCut.start + 0.3 && s.start < activeCut.end - 0.3
    );
    const after = project.transcript
      .filter((s) => s.start >= activeCut.end - 0.3)
      .slice(0, 3);
    return { before, inside, after };
  }, [activeCut, project.transcript]);

  if (!open) return null;

  const miniStart = activeCut ? Math.max(0, activeCut.start - MINI_TIMELINE_PAD_SEC) : 0;
  const miniEnd = activeCut
    ? Math.min(project.durationSec, activeCut.end + MINI_TIMELINE_PAD_SEC)
    : 60;
  const miniSpan = Math.max(1, miniEnd - miniStart);
  const toPct = (sec: number) => Math.max(0, Math.min(100, ((sec - miniStart) / miniSpan) * 100));
  const reviewedPct =
    project.cuts.length > 0 ? Math.round((totalReviewed / project.cuts.length) * 100) : 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-label="Schnitt-Prüf-Modus"
    >
      <div className="w-full h-full max-w-[1440px] max-h-[920px] rounded-xl bg-[#11141c] border border-[#2a3142] shadow-2xl flex flex-col overflow-hidden text-xs">
        {/* Header */}
        <div className="px-4 py-2.5 bg-[#161a24] border-b border-[#272e3f] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded-md bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
              <ListChecks className="w-4 h-4 text-sky-400" />
            </div>
            <div>
              <div className="text-sm font-semibold text-slate-100 leading-tight">
                Schnitt-Prüf-Modus
              </div>
              <div className="text-[10px] text-slate-400">
                Schnell alle kritischen Schnitte durchgehen · {totalReviewed} von{' '}
                {project.cuts.length} geprüft ({reviewedPct}%)
              </div>
            </div>
          </div>

          {/* Progress bar */}
          <div className="hidden md:flex items-center gap-2 min-w-[200px]">
            <div className="flex-1 h-1.5 rounded-full bg-[#0d0f14] overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all duration-300"
                style={{ width: `${reviewedPct}%` }}
              />
            </div>
            <span className="font-mono text-[11px] text-slate-300">
              {filteredCuts.length > 0 ? `${safeIdx + 1}/${filteredCuts.length}` : '0/0'}
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="h-8 px-2.5 rounded bg-[#1d2230] hover:bg-[#272e40] border border-[#30374a] text-slate-200 flex items-center gap-1 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Schließen</span>
          </button>
        </div>

        {/* Filter Chips */}
        <div className="px-4 py-2 bg-[#131722] border-b border-[#242a3a] flex flex-wrap items-center gap-1.5 shrink-0">
          <span className="text-[10px] uppercase tracking-wider text-slate-400 mr-1">Filter:</span>
          {(
            [
              { key: 'offTopicPrivate', label: 'Off-Topic / Privat' },
              { key: 'lowConfidence', label: 'Unsicher (< 85 %)' },
              { key: 'menuAfk', label: 'Menü / AFK' },
              { key: 'techRepetition', label: 'Technik / Wiederh.' },
              { key: 'pauses', label: 'Pausen (optional)' },
              { key: 'onlyUnreviewed', label: 'Nur Ungeprüfte' },
            ] as Array<{ key: keyof ReviewFilters; label: string }>
          ).map((f) => {
            const on = filters[f.key];
            return (
              <button
                key={f.key}
                type="button"
                onClick={() => {
                  setFilters((prev) => ({ ...prev, [f.key]: !prev[f.key] }));
                  setCurrentIdx(0);
                }}
                className={`px-2.5 py-1 rounded-full text-[11px] border transition-colors cursor-pointer ${
                  on
                    ? f.key === 'pauses'
                      ? 'bg-amber-500/20 border-amber-400/60 text-amber-200'
                      : 'bg-sky-500/20 border-sky-400/60 text-sky-200'
                    : 'bg-[#0d0f14] border-[#2c3448] text-slate-400 hover:text-slate-200'
                }`}
              >
                {on ? '✓ ' : ''}
                {f.label}
              </button>
            );
          })}
          <span className="ml-auto text-[11px] text-slate-400 font-mono">
            {filteredCuts.length} Treffer
          </span>
        </div>

        {/* Main Content */}
        {!activeCut ? (
          <div className="flex-1 flex flex-col items-center justify-center text-center p-8 gap-3">
            <CheckCircle2 className="w-10 h-10 text-emerald-400" />
            <div className="text-base font-semibold text-slate-100">
              Keine Schnitte für diese Filterauswahl!
            </div>
            <p className="text-xs text-slate-400 max-w-md">
              Entweder hast du schon alles geprüft oder es sind z. B. nur Pausen vorhanden. Schalte
              oben weitere Filter-Chips (z. B. <strong>Pausen</strong>) ein.
            </p>
          </div>
        ) : (
          <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.6fr)_minmax(340px,1fr)] gap-3 p-3 overflow-hidden">
            {/* Left: Big Video Player + Context Controls + Mini-Timeline */}
            <div className="flex flex-col min-h-0 gap-2.5">
              <div className="flex-1 min-h-[260px] rounded-lg bg-black border border-[#2a3142] relative overflow-hidden flex items-center justify-center">
                {videoSrc ? (
                  <video
                    ref={videoRef}
                    src={videoSrc}
                    muted={muted}
                    playsInline
                    onClick={togglePlay}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    className="w-full h-full object-contain cursor-pointer"
                  />
                ) : (
                  <div className="text-slate-500 text-xs">Video wird geladen…</div>
                )}

                {/* Mode Badge */}
                <div
                  className={`absolute top-2.5 left-2.5 px-2.5 py-1 rounded-md text-[11px] font-semibold border backdrop-blur-sm ${
                    playMode === 'inside'
                      ? 'bg-rose-600/85 border-rose-300/60 text-white'
                      : playMode === 'transition'
                        ? 'bg-sky-900/80 border-sky-400/50 text-sky-100'
                        : 'bg-slate-900/80 border-slate-500/50 text-slate-200'
                  }`}
                >
                  {playMode === 'inside'
                    ? 'Höre in den Schnitt rein (wird entfernt)'
                    : playMode === 'transition'
                      ? `Übergangs-Vorschau (${prerollSec}s davor → Schnitt → ${prerollSec}s danach)`
                      : 'Freie Kontext-Wiedergabe'}
                </div>

                {skippingHint && (
                  <div className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-black/80 border border-sky-400/60 text-sky-200 text-[11px] font-medium">
                    {skippingHint}
                  </div>
                )}

                <div className="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded bg-black/75 font-mono text-[11px] text-slate-200">
                  {formatTimecode(currentTime)}
                </div>
              </div>

              {/* Clickable Mini Context Timeline (±25s around cut) */}
              <div className="px-3 py-2 rounded-lg bg-[#161a24] border border-[#272e3f] space-y-1.5 shrink-0">
                <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                  <span>{formatTimecode(miniStart)}</span>
                  <span>Klick zum freien Vor-/Zurückspringen (±{MINI_TIMELINE_PAD_SEC}s Kontext)</span>
                  <span>{formatTimecode(miniEnd)}</span>
                </div>
                <div
                  role="slider"
                  aria-label="Kontext-Zeitleiste"
                  aria-valuemin={Math.round(miniStart)}
                  aria-valuemax={Math.round(miniEnd)}
                  aria-valuenow={Math.round(currentTime)}
                  tabIndex={0}
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
                    jumpToTime(miniStart + frac * miniSpan);
                  }}
                  className="h-6 rounded bg-emerald-950/70 border border-emerald-500/35 relative cursor-pointer overflow-hidden"
                >
                  {/* Active Cut Block */}
                  <div
                    className={`absolute top-0 bottom-0 border-x ${
                      activeCut.enabled
                        ? 'bg-rose-500/65 border-rose-300'
                        : 'bg-slate-600/50 border-slate-400'
                    }`}
                    style={{
                      left: `${toPct(activeCut.start)}%`,
                      width: `${Math.max(1.5, toPct(activeCut.end) - toPct(activeCut.start))}%`,
                    }}
                  />
                  {/* Preroll/Postroll markers */}
                  <div
                    className="absolute top-0 bottom-0 bg-sky-400/20 pointer-events-none"
                    style={{
                      left: `${toPct(Math.max(miniStart, activeCut.start - prerollSec))}%`,
                      width: `${Math.max(
                        0.5,
                        toPct(activeCut.start) - toPct(Math.max(miniStart, activeCut.start - prerollSec))
                      )}%`,
                    }}
                  />
                  <div
                    className="absolute top-0 bottom-0 bg-sky-400/20 pointer-events-none"
                    style={{
                      left: `${toPct(activeCut.end)}%`,
                      width: `${Math.max(
                        0.5,
                        toPct(Math.min(miniEnd, activeCut.end + prerollSec)) - toPct(activeCut.end)
                      )}%`,
                    }}
                  />
                  {/* Playhead */}
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_6px_white] pointer-events-none"
                    style={{ left: `${toPct(currentTime)}%` }}
                  />
                </div>
              </div>

              {/* Player & Context Emergency Controls */}
              <div className="px-3 py-2 rounded-lg bg-[#161a24] border border-[#272e3f] flex flex-wrap items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => seekBy(-10)}
                    className="h-8 px-2 rounded bg-[#0d0f14] hover:bg-[#23293a] border border-[#2c3448] text-slate-200 flex items-center gap-1 cursor-pointer"
                    title="10 Sekunden zurück (Shift+←)"
                  >
                    <Rewind className="w-3.5 h-3.5" /> -10s
                  </button>
                  <button
                    type="button"
                    onClick={() => seekBy(-5)}
                    className="h-8 px-2 rounded bg-[#0d0f14] hover:bg-[#23293a] border border-[#2c3448] text-slate-200 cursor-pointer"
                    title="5 Sekunden zurück (←)"
                  >
                    -5s
                  </button>
                  <button
                    type="button"
                    onClick={togglePlay}
                    className="h-8 px-3 rounded bg-slate-700 hover:bg-slate-600 text-white flex items-center gap-1.5 font-medium cursor-pointer"
                    title="Play / Pause (Leertaste)"
                  >
                    {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                    <span className="px-1 py-0.2 rounded bg-black/35 text-[9px] font-mono">Space</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => playTransition(activeCut)}
                    className="h-8 px-2.5 rounded bg-sky-600/25 hover:bg-sky-600/40 border border-sky-500/50 text-sky-100 flex items-center gap-1.5 font-medium cursor-pointer"
                    title="Übergang erneut abspielen (W)"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Übergang</span>
                    <span className="px-1 py-0.2 rounded bg-black/35 text-[9px] font-mono">W</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => playInsideCut(activeCut)}
                    className="h-8 px-2.5 rounded bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/45 text-rose-200 flex items-center gap-1.5 font-medium cursor-pointer"
                    title="Ins Rausgeschnittene reinhören (F)"
                  >
                    <Headphones className="w-3.5 h-3.5" />
                    <span>Schnitt anhören</span>
                    <span className="px-1 py-0.2 rounded bg-black/35 text-[9px] font-mono">F</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => seekBy(5)}
                    className="h-8 px-2 rounded bg-[#0d0f14] hover:bg-[#23293a] border border-[#2c3448] text-slate-200 cursor-pointer"
                    title="5 Sekunden vor (→)"
                  >
                    +5s
                  </button>
                  <button
                    type="button"
                    onClick={() => seekBy(10)}
                    className="h-8 px-2 rounded bg-[#0d0f14] hover:bg-[#23293a] border border-[#2c3448] text-slate-200 flex items-center gap-1 cursor-pointer"
                    title="10 Sekunden vor (Shift+→)"
                  >
                    +10s <FastForward className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Preroll/Postroll Selector + Volume */}
                <div className="flex items-center gap-2">
                  <div className="flex items-center gap-1 text-[10px] text-slate-400">
                    <span>Vor-/Nachlauf:</span>
                    {PREROLL_OPTIONS.map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => {
                          setPrerollSec(sec);
                          playTransition(activeCut, sec);
                        }}
                        className={`px-1.5 py-0.5 rounded font-mono cursor-pointer border ${
                          prerollSec === sec
                            ? 'bg-sky-500/25 border-sky-400 text-sky-200'
                            : 'bg-[#0d0f14] border-[#2c3448] text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setMuted((m) => !m)}
                    className="p-1.5 rounded hover:bg-[#23293a] text-slate-300 cursor-pointer"
                  >
                    {muted ? <VolumeX className="w-4 h-4 text-rose-400" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={volume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    className="w-16 accent-sky-400 cursor-pointer"
                  />
                </div>
              </div>
            </div>

            {/* Right: Cut Metadata + 3-Part Transcript Context */}
            <div className="flex flex-col min-h-0 gap-2.5 overflow-y-auto pr-1">
              <div className="p-3.5 rounded-lg bg-[#161a24] border border-[#272e3f] space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/40">
                    {CATEGORY_LABELS[activeCut.category]}
                  </span>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-slate-300">
                      {Math.round((activeCut.confidence ?? 0) * 100)}% sicher
                    </span>
                    {activeCut.reviewed && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] flex items-center gap-0.5">
                        <Check className="w-3 h-3" /> Geprüft
                      </span>
                    )}
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                        activeCut.enabled
                          ? 'bg-rose-500/20 text-rose-300'
                          : 'bg-emerald-500/20 text-emerald-300'
                      }`}
                    >
                      {activeCut.enabled ? 'Wird geschnitten' : 'Wird behalten'}
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between text-[11px] bg-[#0d0f14] rounded px-2.5 py-1.5 border border-[#242a3a] font-mono">
                  <span className="text-slate-300">
                    {formatTimecode(activeCut.start)} → {formatTimecode(activeCut.end)}
                  </span>
                  <span className="text-rose-400 font-semibold">
                    -{(activeCut.end - activeCut.start).toFixed(1)}s (
                    {formatDurationHuman(activeCut.end - activeCut.start)})
                  </span>
                </div>

                <div>
                  <div className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">
                    KI-Begründung
                  </div>
                  <p className="text-xs text-slate-100 leading-relaxed">{activeCut.reason}</p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onSeekTimeline(activeCut.start);
                    onClose();
                  }}
                  className="w-full h-7 rounded bg-[#0d0f14] hover:bg-[#222839] border border-[#2c3448] text-[11px] text-slate-300 flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Crosshair className="w-3 h-3" />
                  <span>In Timeline anzeigen</span>
                </button>
              </div>

              {/* 3-Part Transcript Context */}
              <div className="p-3.5 rounded-lg bg-[#161a24] border border-[#272e3f] space-y-2.5 flex-1">
                <div className="text-[10px] uppercase tracking-wider text-slate-400">
                  Transkript-Kontext
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] text-emerald-400 font-medium">Davor (bleibt drin)</div>
                  <div className="p-2 rounded bg-emerald-950/25 border border-emerald-500/20 text-[11px] text-slate-300 leading-relaxed space-y-1">
                    {transcriptContext.before.length > 0 ? (
                      transcriptContext.before.map((s) => (
                        <div key={s.id}>
                          <span className="font-mono text-[10px] text-slate-500 mr-1.5">
                            {formatTimecode(s.start)}
                          </span>
                          {s.text}
                        </div>
                      ))
                    ) : (
                      <span className="text-slate-500 italic">(Keine vorherigen Sätze)</span>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] text-rose-400 font-medium">
                    Im Schnitt (wird entfernt)
                  </div>
                  <div className="p-2 rounded bg-rose-950/30 border border-rose-500/35 text-[11px] text-rose-100 leading-relaxed space-y-1 max-h-40 overflow-y-auto">
                    {transcriptContext.inside.length > 0 ? (
                      transcriptContext.inside.map((s) => (
                        <div key={s.id}>
                          <span className="font-mono text-[10px] text-rose-300/70 mr-1.5">
                            {formatTimecode(s.start)}
                          </span>
                          {s.text}
                        </div>
                      ))
                    ) : (
                      <span className="text-rose-200/75 italic">
                        {activeCut.transcriptExcerpt || '(Stille / Sprechpause)'}
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <div className="text-[10px] text-emerald-400 font-medium">Danach (bleibt drin)</div>
                  <div className="p-2 rounded bg-emerald-950/25 border border-emerald-500/20 text-[11px] text-slate-300 leading-relaxed space-y-1">
                    {transcriptContext.after.length > 0 ? (
                      transcriptContext.after.map((s) => (
                        <div key={s.id}>
                          <span className="font-mono text-[10px] text-slate-500 mr-1.5">
                            {formatTimecode(s.start)}
                          </span>
                          {s.text}
                        </div>
                      ))
                    ) : (
                      <span className="text-slate-500 italic">(Keine weiteren Sätze)</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Footer Decision Bar + Always-Visible Hotkey Legend */}
        <div className="px-4 py-2.5 bg-[#161a24] border-t border-[#272e3f] flex flex-col gap-2 shrink-0">
          {activeCut && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={safeIdx === 0}
                onClick={goPrev}
                className="h-10 px-3.5 rounded-lg bg-[#1d2230] hover:bg-[#272e40] disabled:opacity-35 border border-[#30374a] text-slate-200 font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Vorheriger</span>
                <kbd className="px-1.5 py-0.5 rounded bg-black/40 border border-slate-600 text-[10px] font-mono">
                  P
                </kbd>
              </button>

              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleRejectAndNext}
                  className="h-10 px-5 rounded-lg bg-amber-600/25 hover:bg-amber-600/40 border border-amber-400/60 text-amber-100 font-semibold flex items-center gap-2 cursor-pointer"
                >
                  <XCircle className="w-4 h-4 text-amber-300" />
                  <span>Doch behalten</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-black/40 border border-amber-400/40 text-[10px] font-mono">
                    X / Entf
                  </kbd>
                </button>
                <button
                  type="button"
                  onClick={handleApproveAndNext}
                  className="h-10 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-2 shadow-sm shadow-emerald-950/60 cursor-pointer"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Passt! Weiter</span>
                  <kbd className="px-1.5 py-0.5 rounded bg-black/30 border border-white/30 text-[10px] font-mono">
                    Enter
                  </kbd>
                </button>
              </div>

              <button
                type="button"
                disabled={safeIdx >= filteredCuts.length - 1}
                onClick={goNext}
                className="h-10 px-3.5 rounded-lg bg-[#1d2230] hover:bg-[#272e40] disabled:opacity-35 border border-[#30374a] text-slate-200 font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <span>Überspringen</span>
                <kbd className="px-1.5 py-0.5 rounded bg-black/40 border border-slate-600 text-[10px] font-mono">
                  N
                </kbd>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[10px] text-slate-400">
            <span>
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">Enter</kbd>{' '}
              Passt &amp; weiter
            </span>
            <span>
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">X</kbd> /{' '}
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">Entf</kbd>{' '}
              Doch behalten
            </span>
            <span>
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">W</kbd>{' '}
              Übergang
            </span>
            <span>
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">F</kbd>{' '}
              Ins Geschnittene hören
            </span>
            <span>
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">←/→</kbd> ±5s
              (Shift: ±10s)
            </span>
            <span>
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">P/N</kbd>{' '}
              Zurück / Vor
            </span>
            <span>
              <kbd className="px-1 rounded bg-[#0d0f14] border border-[#2c3448] font-mono">Space</kbd>{' '}
              Play/Pause
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
