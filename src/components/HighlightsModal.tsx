import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  CheckCircle2,
  Clapperboard,
  Download,
  Film,
  FolderOutput,
  Loader2,
  Play,
  RotateCcw,
  Smartphone,
  Sparkles,
  Square,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  cancelHighlightPreview,
  exportHighlightStandalone,
  findHighlights,
  listenHighlightPreviewProgress,
  openHighlightPreviewWindow,
  renderHighlightPreview,
  saveHighlightPreviewToExport,
  toMediaSrc,
  type HighlightPreviewProgressEvent,
} from '../services/tauriBridge';
import {
  DEFAULT_HIGHLIGHT_CONFIG,
  type HighlightClip,
  type HighlightConfig,
  type HighlightFormat,
  type ProjectState,
} from '../types/project';
import { formatTimecode } from '../utils/timelineMath';

interface HighlightsModalProps {
  open: boolean;
  project: ProjectState;
  onClose: () => void;
  onSetHighlights: (clips: HighlightClip[]) => void;
  onToggleSelected: (id: string) => void;
  onUpdateConfig: (patch: Partial<HighlightConfig>) => void;
  onAutoSelectLimit: (maxSec?: number) => void;
  onSeekTimeline: (sec: number) => void;
  onShowToast: (msg: string) => void;
}

export function HighlightsModal({
  open,
  project,
  onClose,
  onSetHighlights,
  onToggleSelected,
  onUpdateConfig,
  onAutoSelectLimit,
  onSeekTimeline,
  onShowToast,
}: HighlightsModalProps) {
  const clips = project.highlights ?? [];
  const cfg: HighlightConfig = {
    ...DEFAULT_HIGHLIGHT_CONFIG,
    ...(project.highlightConfig || {}),
  };

  const [isSearching, setIsSearching] = useState(false);
  const [isRenderingPreview, setIsRenderingPreview] = useState(false);
  const [isExportingHighlight, setIsExportingHighlight] = useState(false);
  const [lastPreviewFormat, setLastPreviewFormat] = useState<HighlightFormat | null>(null);
  const [savedExportPath, setSavedExportPath] = useState<string | null>(null);
  const [renderProgress, setRenderProgress] = useState<HighlightPreviewProgressEvent | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [previewingClipId, setPreviewingClipId] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const activeClipEndRef = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      videoRef.current?.pause();
      setPreviewingClipId(null);
      activeClipEndRef.current = null;
      return;
    }
    const targetPath = project.proxyVideoPath || project.sourceVideoPath;
    if (!targetPath) return;
    toMediaSrc(targetPath)
      .then((url) => setMediaUrl(url))
      .catch(() => setMediaUrl(null));
  }, [open, project.proxyVideoPath, project.sourceVideoPath]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSearching && !isRenderingPreview && !isExportingHighlight) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, isSearching, isRenderingPreview, isExportingHighlight]);

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | undefined;
    let active = true;
    void listenHighlightPreviewProgress((ev) => {
      if (!active) return;
      if (ev.status === 'running') {
        setRenderProgress(ev);
      } else {
        setRenderProgress(null);
      }
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [open]);

  if (!open) return null;

  const selectedClips = clips.filter((c) => c.selected);
  const selectedTotalSec = selectedClips.reduce(
    (sum, c) => sum + Math.max(0, c.end - c.start),
    0
  );
  const maxSec = cfg.maxDurationSec || 60;
  const overLimit = selectedTotalSec > maxSec + 0.05;
  const fillPct = Math.min(100, (selectedTotalSec / Math.max(1, maxSec)) * 100);

  const handleFindHighlights = async () => {
    setErrorMsg(null);
    setIsSearching(true);
    try {
      const found = await findHighlights(project);
      onSetHighlights(found);
      const selCount = found.filter((f) => f.selected).length;
      onShowToast(`${found.length} Highlights gefunden (${selCount} vorausgewählt ≤ ${maxSec}s)`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      onShowToast('Highlight-Suche fehlgeschlagen');
    } finally {
      setIsSearching(false);
    }
  };

  const handlePreviewSingleClip = (clip: HighlightClip) => {
    const v = videoRef.current;
    if (!v || !mediaUrl) return;
    if (previewingClipId === clip.id && !v.paused) {
      v.pause();
      setPreviewingClipId(null);
      activeClipEndRef.current = null;
      return;
    }
    activeClipEndRef.current = clip.end;
    setPreviewingClipId(clip.id);
    v.currentTime = clip.start;
    v.play().catch(() => {});
  };

  const isBusy = isRenderingPreview || isExportingHighlight;

  const handleRenderAndWatch = async () => {
    if (selectedClips.length === 0) {
      setErrorMsg('Bitte wähle mindestens einen Highlight-Clip aus.');
      return;
    }
    setErrorMsg(null);
    setSavedExportPath(null);
    videoRef.current?.pause();
    setPreviewingClipId(null);
    setIsRenderingPreview(true);
    setRenderProgress({
      percent: 1,
      message: 'Starte GPU-Vorschau…',
      status: 'running',
    });
    try {
      const previewPath = await renderHighlightPreview(project, cfg.previewFormat);
      setLastPreviewFormat(cfg.previewFormat);
      const title = `${project.name} – Highlight-Vorschau (${
        cfg.previewFormat === 'vertical' ? '9:16' : '16:9'
      })`;
      await openHighlightPreviewWindow(previewPath, cfg.previewFormat, title);
      onShowToast('Highlight-Vorschau im eigenen Player-Fenster geöffnet');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('abgebrochen')) {
        onShowToast('Highlight-Vorschau abgebrochen');
      } else {
        setErrorMsg(msg);
        onShowToast('Highlight-Vorschau fehlgeschlagen');
      }
    } finally {
      setIsRenderingPreview(false);
      setRenderProgress(null);
    }
  };

  const handleExportStandalone = async () => {
    if (selectedClips.length === 0) {
      setErrorMsg('Bitte wähle mindestens einen Highlight-Clip aus.');
      return;
    }
    setErrorMsg(null);
    setSavedExportPath(null);
    videoRef.current?.pause();
    setPreviewingClipId(null);
    setIsExportingHighlight(true);
    setRenderProgress({
      percent: 1,
      message: `Exportiere Highlight (${cfg.previewFormat === 'vertical' ? '1080×1920' : '1920×1080'})…`,
      status: 'running',
    });
    try {
      const outPath = await exportHighlightStandalone(project, cfg.previewFormat);
      setSavedExportPath(outPath);
      onShowToast(`Highlight-Video exportiert: ${outPath}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('abgebrochen')) {
        onShowToast('Highlight-Export abgebrochen');
      } else {
        setErrorMsg(msg);
        onShowToast('Highlight-Export fehlgeschlagen');
      }
    } finally {
      setIsExportingHighlight(false);
      setRenderProgress(null);
    }
  };

  const handleSavePreviewToExport = async () => {
    setErrorMsg(null);
    try {
      const outPath = await saveHighlightPreviewToExport(project, cfg.previewFormat);
      setSavedExportPath(outPath);
      onShowToast(`Vorschau in Export-Ordner gespeichert: ${outPath}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorMsg(msg);
      onShowToast('Übernehmen fehlgeschlagen');
    }
  };

  const handleCancelRender = async () => {
    await cancelHighlightPreview();
  };

  const activePreviewClip = clips.find((c) => c.id === previewingClipId) ?? null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="highlights-modal-title"
    >
      <div className="w-full max-w-6xl max-h-[92vh] bg-[#13161e] border border-[#2c3448] rounded-xl shadow-2xl flex flex-col overflow-hidden text-xs">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#171b26] border-b border-[#272e3f] flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/20 border border-amber-500/40 flex items-center justify-center">
              <Sparkles className="w-4 h-4 text-amber-400" />
            </div>
            <div>
              <h2 id="highlights-modal-title" className="text-sm font-bold text-slate-100">
                Highlight-Video (Shorts &amp; Teaser ≤ {maxSec} Sek.)
              </h2>
              <p className="text-[11px] text-slate-400">
                Qwen 3.5 analysiert nur behaltene Szenen (Audio-Peaks, Transkript &amp; OpenCV-Action)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleFindHighlights()}
              disabled={isSearching || isBusy}
              className="h-8 px-3.5 rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              {isSearching ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wand2 className="w-3.5 h-3.5" />
              )}
              <span>{clips.length > 0 ? 'Neu suchen' : 'Highlights per KI suchen'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              disabled={isSearching || isBusy}
              className="p-1.5 rounded-lg hover:bg-[#252b3b] text-slate-400 hover:text-slate-100 disabled:opacity-40 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Duration Bar & Quick Selection Controls */}
        <div className="px-5 py-2.5 bg-[#0d0f14] border-b border-[#272e3f] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 flex-1 min-w-[260px]">
            <div className="font-mono text-xs font-semibold whitespace-nowrap">
              <span className={overLimit ? 'text-rose-400' : 'text-emerald-400'}>
                {selectedTotalSec.toFixed(0)}s
              </span>
              <span className="text-slate-500"> / {maxSec}s</span>
              <span className="ml-2 text-[10px] text-slate-400 font-normal">
                ({selectedClips.length} von {clips.length} Clips gewählt)
              </span>
            </div>
            <div className="flex-1 h-2 bg-[#1a1f2b] rounded-full overflow-hidden max-w-xs">
              <div
                className={`h-full transition-all duration-200 ${
                  overLimit ? 'bg-rose-500' : 'bg-gradient-to-r from-amber-400 to-emerald-400'
                }`}
                style={{ width: `${fillPct}%` }}
              />
            </div>
            {overLimit && (
              <span className="text-[10px] text-rose-300 font-medium">
                Über {maxSec}s – bitte abwählen oder Auto-Auswahl klicken
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onAutoSelectLimit(maxSec)}
              disabled={clips.length === 0}
              className="h-7 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-40 border border-[#2c3448] text-[11px] text-slate-200 flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3 text-emerald-400" />
              <span>KI-Vorauswahl (≤ {maxSec}s)</span>
            </button>
            <button
              type="button"
              onClick={() => onSetHighlights(clips.map((c) => ({ ...c, selected: false })))}
              disabled={selectedClips.length === 0}
              className="h-7 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-40 border border-[#2c3448] text-[11px] text-slate-300 cursor-pointer"
            >
              Alle abwählen
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mx-5 mt-3 p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[11px] whitespace-pre-wrap">
            {errorMsg}
          </div>
        )}

        {/* Main 2-Column Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Left Column (7 cols): Candidate List */}
          <div className="lg:col-span-7 space-y-2.5">
            {isSearching ? (
              <div className="p-10 rounded-xl bg-[#1a1f2b]/70 border border-[#272e3f] flex flex-col items-center justify-center gap-3 text-center">
                <Loader2 className="w-7 h-7 text-amber-400 animate-spin" />
                <div className="font-semibold text-slate-200">
                  Suche die besten Highlight-Momente…
                </div>
                <p className="text-[11px] text-slate-400 max-w-sm">
                  Ich werte Lautstärke-Spitzen, das Whisper-Transkript und OpenCV-Bewegung aus und
                  lasse Qwen 3.5 die stärksten Clips auswählen.
                </p>
              </div>
            ) : clips.length === 0 ? (
              <div className="p-10 rounded-xl bg-[#1a1f2b]/60 border border-dashed border-[#364059] flex flex-col items-center justify-center gap-3 text-center">
                <Clapperboard className="w-9 h-9 text-amber-400/80" />
                <div className="font-semibold text-slate-200">Noch keine Highlights ermittelt</div>
                <p className="text-[11px] text-slate-400 max-w-sm">
                  Klicke oben auf <strong>„Highlights per KI suchen“</strong>, um automatisch die
                  stärksten Szenen (≤ 60 Sek.) aus den behaltenen Bereichen vorzuschlagen.
                </p>
              </div>
            ) : (
              clips.map((clip) => {
                const dur = Math.max(0, clip.end - clip.start);
                const isPreviewing = previewingClipId === clip.id;
                return (
                  <div
                    key={clip.id}
                    className={`p-3 rounded-lg border transition-colors ${
                      clip.selected
                        ? 'bg-amber-500/10 border-amber-400/60'
                        : 'bg-[#1a1f2b] border-[#272e3f] hover:border-slate-500'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <button
                        type="button"
                        onClick={() => onToggleSelected(clip.id)}
                        className={`w-4 h-4 mt-0.5 rounded border flex items-center justify-center shrink-0 cursor-pointer ${
                          clip.selected
                            ? 'bg-amber-400 border-amber-300 text-slate-950'
                            : 'bg-[#0d0f14] border-slate-600'
                        }`}
                        title="Clip für Highlight-Video ein-/ausschließen"
                      >
                        {clip.selected && <Check className="w-3 h-3 stroke-[3]" />}
                      </button>

                      <div className="flex-1 min-w-0 space-y-1">
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <span className="font-semibold text-slate-100">{clip.title}</span>
                          <div className="flex items-center gap-1.5 font-mono text-[10px]">
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">
                              Score {Math.round(clip.score)}
                            </span>
                            <span className="px-1.5 py-0.5 rounded bg-[#0d0f14] text-slate-200 border border-[#2c3448]">
                              {dur.toFixed(1)}s
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-3 text-[10px] font-mono text-slate-400">
                          <button
                            type="button"
                            onClick={() => onSeekTimeline(clip.start)}
                            className="hover:text-sky-300 underline decoration-dotted cursor-pointer"
                          >
                            {formatTimecode(clip.start)} → {formatTimecode(clip.end)}
                          </button>
                          {clip.peakDb !== undefined && (
                            <span className="flex items-center gap-1">
                              <Volume2 className="w-3 h-3 text-amber-400" />
                              {clip.peakDb.toFixed(1)} dB
                            </span>
                          )}
                          {clip.motionScore !== undefined && clip.motionScore > 0 && (
                            <span className="flex items-center gap-1">
                              <Activity className="w-3 h-3 text-sky-400" />
                              Action {Math.round(clip.motionScore)}
                            </span>
                          )}
                        </div>

                        <p className="text-[11px] text-slate-300 leading-snug">{clip.reason}</p>
                        {clip.transcriptExcerpt && (
                          <div className="text-[10px] text-slate-400 italic bg-[#0d0f14]/80 px-2 py-1 rounded border border-[#272e3f]">
                            „{clip.transcriptExcerpt}“
                          </div>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => handlePreviewSingleClip(clip)}
                        disabled={!mediaUrl}
                        className={`h-7 px-2.5 rounded border text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer ${
                          isPreviewing
                            ? 'bg-emerald-600 border-emerald-400 text-white'
                            : 'bg-[#0d0f14] hover:bg-[#252b3b] border-[#2c3448] text-slate-200'
                        }`}
                      >
                        {isPreviewing ? (
                          <>
                            <Square className="w-3 h-3 fill-current" />
                            <span>Stop</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3 fill-current" />
                            <span>Vorschau</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Right Column (5 cols): Single Clip Player, Effects & Vertical Text */}
          <div className="lg:col-span-5 space-y-3.5">
            {/* Embedded Single-Clip Preview Player */}
            <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-slate-200">Einzel-Clip-Vorschau</span>
                <span className="font-mono text-slate-400 text-[10px]">
                  {activePreviewClip
                    ? `${formatTimecode(activePreviewClip.start)} → ${formatTimecode(activePreviewClip.end)}`
                    : 'Klicke auf „Vorschau“'}
                </span>
              </div>
              <div className="aspect-video bg-black rounded border border-[#272e3f] overflow-hidden flex items-center justify-center">
                {mediaUrl ? (
                  <video
                    ref={videoRef}
                    src={mediaUrl}
                    controls
                    playsInline
                    onTimeUpdate={(e) => {
                      const end = activeClipEndRef.current;
                      if (end !== null && e.currentTarget.currentTime >= end) {
                        e.currentTarget.pause();
                        activeClipEndRef.current = null;
                        setPreviewingClipId(null);
                      }
                    }}
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <span className="text-[11px] text-slate-500">Kein Video geladen</span>
                )}
              </div>
            </div>

            {/* Effects Toggles */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                Effekte &amp; Übergänge
              </div>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.smoothTransitions}
                  onChange={(e) => onUpdateConfig({ smoothTransitions: e.target.checked })}
                  className="accent-amber-400 cursor-pointer"
                />
                <span>Sanfte Übergänge (Fade)</span>
              </label>
              <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.shakeOnPeaks}
                  onChange={(e) => onUpdateConfig({ shakeOnPeaks: e.target.checked })}
                  className="accent-amber-400 cursor-pointer"
                />
                <span>Leichtes Rütteln bei lauten Spitzen</span>
              </label>
            </div>

            {/* Vertical 9:16 Editable Two-Line Overlay Text + Mini Mockup */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                <Smartphone className="w-3.5 h-3.5 text-sky-400" />
                <span>Hochformat-Text (9:16, 1080×1920)</span>
              </div>

              <div className="space-y-2">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Zeile 1</label>
                  <input
                    type="text"
                    value={cfg.verticalTextLine1}
                    onChange={(e) => onUpdateConfig({ verticalTextLine1: e.target.value })}
                    className="w-full h-7 px-2.5 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100 focus:border-sky-400 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Zeile 2</label>
                  <input
                    type="text"
                    value={cfg.verticalTextLine2}
                    onChange={(e) => onUpdateConfig({ verticalTextLine2: e.target.value })}
                    className="w-full h-7 px-2.5 rounded bg-[#0d0f14] border border-[#2c3448] text-sky-300 focus:border-sky-400 focus:outline-none"
                  />
                </div>
              </div>

              {/* Miniature 9:16 Layout Mockup */}
              <div className="flex items-center gap-3 pt-1">
                <div className="w-20 h-36 rounded-md border border-[#364059] bg-gradient-to-b from-slate-800 via-slate-700 to-slate-900 relative overflow-hidden shrink-0 flex flex-col items-center justify-center px-1">
                  <div className="absolute top-3 left-1 right-1 text-center leading-tight">
                    <div className="text-[5.5px] font-bold text-white drop-shadow truncate">
                      {cfg.verticalTextLine1 || ' '}
                    </div>
                    <div className="text-[6px] font-bold text-sky-400 drop-shadow truncate">
                      {cfg.verticalTextLine2 || ' '}
                    </div>
                  </div>
                  <div className="w-full h-11 bg-[#0d0f14] border-y border-white/25 flex items-center justify-center text-[6px] text-slate-300 font-mono">
                    16:9 Original
                  </div>
                  <div className="absolute bottom-1 text-[5px] text-slate-400">Blurred BG</div>
                </div>
                <p className="text-[10px] text-slate-400 leading-relaxed">
                  Kein Rangezoome: Das scharfe Originalvideo liegt mittig über dem stark
                  geblurrten Hintergrund, der zweizeilige Text steht oben zentriert.
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Footer: Format Choice + Live Progress + Preview / Standalone Export */}
        <div className="px-5 py-3 bg-[#171b26] border-t border-[#272e3f] flex flex-col gap-2.5 shrink-0">
          {isBusy && renderProgress && (
            <div className="px-3 py-2 rounded-lg bg-[#0f131c] border border-sky-500/30 space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-sky-200 font-medium truncate">
                  {renderProgress.message}
                  {renderProgress.speed ? ` · ${renderProgress.speed}` : ''}
                </span>
                <span className="text-slate-300 font-mono shrink-0">
                  {renderProgress.percent}%
                  {typeof renderProgress.etaSec === 'number' && renderProgress.etaSec > 0
                    ? ` · ~${renderProgress.etaSec}s`
                    : ''}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#1e2536] overflow-hidden">
                <div
                  className="h-full bg-sky-500 transition-all duration-200"
                  style={{ width: `${Math.max(3, Math.min(100, renderProgress.percent))}%` }}
                />
              </div>
            </div>
          )}

          {savedExportPath && !isBusy && (
            <div className="px-3 py-2 rounded-lg bg-emerald-500/12 border border-emerald-500/40 text-emerald-200 text-[11px] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                <span className="truncate">
                  Gespeichert unter: <strong className="font-mono">{savedExportPath}</strong>
                </span>
              </div>
              <button
                type="button"
                onClick={() => setSavedExportPath(null)}
                className="text-emerald-300 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-400">Format:</span>
              <div className="flex rounded-lg bg-[#0d0f14] border border-[#2c3448] p-0.5 text-[11px]">
                {(
                  [
                    { id: 'landscape', label: 'Querformat 16:9', Icon: Film },
                    { id: 'vertical', label: 'Hochformat 9:16', Icon: Smartphone },
                  ] as Array<{ id: HighlightFormat; label: string; Icon: typeof Film }>
                ).map(({ id, label, Icon }) => (
                  <button
                    key={id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => onUpdateConfig({ previewFormat: id })}
                    className={`px-2.5 py-1 rounded-md flex items-center gap-1.5 cursor-pointer transition-colors disabled:opacity-45 ${
                      cfg.previewFormat === id
                        ? 'bg-sky-600/30 text-sky-200 border border-sky-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    <Icon className="w-3 h-3" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <span
                className="text-[10px] text-slate-500 font-mono truncate max-w-[230px]"
                title={`Export-Zielordner: ${project.exportConfig.outputDir}`}
              >
                → {project.exportConfig.outputDir}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {isBusy ? (
                <button
                  type="button"
                  onClick={() => void handleCancelRender()}
                  className="h-9 px-3.5 rounded-lg bg-rose-600/20 hover:bg-rose-600/35 border border-rose-500/45 text-rose-200 font-medium flex items-center gap-1.5 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>Abbrechen</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 px-3.5 rounded-lg bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 cursor-pointer"
                >
                  Schließen
                </button>
              )}

              {lastPreviewFormat === cfg.previewFormat && !isBusy && (
                <button
                  type="button"
                  onClick={() => void handleSavePreviewToExport()}
                  title="Übernimmt die eben gerenderte Vorschau-Datei sofort (ohne Neurendering) in deinen Export-Ordner"
                  className="h-9 px-3.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOutput className="w-3.5 h-3.5" />
                  <span>Vorschau übernehmen</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleRenderAndWatch()}
                disabled={selectedClips.length === 0 || isBusy}
                className="h-9 px-3.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-45 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {isRenderingPreview ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>
                      Vorschau… {renderProgress ? `${renderProgress.percent}%` : ''}
                    </span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-current" />
                    <span>Vorschau anschauen</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => void handleExportStandalone()}
                disabled={selectedClips.length === 0 || isBusy}
                title="Rendert das Highlight-Video separat in voller 1080p-Qualität direkt in deinen Export-Ordner"
                className="h-9 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                {isExportingHighlight ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>
                      Export… {renderProgress ? `${renderProgress.percent}%` : ''}
                    </span>
                  </>
                ) : (
                  <>
                    <Download className="w-4 h-4" />
                    <span>Separat exportieren (1080p)</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
