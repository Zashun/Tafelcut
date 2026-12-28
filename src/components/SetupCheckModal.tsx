import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Download,
  HardDrive,
  Loader2,
  RefreshCw,
  Server,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import {
  MODEL_PROFILES,
  type CacheStats,
  type ModelProfileId,
  type ModelSelection,
  type OllamaPullProgressEvent,
  type PythonSetupProgressEvent,
  type SystemCheckResult,
} from '../types/project';
import { formatBytes } from '../utils/timelineMath';

interface SetupCheckModalProps {
  open: boolean;
  systemCheck: SystemCheckResult | null;
  checking: boolean;
  models: ModelSelection;
  pullProgress: OllamaPullProgressEvent | null;
  pythonSetupProgress: PythonSetupProgressEvent | null;
  pythonSetupLogs: string[];
  autoBackgroundProxyForMp4: boolean;
  cacheStats: CacheStats | null;
  cleaningCache: boolean;
  appVersion: string;
  checkingUpdate: boolean;
  updateCheckMessage: string | null;
  availableUpdateVersion: string | null;
  onCheckForUpdate: () => void;
  onInstallUpdate: () => void;
  onCleanupCache: (olderThanDays: number, removeAllInactive: boolean) => void;
  onToggleAutoProxyForMp4: (enabled: boolean) => void;
  onRefresh: () => void;
  onSetupPythonWorker: () => void;
  onOneClickSetupAll: () => void;
  onSelectProfile: (profile: ModelProfileId) => void;
  onUpdateCustomModels: (models: ModelSelection) => void;
  onPullModel: (model: string) => void;
  onClose: (markCompleted: boolean) => void;
}

export function SetupCheckModal({
  open,
  systemCheck,
  checking,
  models,
  pullProgress,
  pythonSetupProgress,
  pythonSetupLogs,
  autoBackgroundProxyForMp4,
  cacheStats,
  cleaningCache,
  appVersion,
  checkingUpdate,
  updateCheckMessage,
  availableUpdateVersion,
  onCheckForUpdate,
  onInstallUpdate,
  onCleanupCache,
  onToggleAutoProxyForMp4,
  onRefresh,
  onSetupPythonWorker,
  onOneClickSetupAll,
  onSelectProfile,
  onUpdateCustomModels,
  onPullModel,
  onClose,
}: SetupCheckModalProps) {
  const [dontShowAgain, setDontShowAgain] = useState(true);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [pythonSetupLogs]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pythonSetupProgress?.status !== 'running') {
        onClose(dontShowAgain);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, dontShowAgain, pythonSetupProgress?.status]);

  if (!open) return null;

  const isSettingUpPython = pythonSetupProgress?.status === 'running';
  const isPullingAny = Boolean(pullProgress && !pullProgress.done);
  const isBusy = isSettingUpPython || isPullingAny;

  const isModelInstalled = (name: string) => {
    if (!systemCheck) return false;
    const base = name.split(':')[0];
    return systemCheck.installedOllamaModels.some(
      (m) => m === name || m === `${name}:latest` || (m.startsWith(`${base}:`) && m === name)
    );
  };

  const isMultimodalSingle = models.textModel.trim() === models.visionModel.trim();
  const requiredOllamaModels = isMultimodalSingle
    ? [{ role: 'Text- & Bild-KI (Qwen 3.5)', name: models.textModel }]
    : [
        { role: 'Text-KI', name: models.textModel },
        { role: 'Bild-KI', name: models.visionModel },
      ];

  const needsPythonSetup =
    !systemCheck?.pythonAvailable || !systemCheck?.workerPackagesReady;
  const needsOllamaDownload = requiredOllamaModels.some((m) => !isModelInstalled(m.name));
  const allReady =
    Boolean(systemCheck?.ffmpegAvailable) &&
    Boolean(systemCheck?.ollamaReachable) &&
    !needsPythonSetup &&
    !needsOllamaDownload;

  const overallPercent = isSettingUpPython
    ? pythonSetupProgress.percent
    : isPullingAny && pullProgress
      ? pullProgress.percent
      : allReady
        ? 100
        : 0;

  const isInitialChecking = checking && systemCheck === null;
  const calmStatusText = isInitialChecking
    ? 'Prüfe vorhandene Komponenten (Ollama, FFmpeg, Python-Worker & Modell)…'
    : isSettingUpPython
      ? 'Alles wird vorbereitet – das kann beim ersten Mal ein paar Minuten dauern…'
      : isPullingAny
        ? `KI-Modell wird heruntergeladen (${pullProgress?.percent ?? 0}%)…`
        : pythonSetupProgress?.status === 'error'
          ? 'Bei der Einrichtung ist etwas schiefgelaufen. Schau kurz in die technischen Details.'
          : allReady
            ? 'Alles bereit! Du kannst direkt loslegen.'
            : 'Klicke einmal auf „Einrichten“, dann lade ich alles automatisch im Hintergrund.';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="setup-check-title"
    >
      <div className="w-full max-w-2xl max-h-[90vh] bg-[#13161e] border border-[#2c3448] rounded-xl shadow-2xl flex flex-col overflow-hidden text-xs">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#171b26] border-b border-[#272e3f] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
              <Server className="w-4 h-4 text-sky-400" />
            </div>
            <div>
              <h2 id="setup-check-title" className="text-sm font-bold text-slate-100">
                Einrichtung &amp; Einstellungen
              </h2>
              <p className="text-[11px] text-slate-400">
                Ollama startet automatisch lautlos im Hintergrund – kein Terminal nötig.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRefresh}
              disabled={checking || isBusy}
              className="h-8 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-45 border border-[#2c3448] text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checking ? 'animate-spin text-sky-400' : ''}`} />
              <span>Prüfen</span>
            </button>
            <button
              type="button"
              onClick={() => onClose(dontShowAgain)}
              className="p-1.5 rounded hover:bg-[#252b3b] text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Calm One-Click Silent Setup Hero */}
          <div
            className={`p-4 rounded-xl border space-y-3 ${
              allReady
                ? 'bg-emerald-500/10 border-emerald-500/35'
                : 'bg-sky-500/10 border-sky-500/35'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="space-y-1 flex-1 min-w-[200px]">
                <div className="font-semibold text-sm text-slate-100 flex items-center gap-2">
                  {allReady ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : isBusy || isInitialChecking ? (
                    <Loader2 className="w-4 h-4 text-sky-400 animate-spin shrink-0" />
                  ) : (
                    <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
                  )}
                  <span>
                    {isInitialChecking
                      ? 'System wird geprüft…'
                      : allReady
                        ? 'Alles ist einsatzbereit'
                        : 'Automatische Einrichtung'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">{calmStatusText}</p>
              </div>

              {!allReady && !isInitialChecking && (
                <button
                  type="button"
                  onClick={onOneClickSetupAll}
                  disabled={isBusy}
                  className="h-9 px-5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 shadow cursor-pointer shrink-0"
                >
                  {isBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>{isBusy ? 'Läuft…' : 'Einrichten'}</span>
                </button>
              )}
            </div>

            {(isBusy || allReady) && (
              <div className="h-2 bg-[#0d0f14] rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-300 ${
                    allReady ? 'bg-emerald-400' : 'bg-gradient-to-r from-sky-500 to-cyan-400'
                  }`}
                  style={{ width: `${Math.max(allReady ? 100 : 4, overallPercent)}%` }}
                />
              </div>
            )}

            {/* Simple 4-item plain status checklist */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11px]">
              <MiniCheck label="KI-Dienst (Ollama)" ok={Boolean(systemCheck?.ollamaReachable)} />
              <MiniCheck label="Video-Werkzeug" ok={Boolean(systemCheck?.ffmpegAvailable)} />
              <MiniCheck label="Analyse-Helfer" ok={!needsPythonSetup} />
              <MiniCheck label="KI-Modell" ok={!needsOllamaDownload} />
            </div>
          </div>

          {/* App Updates Card */}
          <div className="p-4 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="font-semibold text-slate-100 flex items-center gap-2">
                  <Download className="w-4 h-4 text-sky-400" />
                  <span>App-Updates</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-300">
                    v{appVersion}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Tafelcut prüft beim Start und alle 5 Minuten automatisch auf neue Versionen.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {availableUpdateVersion && (
                  <button
                    type="button"
                    onClick={onInstallUpdate}
                    className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>v{availableUpdateVersion} installieren</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCheckForUpdate}
                  disabled={checkingUpdate}
                  className="h-8 px-3 rounded-lg bg-[#0d0f14] hover:bg-[#252b3b] disabled:opacity-50 border border-[#2c3448] text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  {checkingUpdate ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5 text-sky-400" />
                  )}
                  <span>{checkingUpdate ? 'Prüfe…' : 'Nach Updates suchen'}</span>
                </button>
              </div>
            </div>
            {updateCheckMessage && (
              <div
                className={`text-[11px] px-2.5 py-1.5 rounded border ${
                  availableUpdateVersion
                    ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
                    : updateCheckMessage.toLowerCase().includes('fehler')
                      ? 'bg-rose-500/12 border-rose-500/35 text-rose-200'
                      : 'bg-[#0d0f14] border-[#272e3f] text-slate-300'
                }`}
              >
                {updateCheckMessage}
              </div>
            )}
          </div>

          {/* Model Profile Choice */}
          <div className="p-4 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-3">
            <span className="font-semibold text-slate-200 flex items-center gap-1.5">
              <Cpu className="w-4 h-4 text-sky-400" />
              KI-Profil (sicher bis 8 GB Grafikspeicher)
            </span>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => onSelectProfile('turbo')}
                className={`p-3 rounded-lg border text-left cursor-pointer ${
                  models.profile === 'turbo'
                    ? 'bg-sky-500/15 border-sky-400 text-slate-100'
                    : 'bg-[#0d0f14] border-[#272e3f] text-slate-300 hover:border-slate-500'
                }`}
              >
                <div className="font-semibold">Turbo (Schnell &amp; Schlank)</div>
                <div className="text-[11px] font-mono text-slate-400 mt-1">
                  {MODEL_PROFILES.turbo.whisperModel} · {MODEL_PROFILES.turbo.textModel}
                </div>
              </button>

              <button
                type="button"
                onClick={() => onSelectProfile('quality')}
                className={`p-3 rounded-lg border text-left cursor-pointer ${
                  models.profile === 'quality'
                    ? 'bg-purple-500/15 border-purple-400 text-slate-100'
                    : 'bg-[#0d0f14] border-[#272e3f] text-slate-300 hover:border-slate-500'
                }`}
              >
                <div className="font-semibold">Qualität (Max. Kontext)</div>
                <div className="text-[11px] font-mono text-slate-400 mt-1">
                  {MODEL_PROFILES.quality.whisperModel} · {MODEL_PROFILES.quality.textModel}
                </div>
              </button>
            </div>
          </div>

          {/* Proxy Background Rendering Setting */}
          <div className="p-4 rounded-lg bg-[#1a1f2b] border border-[#272e3f] flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <div className="font-semibold text-slate-100">
                Proxy automatisch im Hintergrund erstellen (auch für MP4 / MOV)
              </div>
              <p className="text-[11px] text-slate-400">
                Bei <code className="font-mono text-slate-300">.mkv</code> immer aktiv. Bei{' '}
                <code className="font-mono text-slate-300">.mp4/.mov</code> optional.
              </p>
            </div>
            <label className="inline-flex items-center gap-2 cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={autoBackgroundProxyForMp4}
                onChange={(e) => onToggleAutoProxyForMp4(e.target.checked)}
                className="w-4 h-4 accent-sky-500 rounded cursor-pointer"
              />
              <span className="text-slate-200 font-medium">
                {autoBackgroundProxyForMp4 ? 'Aktiv' : 'Aus'}
              </span>
            </label>
          </div>

          {/* Storage & Cache Cleanup */}
          <div className="p-4 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="font-semibold text-slate-100 flex items-center gap-1.5">
                <HardDrive className="w-4 h-4 text-sky-400" />
                <span>Cache-Verwaltung (Proxys, Wellenformen &amp; Transkripte)</span>
              </div>
              {cacheStats && (
                <span className="font-mono text-[11px] text-slate-300">
                  Gesamt: {formatBytes(cacheStats.totalBytes)} · Freigebbar:{' '}
                  <strong className="text-amber-300">{formatBytes(cacheStats.inactiveBytes)}</strong>
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              Löscht älteste ungenutzte Cache-Ordner zuerst. Das aktuell offene Projekt sowie
              heruntergeladene KI-Modelle werden <strong>niemals</strong> gelöscht.
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={cleaningCache || !cacheStats || cacheStats.inactiveFolderCount === 0}
                onClick={() => onCleanupCache(7, false)}
                className="h-7 px-3 rounded bg-[#0d0f14] hover:bg-[#252b3b] disabled:opacity-40 border border-[#2c3448] text-slate-200 flex items-center gap-1.5 cursor-pointer"
              >
                {cleaningCache ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : (
                  <Trash2 className="w-3 h-3 text-amber-400" />
                )}
                <span>Alten Cache leeren (&gt; 7 Tage)</span>
              </button>
              <button
                type="button"
                disabled={cleaningCache || !cacheStats || cacheStats.inactiveFolderCount === 0}
                onClick={() => onCleanupCache(0, true)}
                className="h-7 px-3 rounded bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-40 border border-rose-500/40 text-rose-200 flex items-center gap-1.5 cursor-pointer"
              >
                <Trash2 className="w-3 h-3" />
                <span>Alle inaktiven Caches leeren ({cacheStats?.inactiveFolderCount ?? 0})</span>
              </button>
            </div>
          </div>

          {/* Collapsible Technical Details (hidden by default for non-technical users) */}
          <div className="rounded-lg bg-[#1a1f2b] border border-[#272e3f] overflow-hidden">
            <button
              type="button"
              onClick={() => setShowTechDetails((v) => !v)}
              className="w-full px-4 py-2.5 flex items-center justify-between text-slate-300 hover:text-slate-100 hover:bg-[#222838] cursor-pointer"
            >
              <span className="font-medium">Technische Details</span>
              <ChevronDown
                className={`w-4 h-4 transition-transform ${showTechDetails ? 'rotate-180' : ''}`}
              />
            </button>

            {showTechDetails && (
              <div className="p-4 pt-2 border-t border-[#272e3f] space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <StatusCard
                    title="Ollama API"
                    ok={Boolean(systemCheck?.ollamaReachable)}
                    subtitle={
                      systemCheck?.ollamaReachable
                        ? `${systemCheck.ollamaUrl} · ${systemCheck.installedOllamaModels.length} Modelle`
                        : 'Nicht erreichbar unter localhost:11434'
                    }
                  />
                  <StatusCard
                    title="FFmpeg & NVENC"
                    ok={Boolean(systemCheck?.ffmpegAvailable)}
                    warn={Boolean(systemCheck?.ffmpegAvailable && !systemCheck?.nvencAvailable)}
                    subtitle={
                      systemCheck?.ffmpegAvailable
                        ? `${systemCheck.nvencEncoders.join(', ') || 'CPU-Fallback'}`
                        : 'FFmpeg fehlt'
                    }
                  />
                  <StatusCard
                    title="GPU & VRAM"
                    ok={Boolean(systemCheck?.gpuName)}
                    warn={!systemCheck?.gpuName}
                    subtitle={
                      systemCheck?.gpuName
                        ? `${systemCheck.gpuName} · ${systemCheck.gpuVramMb} MB`
                        : 'Keine NVIDIA-GPU erkannt'
                    }
                  />
                  <StatusCard
                    title="Python-Worker"
                    ok={!needsPythonSetup}
                    warn={Boolean(systemCheck?.pythonAvailable && !systemCheck?.workerPackagesReady)}
                    subtitle={
                      systemCheck?.pythonPath ||
                      systemCheck?.pythonError ||
                      '%APPDATA%\\Tafelcut\\python-worker\\.venv fehlt'
                    }
                  />
                </div>

                {/* Custom model inputs */}
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Whisper</label>
                    <select
                      value={models.whisperModel}
                      onChange={(e) =>
                        onUpdateCustomModels({
                          ...models,
                          profile: 'custom',
                          whisperModel: e.target.value,
                        })
                      }
                      className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                    >
                      <option value="small">small</option>
                      <option value="medium">medium</option>
                      <option value="large-v3-turbo">large-v3-turbo</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Text-LLM</label>
                    <input
                      type="text"
                      value={models.textModel}
                      onChange={(e) =>
                        onUpdateCustomModels({
                          ...models,
                          profile: 'custom',
                          textModel: e.target.value,
                        })
                      }
                      className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-400 mb-1">Vision-LLM</label>
                    <input
                      type="text"
                      value={models.visionModel}
                      onChange={(e) =>
                        onUpdateCustomModels({
                          ...models,
                          profile: 'custom',
                          visionModel: e.target.value,
                        })
                      }
                      className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={onSetupPythonWorker}
                    disabled={isBusy}
                    className="h-7 px-3 rounded bg-[#0d0f14] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 cursor-pointer"
                  >
                    Python-Worker reparieren
                  </button>
                  {requiredOllamaModels.map((item) => (
                    <button
                      key={item.name}
                      type="button"
                      disabled={!systemCheck?.ollamaReachable || isBusy}
                      onClick={() => onPullModel(item.name)}
                      className="h-7 px-3 rounded bg-[#0d0f14] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3 h-3" /> {item.name} laden
                    </button>
                  ))}
                </div>

                {pythonSetupLogs.length > 0 && (
                  <div
                    ref={logBoxRef}
                    className="max-h-36 overflow-y-auto rounded bg-[#090b0f] border border-[#272e3f] p-2 font-mono text-[10px] text-slate-300 space-y-0.5"
                  >
                    {pythonSetupLogs.slice(-100).map((line, i) => (
                      <div key={i} className="break-all">
                        {line}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[#171b26] border-t border-[#272e3f] flex items-center justify-between">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={(e) => setDontShowAgain(e.target.checked)}
              className="accent-sky-400"
            />
            <span>Beim nächsten Start nicht automatisch öffnen</span>
          </label>

          <button
            type="button"
            onClick={() => onClose(dontShowAgain)}
            className="h-8 px-5 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-semibold cursor-pointer"
          >
            In den Editor
          </button>
        </div>
      </div>
    </div>
  );
}

function MiniCheck({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="px-2 py-1.5 rounded bg-[#0d0f14] border border-[#272e3f] flex items-center gap-1.5">
      {ok ? (
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
      ) : (
        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
      )}
      <span className="truncate text-slate-200">{label}</span>
    </div>
  );
}

function StatusCard({
  title,
  ok,
  warn = false,
  subtitle,
}: {
  title: string;
  ok: boolean;
  warn?: boolean;
  subtitle: string;
}) {
  return (
    <div className="p-2.5 rounded-lg bg-[#0d0f14] border border-[#272e3f] flex items-start gap-2">
      {ok && !warn ? (
        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
      ) : warn ? (
        <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
      ) : (
        <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0 mt-0.5" />
      )}
      <div className="min-w-0">
        <div className="font-semibold text-slate-100">{title}</div>
        <div className="text-[10px] text-slate-400 mt-0.5 break-words leading-snug">{subtitle}</div>
      </div>
    </div>
  );
}
