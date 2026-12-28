import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  FastForward,
  Loader2,
  Mic,
  Pause,
  Play,
  Rewind,
  Scissors,
  Shield,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import type { ProjectState, ProxyProgressEvent } from '../types/project';
import { toMediaSrc } from '../services/tauriBridge';
import {
  CATEGORY_LABELS,
  computeEffectiveCuts,
  formatTimecode,
} from '../utils/timelineMath';

interface VideoPreviewProps {
  project: ProjectState;
  proxyProgress: ProxyProgressEvent | null;
  playheadSec: number;
  isPlaying: boolean;
  playbackRate: number;
  previewSkipCuts: boolean;
  audioSourceMode: 'original' | 'vocals';
  onPlayheadChange: (sec: number) => void;
  onTogglePlay: () => void;
  onToggleSkipCuts: () => void;
  onSetPlaybackRate: (rate: number) => void;
  onSetAudioSourceMode: (mode: 'original' | 'vocals') => void;
  onTriggerBackgroundProxy: () => void;
  onJumpPrevCut?: () => void;
  onJumpNextCut?: () => void;
}

export function VideoPreview({
  project,
  proxyProgress,
  playheadSec,
  isPlaying,
  playbackRate,
  previewSkipCuts,
  audioSourceMode,
  onPlayheadChange,
  onTogglePlay,
  onToggleSkipCuts,
  onSetPlaybackRate,
  onSetAudioSourceMode,
  onTriggerBackgroundProxy,
  onJumpPrevCut,
  onJumpNextCut,
}: VideoPreviewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const vocalsAudioRef = useRef<HTMLAudioElement | null>(null);
  const resumeTimeRef = useRef<number>(playheadSec);
  const resumePlayingRef = useRef<boolean>(isPlaying);
  const playheadRef = useRef<number>(playheadSec);
  const lastSkipRef = useRef<{ cutKey: string; untilMs: number; targetSec: number } | null>(null);
  const fadeInUntilMsRef = useRef<number>(0);
  const [videoSrc, setVideoSrc] = useState<string | null>(null);
  const [vocalsSrc, setVocalsSrc] = useState<string | null>(null);
  const [videoLoadError, setVideoLoadError] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(0.85);
  const baseVolumeRef = useRef<number>(volume);
  baseVolumeRef.current = volume;
  const [skippedBanner, setSkippedBanner] = useState<string | null>(null);
  const skipBannerTimerRef = useRef<number | null>(null);

  resumeTimeRef.current = playheadSec;
  resumePlayingRef.current = isPlaying;
  playheadRef.current = playheadSec;

  const usingProxy = Boolean(project.proxyVideoPath);
  const isProxyBuilding = proxyProgress?.status === 'running';

  const effectiveCuts = useMemo(
    () => computeEffectiveCuts(project.cuts, project.redZones).intervals,
    [project.cuts, project.redZones]
  );

  useEffect(() => {
    let cancelled = false;
    setVideoLoadError(null);
    const targetPath = project.proxyVideoPath || project.sourceVideoPath || null;
    toMediaSrc(targetPath).then((url) => {
      if (!cancelled) setVideoSrc(url);
    });
    toMediaSrc(project.isolatedVocalsPath).then((url) => {
      if (!cancelled) setVocalsSrc(url);
    });
    return () => {
      cancelled = true;
    };
  }, [project.proxyVideoPath, project.sourceVideoPath, project.isolatedVocalsPath]);

  const activeRedZone = useMemo(
    () => project.redZones.find((rz) => playheadSec >= rz.start && playheadSec <= rz.end) ?? null,
    [playheadSec, project.redZones]
  );

  const currentTranscript = useMemo(
    () => project.transcript.find((t) => playheadSec >= t.start && playheadSec <= t.end) ?? null,
    [playheadSec, project.transcript]
  );

  const triggerSkipBanner = (label: string, dur: number) => {
    setSkippedBanner(`Übersprungen: ${label} (${dur.toFixed(1)}s)`);
    if (skipBannerTimerRef.current) window.clearTimeout(skipBannerTimerRef.current);
    skipBannerTimerRef.current = window.setTimeout(() => setSkippedBanner(null), 1800);
  };

  // Sync HTML5 Video playback
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !videoSrc) return;
    video.playbackRate = Math.max(0.25, Math.min(4, Math.abs(playbackRate)));
    video.muted = muted || (audioSourceMode === 'vocals' && Boolean(vocalsSrc));
    video.volume = volume;
    if (isPlaying && playbackRate > 0) {
      video.play().catch((err) => {
        setVideoLoadError(`Wiedergabe blockiert: ${String(err)}`);
      });
    } else {
      video.pause();
    }
  }, [isPlaying, playbackRate, muted, volume, videoSrc, audioSourceMode, vocalsSrc]);

  useEffect(() => {
    const audio = vocalsAudioRef.current;
    if (!audio || !vocalsSrc) return;
    audio.playbackRate = Math.max(0.25, Math.min(4, Math.abs(playbackRate)));
    audio.muted = muted || audioSourceMode !== 'vocals';
    audio.volume = volume;
    if (isPlaying && playbackRate > 0) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  }, [isPlaying, playbackRate, muted, volume, vocalsSrc, audioSourceMode]);

  // Seek HTML5 media when playhead jumps externally
  useEffect(() => {
    const video = videoRef.current;
    if (video && videoSrc && Number.isFinite(playheadSec) && Math.abs(video.currentTime - playheadSec) > 0.35) {
      video.currentTime = playheadSec;
    }
    const audio = vocalsAudioRef.current;
    if (audio && vocalsSrc && Number.isFinite(playheadSec) && Math.abs(audio.currentTime - playheadSec) > 0.35) {
      audio.currentTime = playheadSec;
    }
  }, [playheadSec, videoSrc, vocalsSrc]);

  // Playback loop & Cut-Skip Engine (with 50ms exit buffer + 250ms cooldown ref-lock to prevent skip loops)
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (now: number) => {
      const dt = (now - lastTs) / 1000;
      lastTs = now;

      const video = videoRef.current;
      let nextTime = playheadRef.current;

      // Avoid double-triggering while browser is still completing a seek jump
      if (video && videoSrc && video.seeking) {
        rafId = requestAnimationFrame(tick);
        return;
      }

      if (videoSrc && video && playbackRate > 0 && !video.paused) {
        nextTime = video.currentTime;
      } else {
        nextTime = playheadRef.current + dt * playbackRate;
        if (video && videoSrc) {
          video.currentTime = Math.max(0, Math.min(project.durationSec, nextTime));
        }
      }

      if (nextTime >= project.durationSec) {
        playheadRef.current = project.durationSec;
        onPlayheadChange(project.durationSec);
        onTogglePlay();
        return;
      }
      if (nextTime < 0) {
        playheadRef.current = 0;
        onPlayheadChange(0);
        onTogglePlay();
        return;
      }

      if (previewSkipCuts && playbackRate > 0) {
        const hit = effectiveCuts.find((c) => nextTime >= c.start && nextTime < c.end);
        if (hit) {
          const cutKey = `${hit.sourceCutId}:${hit.start.toFixed(2)}:${hit.end.toFixed(2)}`;
          const nowMs = performance.now();
          const lock = lastSkipRef.current;
          const lockedSameCut = lock && lock.cutKey === cutKey && nowMs < lock.untilMs;

          if (!lockedSameCut) {
            // Soft mute right at jump + 45ms fade-in removes audible preview clicks/pops
            if (video) video.volume = 0;
            if (vocalsAudioRef.current) vocalsAudioRef.current.volume = 0;
            fadeInUntilMsRef.current = nowMs + 45;
            // Jump 50ms past the cut end so rounded frame times never re-enter the same cut
            const jumpTarget = Math.min(project.durationSec, hit.end + 0.05);
            lastSkipRef.current = { cutKey, untilMs: nowMs + 250, targetSec: jumpTarget };
            triggerSkipBanner(CATEGORY_LABELS[hit.category], hit.end - hit.start);
            if (video && videoSrc) {
              video.currentTime = jumpTarget;
            }
            if (vocalsAudioRef.current && vocalsSrc) {
              vocalsAudioRef.current.currentTime = jumpTarget;
            }
            playheadRef.current = jumpTarget;
            onPlayheadChange(jumpTarget);
            rafId = requestAnimationFrame(tick);
            return;
          } else if (lock) {
            nextTime = Math.max(nextTime, lock.targetSec);
          }
        } else {
          // Pre-jump 45ms fade-out and post-jump 45ms fade-in
          const baseVol = baseVolumeRef.current;
          const nowMs = performance.now();
          let targetVol = baseVol;
          const upcoming = effectiveCuts.find(
            (c) => c.start > nextTime && c.start - nextTime <= 0.045
          );
          if (upcoming) {
            targetVol = baseVol * Math.max(0, (upcoming.start - nextTime) / 0.045);
          } else if (nowMs < fadeInUntilMsRef.current) {
            targetVol = baseVol * Math.max(0, Math.min(1, 1 - (fadeInUntilMsRef.current - nowMs) / 45));
          }
          if (video && Math.abs(video.volume - targetVol) > 0.01) video.volume = targetVol;
          if (vocalsAudioRef.current && Math.abs(vocalsAudioRef.current.volume - targetVol) > 0.01) {
            vocalsAudioRef.current.volume = targetVol;
          }
        }
      }

      playheadRef.current = nextTime;
      onPlayheadChange(nextTime);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    effectiveCuts,
    isPlaying,
    onPlayheadChange,
    onTogglePlay,
    playbackRate,
    previewSkipCuts,
    project.durationSec,
    videoSrc,
    vocalsSrc,
  ]);

  const frameStep = (dir: -1 | 1) => {
    const step = 1 / Math.max(1, project.fps || 30);
    onPlayheadChange(Math.max(0, Math.min(project.durationSec, playheadSec + dir * step)));
  };

  return (
    <div className="h-full flex flex-col bg-[#0b0d12] border-r border-[#272e3f] min-w-0">
      {/* Monitor Header */}
      <div className="h-8 px-3 bg-[#13161e] border-b border-[#272e3f] flex items-center justify-between text-[11px] shrink-0">
        <div className="flex items-center gap-2">
          <span className="font-semibold text-slate-300 uppercase tracking-wider text-[10px]">
            {usingProxy ? '720p NVENC-Proxy' : 'Original-Wiedergabe'}
          </span>
          {!usingProxy && !isProxyBuilding && (
            <button
              type="button"
              onClick={onTriggerBackgroundProxy}
              title="Optionalen 720p-Proxy im Hintergrund per CUDA rendern"
              className="px-1.5 py-0.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-cyan-300 flex items-center gap-1 text-[10px] cursor-pointer"
            >
              <Zap className="w-2.5 h-2.5" /> 720p-Proxy
            </button>
          )}
          {!usingProxy && isProxyBuilding && (
            <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 flex items-center gap-1 text-[10px] font-mono">
              <Loader2 className="w-2.5 h-2.5 animate-spin" /> Proxy {proxyProgress.percent}%
            </span>
          )}
          {audioSourceMode === 'vocals' ? (
            <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 border border-purple-500/30 flex items-center gap-1 text-[10px]">
              <Mic className="w-2.5 h-2.5" /> Isolierte Stimmen
            </span>
          ) : (
            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
              Original-Audio
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleSkipCuts}
            title="Überspringt beim Abspielen automatisch alle aktiven Cut-Zonen"
            className={`px-2 py-0.5 rounded text-[11px] font-medium flex items-center gap-1.5 border transition-colors cursor-pointer ${
              previewSkipCuts
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : 'bg-[#1a1f2b] text-slate-400 border-[#2c3448] hover:text-slate-200'
            }`}
          >
            <Scissors className="w-3 h-3" />
            <span>Vorschau-Schnitt aktiv</span>
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                previewSkipCuts ? 'bg-sky-400' : 'bg-slate-600'
              }`}
            />
          </button>
        </div>
      </div>

      {/* HTML5 Video Area */}
      <div className="relative flex-1 min-h-0 flex items-center justify-center bg-[#06070a] p-2 overflow-hidden">
        {videoSrc && !videoLoadError ? (
          <video
            key={videoSrc}
            ref={videoRef}
            src={videoSrc}
            preload="auto"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget;
              // Detect Windows WebView2 blackscreen (e.g. H.265/HEVC or AV1 MP4 without Windows codec extension):
              // Audio loads so onError does not fire, but videoWidth/videoHeight stay 0!
              if (v.videoWidth === 0 || v.videoHeight === 0) {
                setVideoLoadError(
                  'Dieses Video nutzt einen Codec (z. B. H.265/HEVC oder AV1), den Windows WebView2 ohne Zusatz-Codec nur als Schwarzbild abspielt. Klicke unten auf „720p-Proxy jetzt erstellen“ (oder installiere die Windows HEVC-Erweiterung).'
                );
                return;
              }
              if (resumeTimeRef.current > 0 && resumeTimeRef.current < v.duration) {
                v.currentTime = resumeTimeRef.current;
              } else if (v.currentTime === 0 && !resumePlayingRef.current && v.duration > 0.1) {
                // Force WebView2 to paint the first decoded video frame immediately
                v.currentTime = 0.02;
              }
              if (resumePlayingRef.current) {
                v.play().catch(() => {});
              }
            }}
            onError={() =>
              setVideoLoadError(
                isProxyBuilding
                  ? `Direkte Vorschau für dieses Container-Format nicht unterstützt – 720p-Proxy wird gerade im Hintergrund gerendert (${proxyProgress?.percent ?? 0}%) und startet automatisch.`
                  : `WebView konnte die Videodatei nicht direkt dekodieren (${project.proxyVideoPath || project.sourceVideoPath}). Klicke oben auf „720p-Proxy“ für garantierte Wiedergabe.`
              )
            }
            className="max-h-full max-w-full rounded border border-[#1e2433] bg-black"
            playsInline
          />
        ) : (
          <div className="max-w-md p-5 rounded-xl bg-[#13161e] border border-[#2c3448] text-center space-y-2.5">
            {isProxyBuilding ? (
              <Loader2 className="w-6 h-6 text-cyan-400 mx-auto animate-spin" />
            ) : (
              <AlertTriangle className="w-6 h-6 text-amber-400 mx-auto" />
            )}
            <div className="text-xs font-semibold text-slate-100">
              {isProxyBuilding
                ? `720p NVENC-Proxy wird im Hintergrund erstellt (${proxyProgress?.percent ?? 0}%)`
                : videoLoadError
                  ? 'Direkte Wiedergabe nicht verfügbar'
                  : 'Kein lokales Video verfügbar'}
            </div>
            <p className="text-[11px] text-slate-400 break-words leading-relaxed">
              {videoLoadError ||
                'Die KI-Analyse und Timeline stehen dir bereits sofort zur Verfügung – die Vorschau schaltet automatisch um, sobald der Proxy fertig ist.'}
            </p>
            {!isProxyBuilding && !usingProxy && (
              <button
                type="button"
                onClick={onTriggerBackgroundProxy}
                className="h-7 px-3 rounded bg-sky-600 hover:bg-sky-500 text-xs font-medium text-white cursor-pointer"
              >
                720p-Proxy jetzt erstellen
              </button>
            )}
          </div>
        )}

        {vocalsSrc && <audio key={vocalsSrc} ref={vocalsAudioRef} src={vocalsSrc} preload="auto" />}

        {/* Overlay Badges */}
        <div className="absolute top-4 left-4 flex flex-col gap-1.5 pointer-events-none">
          {skippedBanner && (
            <div className="px-2.5 py-1 rounded bg-sky-500/90 text-white text-xs font-medium shadow-lg backdrop-blur">
              ⏭ {skippedBanner}
            </div>
          )}
          {activeRedZone && (
            <div className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/50 text-emerald-300 text-[11px] flex items-center gap-1 backdrop-blur">
              <Shield className="w-3 h-3" /> {activeRedZone.label}
            </div>
          )}
        </div>

        {/* Subtitle Overlay */}
        {currentTranscript && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 max-w-[88%] px-3 py-1.5 rounded-md bg-black/75 border border-white/10 text-center text-xs text-slate-100 backdrop-blur pointer-events-none">
            {currentTranscript.text}
          </div>
        )}
      </div>

      {/* Transport Controls */}
      <div className="h-10 px-3 bg-[#13161e] border-t border-[#272e3f] flex items-center justify-between gap-2 shrink-0 select-none">
        <div className="font-mono text-xs text-sky-300 tabular-nums">
          {formatTimecode(playheadSec, project.fps, true)}
          <span className="text-slate-500 mx-1">/</span>
          <span className="text-slate-400">{formatTimecode(project.durationSec)}</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => frameStep(-1)}
            title="1 Frame zurück (←)"
            className="p-1.5 rounded hover:bg-[#252b3b] text-slate-300 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onSetPlaybackRate(playbackRate <= -2 ? -4 : -2)}
            title="Rückwärts (J)"
            className={`p-1.5 rounded hover:bg-[#252b3b] cursor-pointer ${
              playbackRate < 0 ? 'text-sky-400 bg-sky-500/10' : 'text-slate-300'
            }`}
          >
            <Rewind className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onTogglePlay}
            title="Play / Pause (Leertaste / K)"
            className="w-8 h-7 rounded bg-sky-600 hover:bg-sky-500 text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            {isPlaying ? (
              <Pause className="w-4 h-4 fill-current" />
            ) : (
              <Play className="w-4 h-4 fill-current ml-0.5" />
            )}
          </button>

          <button
            type="button"
            onClick={() =>
              onSetPlaybackRate(playbackRate >= 2 ? 4 : playbackRate === 1 && isPlaying ? 2 : 1)
            }
            title="Schneller vorwärts (L)"
            className={`p-1.5 rounded hover:bg-[#252b3b] cursor-pointer ${
              playbackRate > 1 ? 'text-sky-400 bg-sky-500/10' : 'text-slate-300'
            }`}
          >
            <FastForward className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => frameStep(1)}
            title="1 Frame vor (→)"
            className="p-1.5 rounded hover:bg-[#252b3b] text-slate-300 cursor-pointer"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          <span className="ml-1 text-[10px] font-mono text-slate-400 w-8 text-center">
            {playbackRate}x
          </span>

          {onJumpPrevCut && onJumpNextCut && (
            <div className="flex items-center gap-1 ml-2 pl-2 border-l border-[#272e3f]">
              <button
                type="button"
                onClick={onJumpPrevCut}
                disabled={project.cuts.length === 0}
                title="Zum vorherigen Schnitt springen (Shift+Tab)"
                className="h-6 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-35 border border-[#2c3448] text-[10px] text-slate-200 cursor-pointer"
              >
                &lt; Cut
              </button>
              <button
                type="button"
                onClick={onJumpNextCut}
                disabled={project.cuts.length === 0}
                title="2,5s vor den nächsten Schnitt springen & abspielen (Tab)"
                className="h-6 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-35 border border-[#2c3448] text-[10px] text-slate-200 cursor-pointer"
              >
                Cut &gt;
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() =>
              onSetAudioSourceMode(audioSourceMode === 'original' ? 'vocals' : 'original')
            }
            title="Abhör-Spur umschalten: Original vs. Isolierte Stimmen"
            className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer ${
              audioSourceMode === 'vocals'
                ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                : 'bg-[#1a1f2b] text-slate-300 border-[#2c3448]'
            }`}
          >
            {audioSourceMode === 'vocals' ? 'Stimmen' : 'Original'}
          </button>

          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            title="Ton stummschalten"
            className="p-1 rounded hover:bg-[#252b3b] text-slate-300 cursor-pointer"
          >
            {muted ? (
              <VolumeX className="w-3.5 h-3.5 text-rose-400" />
            ) : (
              <Volume2 className="w-3.5 h-3.5" />
            )}
          </button>
          <input
            type="range"
            aria-label="Lautstärke"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              setMuted(false);
              setVolume(Number(e.target.value));
            }}
            className="w-14 accent-sky-400 cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}
