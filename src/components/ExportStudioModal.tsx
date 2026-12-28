import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  FileCode2,
  Film,
  FolderOpen,
  HardDrive,
  Loader2,
  Sparkles,
  Square,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AudioHandlingMode,
  ContainerFormat,
  EpisodeSplit,
  ExportConfig,
  ExportProgressEvent,
  ProjectState,
  RateControlMode,
  SizeEstimateResult,
  VideoCodecId,
} from '../types/project';
import {
  computeAiEpisodeSplits,
  estimateExportSize,
  exportNleProjectFiles,
  pickOutputFolderDialog,
} from '../services/tauriBridge';
import {
  computeBalancedEpisodeSplits,
  computeEpisodes,
  computeKeepIntervals,
  formatBytes,
  formatDurationHuman,
  formatTimecode,
} from '../utils/timelineMath';

interface ExportStudioModalProps {
  open: boolean;
  project: ProjectState;
  exportProgress: ExportProgressEvent | null;
  onClose: () => void;
  onUpdateExportConfig: (patch: Partial<ExportConfig>) => void;
  onReplaceEpisodeSplits: (splits: EpisodeSplit[]) => void;
  onSeekToSplit: (timeSec: number, splitId: string) => void;
  onOpenHighlights: () => void;
  onStartExport: () => void;
  onCancelExport: () => void;
  onShowToast: (msg: string) => void;
}

export function ExportStudioModal({
  open,
  project,
  exportProgress,
  onClose,
  onUpdateExportConfig,
  onReplaceEpisodeSplits,
  onSeekToSplit,
  onOpenHighlights,
  onStartExport,
  onCancelExport,
  onShowToast,
}: ExportStudioModalProps) {
  const cfg = project.exportConfig;
  const [sizeEstimate, setSizeEstimate] = useState<SizeEstimateResult | null>(null);
  const [isProbingSize, setIsProbingSize] = useState(false);
  const [isSplittingAi, setIsSplittingAi] = useState(false);

  const totalNetSec = useMemo(
    () =>
      computeKeepIntervals(project.durationSec, project.cuts, project.redZones).reduce(
        (s, k) => s + (k.end - k.start),
        0
      ),
    [project.cuts, project.durationSec, project.redZones]
  );

  const splitMode = cfg.episodeSplitMode || 'by_count';
  const desiredCount = Math.max(1, cfg.desiredEpisodeCount || 2);
  const effectiveEpCount =
    splitMode === 'by_count'
      ? desiredCount
      : Math.max(1, Math.ceil(totalNetSec / Math.max(60, cfg.targetEpisodeMin * 60)));
  const dynamicNetPerEpSec = totalNetSec / effectiveEpCount;

  const episodes = useMemo(
    () =>
      computeEpisodes(
        project.durationSec,
        project.cuts,
        project.redZones,
        project.episodeSplits,
        project.name,
        cfg.filenameTemplate,
        cfg.container,
        cfg.mode
      ),
    [
      cfg.container,
      cfg.filenameTemplate,
      cfg.mode,
      project.cuts,
      project.durationSec,
      project.episodeSplits,
      project.name,
      project.redZones,
    ]
  );

  // Immediately update balanced episode splits live when user adjusts count or target net duration
  const applyLiveBalancedSplits = (
    nextMode: 'by_count' | 'by_duration',
    nextCount: number,
    nextTargetMin: number
  ) => {
    const nextSplits = computeBalancedEpisodeSplits(
      project.durationSec,
      project.cuts,
      project.redZones,
      nextMode,
      nextCount,
      nextTargetMin
    );
    onReplaceEpisodeSplits(nextSplits);
  };

  // Instant size recalculation whenever settings or cuts/episodes change
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    estimateExportSize(project, cfg, false)
      .then((res) => {
        if (!cancelled) setSizeEstimate(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, project, cfg]);

  // Escape key closes modal when not actively exporting
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && exportProgress?.status !== 'running') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, exportProgress?.status]);

  if (!open) return null;

  const isExporting = exportProgress?.status === 'running';
  const selectedHighlights = (project.highlights ?? []).filter((h) => h.selected);
  const selectedHighlightSec = selectedHighlights.reduce(
    (s, h) => s + Math.max(0, h.end - h.start),
    0
  );
  const safeProjectFileBase =
    project.name
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'Tafelcut_Projekt';
  const exportHlLand = Boolean(cfg.exportHighlightLandscape) && selectedHighlights.length > 0;
  const exportHlVert = Boolean(cfg.exportHighlightVertical) && selectedHighlights.length > 0;
  const totalOutputFileCount =
    episodes.length + (exportHlLand ? 1 : 0) + (exportHlVert ? 1 : 0);

  const applyPreset = (preset: ExportConfig['preset']) => {
    if (preset === 'hevc_max_quality') {
      onUpdateExportConfig({
        preset,
        videoCodec: 'hevc_nvenc',
        container: 'mp4',
        rateControl: 'cqp',
        cqpValue: 23,
        audioHandling: 'keep_all',
      });
    } else if (preset === 'capcut_desktop') {
      onUpdateExportConfig({
        preset,
        videoCodec: 'h264_nvenc',
        container: 'mp4',
        rateControl: 'cqp',
        cqpValue: 20,
        audioHandling:
          cfg.audioHandling === 'separate_wavs' ? 'separate_wavs' : 'stereo_mixdown',
      });
    } else if (preset === 'stream_copy') {
      onUpdateExportConfig({
        preset,
        videoCodec: 'copy',
        container: 'mkv',
        audioHandling: 'keep_all',
      });
    } else {
      onUpdateExportConfig({ preset: 'custom' });
    }
  };

  const handleRunAiSplits = async () => {
    setIsSplittingAi(true);
    try {
      const nextSplits = await computeAiEpisodeSplits(
        project,
        splitMode,
        desiredCount,
        cfg.targetEpisodeMin,
        cfg.episodeToleranceMin
      );
      onReplaceEpisodeSplits(nextSplits);
      onShowToast(`${nextSplits.length + 1} gleichmäßige KI-Folgen berechnet`);
    } catch (err) {
      onShowToast(`Folgen-Splitting fehlgeschlagen: ${String(err)}`);
    } finally {
      setIsSplittingAi(false);
    }
  };

  const handleRunCqpProbe = async () => {
    setIsProbingSize(true);
    try {
      const res = await estimateExportSize(project, cfg, true);
      setSizeEstimate(res);
      onShowToast('3×2s CQP-Stichprobenmessung abgeschlossen');
    } catch (err) {
      onShowToast(`Stichprobe fehlgeschlagen: ${String(err)}`);
    } finally {
      setIsProbingSize(false);
    }
  };

  const handleBrowseFolder = async () => {
    const folder = await pickOutputFolderDialog(cfg.outputDir);
    if (folder) {
      onUpdateExportConfig({ outputDir: folder });
    }
  };

  const handleExportNle = async (format: 'fcpxml' | 'edl') => {
    try {
      const out = await exportNleProjectFiles(project, cfg.outputDir, format);
      onShowToast(`${format.toUpperCase()} exportiert: ${out}`);
    } catch (err) {
      onShowToast(`NLE-Export fehlgeschlagen: ${String(err)}`);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-studio-title"
    >
      <div className="w-full max-w-5xl max-h-[90vh] bg-[#13161e] border border-[#2c3448] rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#171b26] border-b border-[#272e3f] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center">
              <Download className="w-4 h-4 text-emerald-400" />
            </div>
            <div>
              <h2 id="export-studio-title" className="text-sm font-bold text-slate-100">
                Export-Studio
              </h2>
              <p className="text-[11px] text-slate-400">
                NVENC Hardware-Encoding, kontextbasiertes Folgen-Splitting &amp; Live-Größenschätzung
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isExporting}
            className="p-1.5 rounded-lg hover:bg-[#252b3b] text-slate-400 hover:text-slate-100 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 text-xs">
          {/* Left Column (7 cols): Mode, Presets, Encoder */}
          <div className="lg:col-span-7 space-y-4">
            {/* 1. Export Mode & Episode Splitting */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                1. Export-Modus &amp; Folgen-Splitting
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => onUpdateExportConfig({ mode: 'single' })}
                  className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                    cfg.mode === 'single'
                      ? 'bg-sky-500/15 border-sky-400 text-slate-100'
                      : 'bg-[#0d0f14] border-[#272e3f] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div className="font-semibold flex items-center gap-1.5">
                    <Film className="w-3.5 h-3.5 text-sky-400" />
                    Ein großes Gesamtvideo
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    Alle behaltenen Szenen in einer Datei
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => onUpdateExportConfig({ mode: 'episodes' })}
                  className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                    cfg.mode === 'episodes'
                      ? 'bg-purple-500/15 border-purple-400 text-slate-100'
                      : 'bg-[#0d0f14] border-[#272e3f] text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <div className="font-semibold flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                    In mehrere Folgen aufteilen
                  </div>
                  <div className="text-[10px] text-slate-400 mt-0.5">
                    KI sucht organische Enden ({episodes.length} Folgen)
                  </div>
                </button>
              </div>

              {cfg.mode === 'episodes' && (
                <div className="pt-2 border-t border-[#272e3f] space-y-3">
                  {/* Split Sub-Mode Toggle */}
                  <div className="flex rounded-lg bg-[#0d0f14] p-0.5 border border-[#272e3f] text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateExportConfig({ episodeSplitMode: 'by_count' });
                        applyLiveBalancedSplits('by_count', desiredCount, cfg.targetEpisodeMin);
                      }}
                      className={`flex-1 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                        splitMode === 'by_count'
                          ? 'bg-purple-600/30 text-purple-100 border border-purple-500/50'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Nach Folgen-Anzahl
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateExportConfig({ episodeSplitMode: 'by_duration' });
                        applyLiveBalancedSplits('by_duration', desiredCount, cfg.targetEpisodeMin);
                      }}
                      className={`flex-1 py-1.5 rounded-md font-medium transition-colors cursor-pointer ${
                        splitMode === 'by_duration'
                          ? 'bg-purple-600/30 text-purple-100 border border-purple-500/50'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Nach Ziel-Dauer (Netto)
                    </button>
                  </div>

                  {splitMode === 'by_count' ? (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-slate-300">Gewünschte Folgen-Anzahl</span>
                        <span className="font-mono font-semibold text-purple-300">
                          {desiredCount} {desiredCount === 1 ? 'Folge' : 'Folgen'} · ca.{' '}
                          {formatDurationHuman(dynamicNetPerEpSec)} netto/Folge
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <input
                          type="range"
                          min={2}
                          max={12}
                          step={1}
                          value={Math.min(12, Math.max(2, desiredCount))}
                          onChange={(e) => {
                            const val = Math.max(1, Number(e.target.value));
                            onUpdateExportConfig({ desiredEpisodeCount: val });
                            applyLiveBalancedSplits('by_count', val, cfg.targetEpisodeMin);
                          }}
                          className="flex-1 accent-purple-400 cursor-pointer"
                        />
                        <input
                          type="number"
                          min={1}
                          max={24}
                          value={desiredCount}
                          onChange={(e) => {
                            const val = Math.max(1, Math.min(24, Number(e.target.value) || 1));
                            onUpdateExportConfig({ desiredEpisodeCount: val });
                            applyLiveBalancedSplits('by_count', val, cfg.targetEpisodeMin);
                          }}
                          className="w-16 h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100 text-center"
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">
                            Ziel-Dauer netto (Min.)
                          </label>
                          <input
                            type="number"
                            min={3}
                            max={180}
                            value={cfg.targetEpisodeMin}
                            onChange={(e) => {
                              const val = Math.max(3, Number(e.target.value) || 15);
                              onUpdateExportConfig({ targetEpisodeMin: val });
                              applyLiveBalancedSplits('by_duration', desiredCount, val);
                            }}
                            className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">
                            Toleranz (± Min.)
                          </label>
                          <input
                            type="number"
                            min={1}
                            max={30}
                            value={cfg.episodeToleranceMin}
                            onChange={(e) =>
                              onUpdateExportConfig({
                                episodeToleranceMin: Math.max(1, Number(e.target.value)),
                              })
                            }
                            className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                          />
                        </div>
                      </div>
                      <div className="text-[11px] text-purple-200/90">
                        Gleichmäßig verteilt auf Basis von{' '}
                        <span className="font-mono font-semibold">
                          {formatDurationHuman(totalNetSec)}
                        </span>{' '}
                        Netto → <span className="font-semibold">{effectiveEpCount} Folgen</span> à
                        ca.{' '}
                        <span className="font-mono font-semibold">
                          {formatDurationHuman(dynamicNetPerEpSec)}
                        </span>{' '}
                        (keine Mini-Restfolge).
                      </div>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleRunAiSplits}
                      disabled={isSplittingAi}
                      className="h-8 px-3.5 rounded bg-purple-600 hover:bg-purple-500 disabled:opacity-50 text-white font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {isSplittingAi ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Wand2 className="w-3.5 h-3.5" />
                      )}
                      <span>Organische Trennpunkte per KI verfeinern</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Target Workflow Presets */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                2. Ziel-Workflow &amp; Ein-Klick-Presets
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => applyPreset('hevc_max_quality')}
                  className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                    cfg.preset === 'hevc_max_quality'
                      ? 'bg-emerald-500/15 border-emerald-400 text-slate-100'
                      : 'bg-[#0d0f14] border-[#272e3f] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[11px]">Max. Qualität</span>
                    <span className="text-[9px] px-1 rounded bg-emerald-500/20 text-emerald-300">
                      Standard
                    </span>
                  </div>
                  <div className="text-[10px] text-slate-400 mt-1">
                    H.265 / HEVC NVENC · 8-Bit · CQP 23 · CapCut-kompatibel
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => applyPreset('capcut_desktop')}
                  className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                    cfg.preset === 'capcut_desktop'
                      ? 'bg-sky-500/15 border-sky-400 text-slate-100'
                      : 'bg-[#0d0f14] border-[#272e3f] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="font-semibold text-[11px]">Optimiert für CapCut</div>
                  <div className="text-[10px] text-slate-400 mt-1">
                    8-Bit H.264 NVENC (.mp4) · 100 % ruckelfrei + Audio-Wahl
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => applyPreset('stream_copy')}
                  className={`p-2.5 rounded-lg border text-left transition-colors cursor-pointer ${
                    cfg.preset === 'stream_copy'
                      ? 'bg-amber-500/15 border-amber-400 text-slate-100'
                      : 'bg-[#0d0f14] border-[#272e3f] text-slate-300 hover:border-slate-500'
                  }`}
                >
                  <div className="font-semibold text-[11px]">Stream-Copy</div>
                  <div className="text-[10px] text-slate-400 mt-1">
                    Verlustfrei &amp; superschnell an Keyframes
                  </div>
                </button>
              </div>

              {/* CapCut Audio Special Choice */}
              {cfg.preset === 'capcut_desktop' && (
                <div className="p-2.5 rounded bg-sky-500/10 border border-sky-500/30 space-y-1.5">
                  <div className="text-[11px] font-semibold text-sky-200">
                    CapCut-Audio-Modus (CapCut trennt Multi-Track-MP4s oft nicht sauber)
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
                      <input
                        type="radio"
                        name="capcut-audio"
                        checked={cfg.audioHandling === 'stereo_mixdown'}
                        onChange={() => onUpdateExportConfig({ audioHandling: 'stereo_mixdown' })}
                        className="accent-sky-400"
                      />
                      <span>Sauberer Stereo-Mix (AAC 320 kbps)</span>
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer text-slate-200">
                      <input
                        type="radio"
                        name="capcut-audio"
                        checked={cfg.audioHandling === 'separate_wavs'}
                        onChange={() => onUpdateExportConfig({ audioHandling: 'separate_wavs' })}
                        className="accent-sky-400"
                      />
                      <span>Synchronisierte Einzel-WAVs pro Folge mit ausgeben</span>
                    </label>
                  </div>
                </div>
              )}
            </div>

            {/* 3. Advanced Encoder Options */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-sky-400" />
                3. Erweiterte Encoder-Optionen
              </div>

              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Video-Codec</label>
                  <select
                    value={cfg.videoCodec}
                    onChange={(e) =>
                      onUpdateExportConfig({
                        preset: 'custom',
                        videoCodec: e.target.value as VideoCodecId,
                      })
                    }
                    className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100"
                  >
                    <option value="hevc_nvenc">H.265 / HEVC (NVENC)</option>
                    <option value="h264_nvenc">H.264 (NVENC)</option>
                    <option value="av1_nvenc">AV1 (NVENC)</option>
                    <option value="copy">Stream-Copy (Verlustfrei)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Container</label>
                  <select
                    value={cfg.container}
                    onChange={(e) =>
                      onUpdateExportConfig({
                        preset: 'custom',
                        container: e.target.value as ContainerFormat,
                      })
                    }
                    className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100"
                  >
                    <option value="mp4">.mp4</option>
                    <option value="mkv">.mkv</option>
                    <option value="mov">.mov</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Audio-Handling</label>
                  <select
                    value={cfg.audioHandling}
                    onChange={(e) =>
                      onUpdateExportConfig({
                        audioHandling: e.target.value as AudioHandlingMode,
                      })
                    }
                    className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100"
                  >
                    <option value="keep_all">Alle Spuren behalten (Resolve)</option>
                    <option value="stereo_mixdown">Stereo-Mixdown (AAC 320 kbps)</option>
                    <option value="separate_wavs">Separate WAV-Spuren</option>
                  </select>
                </div>
              </div>

              {project.audioTracks.length > 1 && (
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">
                    Export-Audiospur (optional, Standard: alle nicht-doppelten Spuren)
                  </label>
                  <select
                    value={cfg.exportAudioTrackIndex ?? ''}
                    onChange={(e) =>
                      onUpdateExportConfig({
                        exportAudioTrackIndex:
                          e.target.value === '' ? null : Number(e.target.value),
                      })
                    }
                    className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100"
                  >
                    <option value="">Alle eindeutigen Originalspuren</option>
                    {project.audioTracks.map((t) => (
                      <option key={t.index} value={t.index}>
                        Spur {t.index + 1}: {t.title || `Audio ${t.index + 1}`} (
                        {t.averageDb.toFixed(1)} dB)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {cfg.videoCodec !== 'copy' && (
                <div className="pt-2 border-t border-[#272e3f] space-y-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-slate-400 mr-1">Rate-Control:</span>
                    {(['cqp', 'vbr', 'cbr'] as RateControlMode[]).map((rc) => (
                      <button
                        key={rc}
                        type="button"
                        onClick={() =>
                          onUpdateExportConfig({ preset: 'custom', rateControl: rc })
                        }
                        className={`px-2.5 py-1 rounded text-[11px] font-mono uppercase border cursor-pointer ${
                          cfg.rateControl === rc
                            ? 'bg-sky-500/20 border-sky-400 text-sky-200'
                            : 'bg-[#0d0f14] border-[#272e3f] text-slate-400'
                        }`}
                      >
                        {rc}
                      </button>
                    ))}
                  </div>

                  {cfg.rateControl === 'cqp' ? (
                    <div>
                      <div className="flex justify-between mb-1">
                        <span className="text-slate-300">
                          CQP-Qualitätsstufe (niedriger = höhere Qualität)
                        </span>
                        <span className="font-mono font-semibold text-sky-300">
                          CQP {cfg.cqpValue}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={16}
                        max={30}
                        step={1}
                        value={cfg.cqpValue}
                        onChange={(e) =>
                          onUpdateExportConfig({
                            preset: 'custom',
                            cqpValue: Number(e.target.value),
                          })
                        }
                        className="w-full accent-sky-400 cursor-pointer"
                      />
                    </div>
                  ) : cfg.rateControl === 'vbr' ? (
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] text-slate-400 mb-1">
                          Ziel-Bitrate (Mbit/s)
                        </label>
                        <input
                          type="number"
                          min={2}
                          max={120}
                          value={cfg.targetBitrateMbps}
                          onChange={(e) =>
                            onUpdateExportConfig({
                              targetBitrateMbps: Math.max(2, Number(e.target.value)),
                            })
                          }
                          className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] text-slate-400 mb-1">
                          Max-Bitrate (Mbit/s)
                        </label>
                        <input
                          type="number"
                          min={2}
                          max={160}
                          value={cfg.maxBitrateMbps}
                          onChange={(e) =>
                            onUpdateExportConfig({
                              maxBitrateMbps: Math.max(2, Number(e.target.value)),
                            })
                          }
                          className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                        />
                      </div>
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[10px] text-slate-400 mb-1">
                        Konstante Bitrate (Mbit/s)
                      </label>
                      <input
                        type="number"
                        min={2}
                        max={120}
                        value={cfg.targetBitrateMbps}
                        onChange={(e) =>
                          onUpdateExportConfig({
                            targetBitrateMbps: Math.max(2, Number(e.target.value)),
                          })
                        }
                        className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                      />
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 4. Destination & NLE Export */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                4. Zielordner, Dateiname &amp; DaVinci Resolve NLE-Export
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={cfg.outputDir}
                  onChange={(e) => onUpdateExportConfig({ outputDir: e.target.value })}
                  className="flex-1 h-8 px-2.5 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-[11px] text-slate-200"
                />
                <button
                  type="button"
                  onClick={handleBrowseFolder}
                  className="h-8 px-3 rounded bg-[#252b3b] hover:bg-[#31394f] border border-[#364059] text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-sky-400" />
                  <span>Ordner</span>
                </button>
              </div>

              <div>
                <label className="block text-[10px] text-slate-400 mb-1">
                  Dateinamen-Vorlage (Platzhalter: {'{Projekt}'}, {'{01}'})
                </label>
                <input
                  type="text"
                  value={cfg.filenameTemplate}
                  onChange={(e) => onUpdateExportConfig({ filenameTemplate: e.target.value })}
                  className="w-full h-8 px-2.5 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-[11px] text-slate-200"
                />
              </div>

              <div className="pt-1 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cfg.alsoExportFcpxml}
                      onChange={(e) =>
                        onUpdateExportConfig({ alsoExportFcpxml: e.target.checked })
                      }
                      className="accent-sky-400"
                    />
                    <span>FCPXML mit exportieren</span>
                  </label>
                  <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cfg.alsoExportEdl}
                      onChange={(e) => onUpdateExportConfig({ alsoExportEdl: e.target.checked })}
                      className="accent-sky-400"
                    />
                    <span>EDL mit exportieren</span>
                  </label>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleExportNle('fcpxml')}
                    className="h-7 px-2.5 rounded bg-[#0d0f14] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <FileCode2 className="w-3 h-3 text-amber-400" /> FCPXML
                  </button>
                  <button
                    type="button"
                    onClick={() => handleExportNle('edl')}
                    className="h-7 px-2.5 rounded bg-[#0d0f14] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <FileCode2 className="w-3 h-3 text-sky-400" /> EDL
                  </button>
                </div>
              </div>
            </div>

            {/* 5. Optional Highlight Video Export */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-amber-500/35 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>5. Highlight-Video mitexportieren (optional)</span>
                </div>
                <button
                  type="button"
                  onClick={onOpenHighlights}
                  className="h-6 px-2.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-[10px] font-medium text-amber-200 cursor-pointer"
                >
                  Highlights bearbeiten…
                </button>
              </div>

              {selectedHighlights.length === 0 ? (
                <p className="text-[11px] text-slate-400">
                  Noch keine Highlights ausgewählt. Klicke auf{' '}
                  <strong className="text-amber-200">„Highlights bearbeiten…“</strong>, um Clips
                  (≤ 60 Sek.) auszuwählen.
                </p>
              ) : (
                <div className="text-[11px] text-slate-300">
                  <span className="font-mono font-semibold text-amber-300">
                    {selectedHighlights.length} Clips ({selectedHighlightSec.toFixed(0)}s)
                  </span>{' '}
                  bereit für den Export (16:9 &amp; 9:16 ohne Rangezoome mit Blur-Hintergrund).
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(cfg.exportHighlightLandscape)}
                    onChange={(e) =>
                      onUpdateExportConfig({ exportHighlightLandscape: e.target.checked })
                    }
                    className="accent-amber-400 cursor-pointer"
                  />
                  <span>Highlight-Video Querformat (16:9) mitexportieren</span>
                </label>
                <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(cfg.exportHighlightVertical)}
                    onChange={(e) =>
                      onUpdateExportConfig({ exportHighlightVertical: e.target.checked })
                    }
                    className="accent-amber-400 cursor-pointer"
                  />
                  <span>Highlight-Video Hochformat (9:16) mitexportieren</span>
                </label>
              </div>
            </div>
          </div>

          {/* Right Column (5 cols): Episode Preview List & Live Size Estimation */}
          <div className="lg:col-span-5 space-y-4">
            {/* Live Size Estimate Box */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-emerald-500/35 space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1.5">
                  <HardDrive className="w-3.5 h-3.5" />
                  <span>Live-Dateigrößen-Schätzung</span>
                </div>
                {cfg.rateControl === 'cqp' && cfg.videoCodec !== 'copy' && (
                  <button
                    type="button"
                    onClick={handleRunCqpProbe}
                    disabled={isProbingSize}
                    className="px-2 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 text-[10px] font-medium flex items-center gap-1 cursor-pointer"
                  >
                    {isProbingSize && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>3×2s CQP-Stichprobe</span>
                  </button>
                )}
              </div>

              <div className="p-3 rounded-md bg-[#0d0f14] border border-[#272e3f] flex items-baseline justify-between">
                <div>
                  <div className="text-[10px] text-slate-400 uppercase">Geschätzte Gesamtgröße</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">
                    {sizeEstimate?.method === 'cqp_probe_samples'
                      ? 'Gemessen via FFmpeg 3×2s Stichproben'
                      : sizeEstimate?.method === 'exact_bitrate'
                        ? 'Exakt aus Bitrate berechnet'
                        : `Schätzung (~${Math.round((sizeEstimate?.estimatedVideoKbps ?? 9000) / 1000)} Mbit/s Video)`}
                  </div>
                </div>
                <div className="font-mono text-lg font-bold text-emerald-400">
                  {sizeEstimate ? formatBytes(sizeEstimate.totalBytes) : '—'}
                </div>
              </div>

              {sizeEstimate?.sampleDetails && (
                <div className="text-[10px] text-emerald-300/90 flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                  <span>{sizeEstimate.sampleDetails}</span>
                </div>
              )}
            </div>

            {/* Episode / Output List */}
            <div className="p-3.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                  Ausgabedateien ({totalOutputFileCount})
                </span>
                <span className="text-[10px] text-slate-400">Klick zum Prüfen</span>
              </div>

              <div className="space-y-2 max-h-[340px] overflow-y-auto pr-1">
                {episodes.map((ep) => {
                  const epEst = sizeEstimate?.episodes.find((e) => e.episodeIndex === ep.index);
                  return (
                    <div
                      key={ep.index}
                      onClick={() => {
                        if (ep.splitId) {
                          onSeekToSplit(ep.originalEnd, ep.splitId);
                        }
                      }}
                      className="p-2.5 rounded-md bg-[#0d0f14] border border-[#272e3f] hover:border-purple-500/40 space-y-1 cursor-pointer transition-colors"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100 truncate">{ep.title}</span>
                        <span className="font-mono text-emerald-400 font-semibold shrink-0">
                          {epEst ? formatBytes(epEst.estimatedBytes) : '—'}
                        </span>
                      </div>
                      <div className="text-[10px] font-mono text-sky-300 truncate">
                        {ep.filename}
                      </div>
                      <div className="flex items-center justify-between text-[10px] text-slate-400">
                        <span>
                          {formatTimecode(ep.originalStart)} → {formatTimecode(ep.originalEnd)}
                        </span>
                        <span className="font-mono text-slate-200">
                          Netto: {formatDurationHuman(ep.netDurationSec)} ({ep.cutCount} Schnitte)
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 italic leading-snug">
                        {ep.reason}
                      </div>
                    </div>
                  );
                })}

                {exportHlLand && (
                  <div className="p-2.5 rounded-md bg-amber-500/10 border border-amber-500/40 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-amber-200">Highlight-Video (16:9)</span>
                      <span className="font-mono text-[10px] text-amber-300">
                        {selectedHighlightSec.toFixed(0)}s
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-sky-300 truncate">
                      {safeProjectFileBase}_Highlights_16x9.{cfg.container}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {selectedHighlights.length} ausgewählte Highlight-Clips (Querformat)
                    </div>
                  </div>
                )}

                {exportHlVert && (
                  <div className="p-2.5 rounded-md bg-sky-500/10 border border-sky-500/40 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sky-200">Highlight-Video (9:16)</span>
                      <span className="font-mono text-[10px] text-sky-300">
                        {selectedHighlightSec.toFixed(0)}s
                      </span>
                    </div>
                    <div className="text-[10px] font-mono text-sky-300 truncate">
                      {safeProjectFileBase}_Highlights_9x16.{cfg.container}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      1080×1920 Blur-Hintergrund + Original mittig + 2-Zeilen-Text
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer + Export Progress */}
        <div className="px-5 py-3 bg-[#171b26] border-t border-[#272e3f] flex items-center justify-between gap-4 shrink-0">
          <div className="flex-1 min-w-0">
            {exportProgress && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] text-slate-300">
                  <span className="truncate">
                    [{exportProgress.currentEpisode}/{exportProgress.totalEpisodes}]{' '}
                    {exportProgress.message}
                  </span>
                  <span className="font-mono ml-2">
                    {exportProgress.percent}% {exportProgress.speed ? `(${exportProgress.speed})` : ''}
                  </span>
                </div>
                <div className="h-1.5 bg-[#0d0f14] rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all duration-200 ${
                      exportProgress.status === 'error'
                        ? 'bg-rose-500'
                        : exportProgress.status === 'completed'
                          ? 'bg-emerald-400'
                          : 'bg-sky-400'
                    }`}
                    style={{ width: `${exportProgress.percent}%` }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              disabled={isExporting}
              className="h-9 px-4 rounded-lg bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-xs text-slate-200 disabled:opacity-40 cursor-pointer"
            >
              Schließen
            </button>

            {isExporting ? (
              <button
                type="button"
                onClick={onCancelExport}
                className="h-9 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Abbrechen</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onStartExport}
                className="h-9 px-5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white flex items-center gap-1.5 shadow-lg shadow-emerald-950/50 cursor-pointer"
              >
                <Download className="w-4 h-4" />
                <span>
                  Export starten ({totalOutputFileCount}{' '}
                  {totalOutputFileCount === 1 ? 'Datei' : 'Dateien'})
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
