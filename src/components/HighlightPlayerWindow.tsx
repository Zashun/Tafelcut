import { useEffect, useRef, useState } from 'react';
import { Film, Pause, Play, Repeat, Smartphone, Volume2, VolumeX } from 'lucide-react';
import {
  getHighlightPreviewState,
  listenHighlightPreviewUpdated,
  toMediaSrc,
} from '../services/tauriBridge';
import type { HighlightPreviewState } from '../types/project';
import { formatTimecode } from '../utils/timelineMath';

export function HighlightPlayerWindow() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [meta, setMeta] = useState<HighlightPreviewState | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [loop, setLoop] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const loadMeta = async (next: HighlightPreviewState | null) => {
    setMeta(next);
    setError(null);
    if (!next?.videoPath) {
      setMediaUrl(null);
      return;
    }
    try {
      const url = await toMediaSrc(next.videoPath);
      if (!url) {
        setError('Medien-URL konnte nicht erstellt werden.');
        return;
      }
      // Cache-bust query so re-rendered preview always reloads cleanly
      const sep = url.includes('?') ? '&' : '?';
      setMediaUrl(`${url}${sep}v=${next.updatedAtMs || Date.now()}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    (async () => {
      const initial = await getHighlightPreviewState().catch(() => null);
      await loadMeta(initial);
      unlisten = await listenHighlightPreviewUpdated((ev) => {
        void loadMeta(ev);
      });
    })();
    return () => {
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === ' ') {
        e.preventDefault();
        const v = videoRef.current;
        if (!v) return;
        if (v.paused) {
          v.play().catch(() => {});
        } else {
          v.pause();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const isVertical = meta?.format === 'vertical';

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  return (
    <div className="h-screen w-screen bg-[#0d0f14] text-slate-100 flex flex-col overflow-hidden select-none">
      {/* Header */}
      <header className="h-11 px-4 bg-[#13161e] border-b border-[#272e3f] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {isVertical ? (
            <Smartphone className="w-4 h-4 text-sky-400 shrink-0" />
          ) : (
            <Film className="w-4 h-4 text-purple-400 shrink-0" />
          )}
          <span className="text-xs font-bold truncate">
            {meta?.title || 'Highlight-Vorschau'}
          </span>
        </div>
        <span
          className={`px-2 py-0.5 rounded text-[10px] font-mono border shrink-0 ${
            isVertical
              ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
              : 'bg-purple-500/15 border-purple-500/40 text-purple-300'
          }`}
        >
          {isVertical ? '9:16 Hochformat' : '16:9 Querformat'}
        </span>
      </header>

      {/* Video Stage */}
      <main className="flex-1 min-h-0 flex items-center justify-center bg-black p-3 overflow-hidden">
        {error ? (
          <div className="p-4 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 text-xs max-w-md text-center">
            {error}
          </div>
        ) : !mediaUrl ? (
          <div className="text-xs text-slate-400">
            Noch kein Highlight-Video geladen. Bitte im Hauptfenster rendern.
          </div>
        ) : (
          <video
            key={mediaUrl}
            ref={videoRef}
            src={mediaUrl}
            loop={loop}
            muted={muted}
            autoPlay
            playsInline
            onClick={togglePlay}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onLoadedMetadata={(e) => setDuration(e.currentTarget.duration || 0)}
            onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime || 0)}
            className="max-h-full max-w-full rounded-lg shadow-2xl border border-[#272e3f] cursor-pointer"
          />
        )}
      </main>

      {/* Transport Controls */}
      <footer className="px-4 py-3 bg-[#13161e] border-t border-[#272e3f] space-y-2 shrink-0">
        <div className="flex items-center gap-3 text-[11px] font-mono text-slate-300">
          <span className="w-12 text-right">{formatTimecode(currentTime)}</span>
          <input
            type="range"
            min={0}
            max={Math.max(0.1, duration)}
            step={0.05}
            value={Math.min(currentTime, duration || 0)}
            onChange={(e) => {
              const t = Number(e.target.value);
              if (videoRef.current) videoRef.current.currentTime = t;
              setCurrentTime(t);
            }}
            className="flex-1 accent-sky-400 cursor-pointer"
          />
          <span className="w-12">{formatTimecode(duration)}</span>
        </div>

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={togglePlay}
              disabled={!mediaUrl}
              className="h-8 px-3 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
            >
              {isPlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5 fill-current" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Abspielen</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setLoop((l) => !l)}
              title="Endlosschleife"
              className={`h-8 px-2.5 rounded border text-xs flex items-center gap-1 cursor-pointer ${
                loop
                  ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                  : 'bg-[#1a1f2b] border-[#2c3448] text-slate-400'
              }`}
            >
              <Repeat className="w-3.5 h-3.5" />
              <span>Loop</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            title={muted ? 'Ton einschalten' : 'Stummschalten'}
            className="h-8 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 flex items-center gap-1 text-xs cursor-pointer"
          >
            {muted ? <VolumeX className="w-3.5 h-3.5 text-rose-400" /> : <Volume2 className="w-3.5 h-3.5" />}
            <span>{muted ? 'Stumm' : 'Ton'}</span>
          </button>
        </div>
      </footer>
    </div>
  );
}
