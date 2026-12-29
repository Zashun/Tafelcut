import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  Cpu,
  Download,
  Film,
  FolderOpen,
  HelpCircle,
  ListChecks,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  Save,
  Scissors,
  ShieldAlert,
  Sparkles,
  Square,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ActivityLogItem,
  AnalysisProgressEvent,
  MediaLoadProgressEvent,
  ModelProfileId,
  ModelSelection,
  ProjectState,
  ProxyProgressEvent,
  SystemCheckResult,
} from '../types/project';
import type { ProjectStats } from '../utils/timelineMath';
import { formatDurationHuman } from '../utils/timelineMath';

interface TopBarProps {
  project: ProjectState | null;
  activeModels: ModelSelection;
  stats: ProjectStats;
  isDirty: boolean;
  mediaLoadProgress: MediaLoadProgressEvent | null;
  proxyProgress: ProxyProgressEvent | null;
  analysisProgress: AnalysisProgressEvent | null;
  analysisStartedAtMs: number | null;
  stageStartedAtMs: number | null;
  activityLog: ActivityLogItem[];
  systemCheck: SystemCheckResult | null;
  onOpenVideo: () => void;
  onOpenProject: () => void;
  onSaveProject: () => void;
  onRenameProject: (name: string) => void;
  onProfileChange: (profile: ModelProfileId) => void;
  onStartAnalysis: () => void;
  onRecutOnly: () => void;
  canRecut: boolean;
  onCancelAnalysis: () => void;
  onCancelProxy: () => void;
  onOpenSetupCheck: () => void;
  onOpenTour: () => void;
  onOpenReview: () => void;
  onOpenHighlights: () => void;
  onOpenExport: () => void;
  availableUpdateVersion?: string | null;
  onShowUpdate?: () => void;
}

function fmtShortClock(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${String(m % 60).padStart(2, '0')}m`;
  }
  if (m > 0) return `${m}m ${String(r).padStart(2, '0')}s`;
  return `${r}s`;
}

export function TopBar({
  project,
  activeModels,
  stats,
  isDirty,
  mediaLoadProgress,
  proxyProgress,
  analysisProgress,
  analysisStartedAtMs,
  stageStartedAtMs,
  activityLog,
  systemCheck,
  onOpenVideo,
  onOpenProject,
  onSaveProject,
  onRenameProject,
  onProfileChange,
  onStartAnalysis,
  onRecutOnly,
  canRecut,
  onCancelAnalysis,
  onCancelProxy,
  onOpenSetupCheck,
  onOpenTour,
  onOpenReview,
  onOpenHighlights,
  onOpenExport,
  availableUpdateVersion,
  onShowUpdate,
}: TopBarProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [editingName, setEditingName] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [nowMs, setNowMs] = useState(Date.now());
  const etaSyncRef = useRef<{ receivedAtMs: number; stepEta: number | null; totalEta: number | null }>({
    receivedAtMs: 0,
    stepEta: null,
    totalEta: null,
  });

  const isAnalyzing = analysisProgress?.status === 'running';
  const isLoadingMedia = mediaLoadProgress?.status === 'running';

  // Sync smooth countdown anchor whenever Python sends a fresh EMA-based ETA
  useEffect(() => {
    if (!isAnalyzing) {
      etaSyncRef.current = { receivedAtMs: 0, stepEta: null, totalEta: null };
      return;
    }
    const nextStep =
      typeof analysisProgress?.etaSec === 'number' ? analysisProgress.etaSec : undefined;
    const nextTotal =
      typeof analysisProgress?.totalEtaSec === 'number'
        ? analysisProgress.totalEtaSec
        : undefined;
    if (nextStep !== undefined || nextTotal !== undefined) {
      etaSyncRef.current = {
        receivedAtMs: Date.now(),
        stepEta: nextStep ?? etaSyncRef.current.stepEta,
        totalEta: nextTotal ?? nextStep ?? etaSyncRef.current.totalEta,
      };
    }
  }, [isAnalyzing, analysisProgress?.etaSec, analysisProgress?.totalEtaSec, analysisProgress?.stage]);

  useEffect(() => {
    if (!isAnalyzing) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isAnalyzing]);

  useEffect(() => {
    if (!isAnalyzing) setPopoverOpen(false);
  }, [isAnalyzing]);

  const elapsedSec = analysisStartedAtMs ? Math.max(0, (nowMs - analysisStartedAtMs) / 1000) : 0;
  const stageElapsedSec = stageStartedAtMs ? Math.max(0, (nowMs - stageStartedAtMs) / 1000) : 0;
  const sinceSyncSec =
    etaSyncRef.current.receivedAtMs > 0
      ? Math.max(0, (nowMs - etaSyncRef.current.receivedAtMs) / 1000)
      : 0;
  const stepEtaSec =
    etaSyncRef.current.stepEta !== null
      ? Math.max(0, Math.round(etaSyncRef.current.stepEta - sinceSyncSec))
      : null;
  const estimatedTotalEtaSec =
    etaSyncRef.current.totalEta !== null
      ? Math.max(0, Math.round(etaSyncRef.current.totalEta - sinceSyncSec))
      : stepEtaSec;

  const systemHealthy =
    systemCheck !== null &&
    systemCheck.ollamaReachable &&
    systemCheck.ffmpegAvailable &&
    systemCheck.pythonAvailable &&
    systemCheck.workerPackagesReady;

  return (
    <header className="h-13 shrink-0 bg-[#13161e] border-b border-[#272e3f] px-3 flex items-center justify-between gap-2 select-none relative z-30">
      {/* Left: Brand & Project Actions */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-2 pr-2 border-r border-[#272e3f]">
          <div className="w-7 h-7 rounded-md bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center shadow-sm shadow-sky-900/40">
            <Scissors className="w-4 h-4 text-white" />
          </div>
          <div className="leading-tight hidden sm:block">
            <div className="text-xs font-bold tracking-wide text-slate-100 flex items-center gap-1.5">
              TAFELCUT <span className="text-[10px] px-1 py-0.2 rounded bg-sky-500/20 text-sky-300 font-mono">v0.9.5</span>
            </div>
            <div className="text-[10px] text-slate-400 flex items-center gap-1 max-w-[200px]">
              {project ? (
                editingName ? (
                  <input
                    type="text"
                    autoFocus
                    value={draftName}
                    onChange={(e) => setDraftName(e.target.value)}
                    onBlur={() => {
                      if (draftName.trim()) onRenameProject(draftName.trim());
                      setEditingName(false);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        if (draftName.trim()) onRenameProject(draftName.trim());
                        setEditingName(false);
                      } else if (e.key === 'Escape') {
                        setEditingName(false);
                      }
                    }}
                    className="h-4 px-1 rounded bg-[#0d0f14] border border-sky-400 text-[10px] text-slate-100 w-36 focus:outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setDraftName(project.name);
                      setEditingName(true);
                    }}
                    title="Projekt umbenennen (wird automatisch gespeichert)"
                    className="flex items-center gap-1 truncate hover:text-sky-300 transition-colors cursor-pointer group"
                  >
                    <span className="truncate">{project.name}</span>
                    <Pencil className="w-2.5 h-2.5 opacity-55 group-hover:opacity-100 shrink-0" />
                    {isDirty ? (
                      <span className="text-amber-400 shrink-0" title="Autosave ausstehend">
                        ●
                      </span>
                    ) : (
                      <span className="text-emerald-400 shrink-0" title="Automatisch gespeichert">
                        ✓
                      </span>
                    )}
                  </button>
                )
              ) : (
                'Kein Video geladen'
              )}
            </div>
          </div>
        </div>

        <button
          type="button"
          data-tour="open-video"
          onClick={onOpenVideo}
          disabled={isLoadingMedia || isAnalyzing}
          title="Neue Let’s-Play-Aufnahme (MP4/MKV) laden"
          className="h-8 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-45 border border-[#2c3448] text-xs text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Film className="w-3.5 h-3.5 text-sky-400" />
          <span className="hidden md:inline">Video</span>
        </button>

        <button
          type="button"
          onClick={onOpenProject}
          disabled={isLoadingMedia || isAnalyzing}
          title="Projekt (.tafelcut) öffnen"
          className="h-8 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-45 border border-[#2c3448] text-xs text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <FolderOpen className="w-3.5 h-3.5 text-slate-300" />
          <span className="hidden lg:inline">Öffnen</span>
        </button>

        <button
          type="button"
          onClick={onSaveProject}
          disabled={!project}
          title="Projekt speichern (Strg+S)"
          className="h-8 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-40 border border-[#2c3448] text-xs text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Save className="w-3.5 h-3.5 text-emerald-400" />
          <span className="hidden lg:inline">Speichern</span>
        </button>
      </div>

      {/* Center: Model Profile + Transparent Analysis Progress */}
      <div className="flex items-center gap-2 relative">
        {!isAnalyzing && (
          <div className="flex items-center bg-[#0d0f14] border border-[#272e3f] rounded-md p-0.5">
            <Cpu className="w-3.5 h-3.5 text-slate-400 mx-1.5 shrink-0" />
            <select
              aria-label="KI-Modell-Profil"
              value={activeModels.profile}
              onChange={(e) => onProfileChange(e.target.value as ModelProfileId)}
              className="bg-transparent text-xs text-slate-200 pr-2 py-1 focus:outline-none cursor-pointer"
            >
              <option value="turbo" className="bg-[#13161e]">
                Turbo (small / qwen3.5:4b)
              </option>
              <option value="quality" className="bg-[#13161e]">
                Qualität (large-v3-turbo / qwen3.5:9b)
              </option>
              <option value="custom" className="bg-[#13161e]">
                Benutzerdefiniert (≤ 8 GB VRAM)
              </option>
            </select>
          </div>
        )}

        {/* Subtle Background Proxy Status Badge */}
        {proxyProgress?.status === 'running' && (
          <div
            title={`${proxyProgress.message}${proxyProgress.speed ? ` (${proxyProgress.speed})` : ''}`}
            className="h-8 px-2.5 rounded bg-[#1a1f2b] border border-cyan-500/35 text-[11px] text-cyan-200 flex items-center gap-1.5"
          >
            <Loader2 className="w-3 h-3 text-cyan-400 animate-spin shrink-0" />
            <span className="font-mono whitespace-nowrap">
              Proxy {proxyProgress.percent}%
              {proxyProgress.speed ? ` · ${proxyProgress.speed}` : ''}
            </span>
            <button
              type="button"
              onClick={onCancelProxy}
              title="Hintergrund-Proxy abbrechen"
              className="text-slate-400 hover:text-rose-300 ml-0.5 cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        )}

        {availableUpdateVersion && onShowUpdate && (
          <button
            type="button"
            onClick={onShowUpdate}
            title={`Update auf Tafelcut v${availableUpdateVersion} installieren`}
            className="h-8 px-2.5 rounded bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/50 text-[11px] font-semibold text-emerald-200 flex items-center gap-1.5 transition-colors cursor-pointer animate-pulse"
          >
            <Download className="w-3.5 h-3.5 text-emerald-300" />
            <span>Update v{availableUpdateVersion}</span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenTour}
          title="Interaktive Kurztour durch alle Funktionen starten"
          className="h-8 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-xs text-slate-300 hover:text-sky-200 flex items-center gap-1 transition-colors cursor-pointer"
        >
          <HelpCircle className="w-3.5 h-3.5 text-sky-400" />
          <span className="hidden 2xl:inline">Tour</span>
        </button>

        <button
          type="button"
          onClick={onOpenSetupCheck}
          title="Einstellungen, System-Check & KI-Modelle"
          className="h-8 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-xs text-slate-200 flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <span
            className={`w-2 h-2 rounded-full ${
              systemCheck === null
                ? 'bg-slate-500'
                : systemHealthy
                  ? 'bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.7)]'
                  : 'bg-amber-400'
            }`}
          />
          <Wrench className="w-3.5 h-3.5 text-slate-300" />
          <span className="hidden xl:inline">System</span>
        </button>

        {!isAnalyzing ? (
          <div data-tour="ai-analysis" className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={onStartAnalysis}
              disabled={!project || isLoadingMedia}
              className="h-8 px-3 rounded bg-sky-600 hover:bg-sky-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1.5 shadow-sm shadow-sky-900/50 transition-colors cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>KI-Analyse</span>
            </button>
            <button
              type="button"
              onClick={onRecutOnly}
              disabled={!canRecut || isLoadingMedia}
              title={
                canRecut
                  ? 'Mit aktuellem Spiel-Setting, Regeln & eigenem Kontext neu schneiden (ohne Whisper neu auszuführen)'
                  : 'Erst nach der ersten KI-Analyse verfügbar'
              }
              className="h-8 px-2.5 rounded bg-amber-600/20 hover:bg-amber-600/35 disabled:opacity-35 disabled:hover:bg-amber-600/20 border border-amber-500/45 text-xs font-medium text-amber-200 flex items-center gap-1.5 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Neu schneiden</span>
            </button>
          </div>
        ) : (
          <div className="flex items-center gap-2 bg-[#1a1f2b] border border-sky-500/50 rounded-md px-2.5 h-9 shadow-md">
            <button
              type="button"
              onClick={() => setPopoverOpen((o) => !o)}
              className="flex items-center gap-2.5 text-left cursor-pointer"
              title="Details & KI-Tagebuch anzeigen"
            >
              <Loader2 className="w-3.5 h-3.5 text-sky-400 animate-spin shrink-0" />
              <div className="min-w-[230px] max-w-[340px]">
                <div className="flex items-center justify-between gap-2 text-[10px] text-slate-200 leading-none mb-1">
                  <span className="font-semibold whitespace-nowrap">
                    Schritt {analysisProgress.stage}/{analysisProgress.totalStages}:{' '}
                    {analysisProgress.stageName}
                  </span>
                  <span className="font-mono text-sky-300 shrink-0">
                    {analysisProgress.percent}%
                    {estimatedTotalEtaSec !== null ? ` · ETA ${fmtShortClock(estimatedTotalEtaSec)}` : ''}
                  </span>
                </div>
                <div className="h-1.5 bg-[#0d0f14] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all duration-300"
                    style={{ width: `${Math.max(2, analysisProgress.percent)}%` }}
                  />
                </div>
              </div>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform ${
                  popoverOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            <button
              type="button"
              onClick={onCancelAnalysis}
              title="Analyse abbrechen"
              className="text-rose-400 hover:text-rose-300 p-1 rounded hover:bg-rose-500/10 cursor-pointer"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>

            {/* Transparent Progress Popover */}
            {popoverOpen && (
              <div className="absolute top-11 left-0 right-0 min-w-[380px] bg-[#13161e] border border-[#2c3448] rounded-xl shadow-2xl p-4 space-y-3 z-50 text-xs">
                <div className="flex items-center justify-between border-b border-[#272e3f] pb-2">
                  <span className="font-semibold text-slate-100">
                    Schritt {analysisProgress.stage} von {analysisProgress.totalStages}:{' '}
                    {analysisProgress.stageName}
                  </span>
                  <span className="font-mono text-sky-300 font-bold">
                    {analysisProgress.percent}%
                  </span>
                </div>

                <p className="text-[11px] text-slate-300 leading-relaxed">
                  {analysisProgress.message}
                </p>

                <div className="grid grid-cols-2 gap-2 text-[11px] bg-[#0d0f14] p-2.5 rounded-lg border border-[#272e3f]">
                  <div>
                    <div className="text-slate-400 text-[10px]">Verstrichen (Gesamt)</div>
                    <div className="font-mono text-slate-100">{fmtShortClock(elapsedSec)}</div>
                  </div>
                  <div>
                    <div className="text-slate-400 text-[10px]">Restzeit (Gesamt-ETA)</div>
                    <div className="font-mono text-sky-300">
                      {estimatedTotalEtaSec !== null ? `ca. ${fmtShortClock(estimatedTotalEtaSec)}` : 'berechne…'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-400 text-[10px]">Dieser Schritt läuft</div>
                    <div className="font-mono text-slate-100">{fmtShortClock(stageElapsedSec)}</div>
                  </div>
                  <div>
                    <div className="text-slate-400 text-[10px]">Restzeit (Schritt-ETA)</div>
                    <div className="font-mono text-emerald-300">
                      {stepEtaSec !== null ? `ca. ${fmtShortClock(stepEtaSec)}` : 'läuft…'}
                    </div>
                  </div>
                </div>

                {analysisProgress.stagePercent !== undefined && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[10px] text-slate-400">
                      <span>Aktueller Schritt</span>
                      <span className="font-mono">{analysisProgress.stagePercent}%</span>
                    </div>
                    <div className="h-1.5 bg-[#0d0f14] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 transition-all duration-300"
                        style={{ width: `${analysisProgress.stagePercent}%` }}
                      />
                    </div>
                  </div>
                )}

                {activityLog.length > 0 && (
                  <div className="space-y-1 pt-1 border-t border-[#272e3f]">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                      Letzte Einträge im KI-Tagebuch
                    </div>
                    <div className="space-y-1 max-h-32 overflow-y-auto pr-1">
                      {activityLog.slice(-4).map((item) => (
                        <div key={item.id} className="text-[11px] text-slate-300 flex gap-2">
                          <span className="font-mono text-[10px] text-slate-500 shrink-0">
                            {item.timestamp}
                          </span>
                          <span>{item.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right: Live Statistics & Export */}
      <div className="flex items-center gap-3">
        {project ? (
          <div className="hidden xl:flex items-center gap-3 px-3 py-1 rounded-md bg-[#0d0f14] border border-[#272e3f] text-[11px]">
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">Original:</span>
              <span className="font-mono text-slate-200">
                {formatDurationHuman(stats.originalDurationSec)}
              </span>
            </div>
            <span className="text-slate-600">|</span>
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">Netto:</span>
              <span className="font-mono font-semibold text-sky-300">
                {formatDurationHuman(stats.netDurationSec)}
              </span>
            </div>
            <span className="text-slate-600">|</span>
            <div className="flex items-center gap-1.5">
              <Activity className="w-3 h-3 text-emerald-400" />
              <span className="text-slate-400">Gespart:</span>
              <span className="font-mono font-semibold text-emerald-400">
                {formatDurationHuman(stats.savedDurationSec)} ({stats.savedPercent.toFixed(1)}%)
              </span>
            </div>
            <span className="text-slate-600">|</span>
            <div className="flex items-center gap-1.5">
              <span className="font-mono text-rose-400">{stats.activeCutCount}</span>
              <span className="text-slate-400">Schnitte</span>
              <span className="text-slate-600">&amp;</span>
              <ShieldAlert className="w-3 h-3 text-emerald-400" />
              <span className="font-mono text-emerald-400">{stats.redZoneCount}</span>
              <span className="text-slate-400">Red Zones</span>
            </div>
          </div>
        ) : (
          <div className="hidden xl:flex items-center px-3 py-1 rounded-md bg-[#0d0f14] border border-[#272e3f] text-[11px] text-slate-400">
            Bereit · Videodatei per Drag &amp; Drop laden
          </div>
        )}

        <button
          type="button"
          data-tour="review-cuts"
          onClick={onOpenReview}
          disabled={!project || project.cuts.length === 0 || isLoadingMedia}
          title="Schnitt-Prüf-Modus öffnen (schnell alle Off-Topics & unsicheren Schnitte prüfen)"
          className="h-8 px-3 rounded bg-sky-500/15 hover:bg-sky-500/25 disabled:opacity-40 border border-sky-500/40 text-xs font-semibold text-sky-200 flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <ListChecks className="w-3.5 h-3.5 text-sky-400" />
          <span>Prüfen</span>
          {(project?.cuts.filter((c) => c.enabled && !c.reviewed && c.category !== 'pause').length ??
            0) > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-sky-400 text-slate-950 font-mono text-[10px] font-bold">
              {
                project?.cuts.filter((c) => c.enabled && !c.reviewed && c.category !== 'pause')
                  .length
              }
            </span>
          )}
        </button>

        <button
          type="button"
          data-tour="highlights-btn"
          onClick={onOpenHighlights}
          disabled={!project || isLoadingMedia}
          title="Automatisches Highlight-Video (Quer- & Hochformat, ≤ 60s)"
          className="h-8 px-3 rounded bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-40 border border-amber-500/40 text-xs font-semibold text-amber-200 flex items-center gap-1.5 transition-colors cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
          <span>Highlights</span>
          {(project?.highlights?.filter((h) => h.selected).length ?? 0) > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-slate-950 font-mono text-[10px] font-bold">
              {project?.highlights?.filter((h) => h.selected).length}
            </span>
          )}
        </button>

        <button
          type="button"
          data-tour="export-btn"
          onClick={onOpenExport}
          disabled={!project || isLoadingMedia}
          className="h-8 px-3.5 rounded bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-xs font-semibold text-white flex items-center gap-1.5 shadow-sm shadow-emerald-950/60 transition-colors cursor-pointer"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export-Studio</span>
        </button>
      </div>
    </header>
  );
}
