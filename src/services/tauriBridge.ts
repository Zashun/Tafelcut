import {
  DEFAULT_EXPORT_CONFIG,
  MODEL_PROFILES,
  type AnalysisConfig,
  type AnalysisProgressEvent,
  type AppSettings,
  type AudioTrackInfo,
  type CacheCleanupResult,
  type CacheStats,
  type EpisodeSplit,
  type EpisodeSplitMode,
  type ExportConfig,
  type ExportProgressEvent,
  type HighlightClip,
  type HighlightFormat,
  type HighlightPreviewState,
  type MediaLoadProgressEvent,
  type OllamaPullProgressEvent,
  type ProjectState,
  type ProxyProgressEvent,
  type PythonSetupProgressEvent,
  type SizeEstimateResult,
  type SystemCheckResult,
} from '../types/project';
import {
  buildEdl,
  buildFcpxml,
  computeEpisodes,
  estimateSizesClientSide,
} from '../utils/timelineMath';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

export async function toMediaSrc(filePath: string | null): Promise<string | null> {
  if (!filePath) return null;
  if (!isTauriRuntime()) return null;
  const { convertFileSrc } = await import('@tauri-apps/api/core');
  return convertFileSrc(filePath);
}

const STORAGE_SETTINGS_KEY = 'tafelcut_v2_settings';
const STORAGE_PROJECT_KEY = 'tafelcut_v2_last_project';

export async function checkSystem(): Promise<SystemCheckResult> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<SystemCheckResult>('check_system');
  }

  return {
    ollamaReachable: false,
    ollamaUrl: 'http://localhost:11434',
    installedOllamaModels: [],
    ffmpegAvailable: false,
    ffmpegVersion: null,
    nvencAvailable: false,
    nvencEncoders: [],
    gpuName: null,
    gpuVramMb: null,
    vramSafeLimitMb: 8192,
    pythonAvailable: false,
    pythonPath: null,
    pythonError: 'Browser-Modus aktiv – bitte als Tauri Desktop-App starten.',
    workerScriptAvailable: false,
    workerPackagesReady: false,
    missingPythonPackages: [],
  };
}

export async function setupPythonWorker(): Promise<SystemCheckResult> {
  if (!isTauriRuntime()) {
    throw new Error('Die automatische Python-Worker-Einrichtung ist nur in der Desktop-App verfügbar.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<SystemCheckResult>('setup_python_worker');
}

export async function pullOllamaModel(
  model: string,
  onProgress?: (ev: OllamaPullProgressEvent) => void
): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('pull_ollama_model', { model });
    return;
  }

  onProgress?.({
    model,
    status: 'Nur in der Desktop-App verfügbar',
    completedBytes: 0,
    totalBytes: 1,
    percent: 0,
    done: true,
    error: 'Ollama Pull benötigt die Desktop-App.',
  });
}

export async function loadAppSettings(): Promise<AppSettings> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<AppSettings>('load_app_settings');
  }

  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (raw) return JSON.parse(raw) as AppSettings;
  } catch {
    // ignore
  }
  return {
    firstRunCompleted: false,
    preferredModels: { ...MODEL_PROFILES.turbo },
    defaultOutputDir: DEFAULT_EXPORT_CONFIG.outputDir,
    autoBackgroundProxyForMp4: false,
    trackPresets: {},
  };
}

export async function saveAppSettings(settings: AppSettings): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('save_app_settings', { settings });
    return;
  }
  try {
    localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

export async function openVideoFileDialog(): Promise<string | null> {
  if (!isTauriRuntime()) {
    throw new Error('Dateiauswahl für lokale Videos benötigt die Tauri Desktop-App.');
  }
  const { open } = await import('@tauri-apps/plugin-dialog');
  const selected = await open({
    multiple: false,
    title: 'Let’s-Play-Aufnahme auswählen',
    filters: [{ name: 'Video-Dateien', extensions: ['mp4', 'mkv', 'mov', 'avi', 'ts', 'webm'] }],
  });
  return typeof selected === 'string' ? selected : null;
}

export async function pickOutputFolderDialog(defaultPath?: string): Promise<string | null> {
  if (isTauriRuntime()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath: defaultPath || undefined,
      title: 'Export-Zielordner wählen',
    });
    return typeof selected === 'string' ? selected : null;
  }
  return defaultPath || 'C:\\Videos\\Tafelcut_Exports';
}

export async function loadProjectFromPath(path: string): Promise<ProjectState> {
  if (!isTauriRuntime()) {
    throw new Error('Projektdateien können nur in der Desktop-App geladen werden.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<ProjectState>('load_project', { path });
}

export async function getProjectsDir(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<string>('get_projects_dir');
  } catch {
    return null;
  }
}

export async function autosaveProject(project: ProjectState): Promise<string | null> {
  if (!isTauriRuntime()) {
    try {
      localStorage.setItem(STORAGE_PROJECT_KEY, JSON.stringify(project));
    } catch {
      // ignore
    }
    return project.projectFilePath;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('autosave_project', { project });
}

export async function getCacheStats(
  currentProjectId: string | null,
  currentVideoPath: string | null
): Promise<CacheStats | null> {
  if (!isTauriRuntime()) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<CacheStats>('get_cache_stats', {
    currentProjectId,
    currentVideoPath,
  });
}

export async function cleanupOldCache(
  currentProjectId: string | null,
  currentVideoPath: string | null,
  olderThanDays = 7,
  removeAllInactive = false
): Promise<CacheCleanupResult> {
  if (!isTauriRuntime()) {
    return { removedFolders: 0, freedBytes: 0, remainingBytes: 0 };
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<CacheCleanupResult>('cleanup_old_cache', {
    currentProjectId,
    currentVideoPath,
    olderThanDays,
    removeAllInactive,
  });
}

export async function openProjectFileDialog(): Promise<ProjectState | null> {
  if (isTauriRuntime()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const projectsDir = await getProjectsDir();
    const selected = await open({
      multiple: false,
      defaultPath: projectsDir || undefined,
      title: 'Tafelcut-Projekt (.tafelcut) laden',
      filters: [{ name: 'Tafelcut Projekt', extensions: ['tafelcut', 'json'] }],
    });
    if (typeof selected !== 'string') return null;
    return loadProjectFromPath(selected);
  }

  try {
    const raw = localStorage.getItem(STORAGE_PROJECT_KEY);
    if (raw) return JSON.parse(raw) as ProjectState;
  } catch {
    // ignore
  }
  return null;
}

export async function saveProjectFile(project: ProjectState): Promise<string | null> {
  if (isTauriRuntime()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const { invoke } = await import('@tauri-apps/api/core');
    let targetPath = project.projectFilePath;
    if (!targetPath) {
      const safeName = project.name.replace(/[\\/:*?"<>|]+/g, '_') || 'projekt';
      const projectsDir = await getProjectsDir();
      targetPath = await save({
        title: 'Projekt speichern (.tafelcut)',
        defaultPath: projectsDir ? `${projectsDir}\\${safeName}.tafelcut` : `${safeName}.tafelcut`,
        filters: [{ name: 'Tafelcut Projekt', extensions: ['tafelcut'] }],
      });
    }
    if (!targetPath) return null;
    const updated: ProjectState = {
      ...project,
      projectFilePath: targetPath,
      updatedAt: new Date().toISOString(),
    };
    await invoke('save_project', { path: targetPath, project: updated });
    return targetPath;
  }

  const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
  try {
    localStorage.setItem(STORAGE_PROJECT_KEY, JSON.stringify(project));
  } catch {
    // ignore
  }
  triggerBrowserDownload(blob, `${project.name.replace(/\s+/g, '_')}.tafelcut`);
  return `${project.name}.tafelcut`;
}

export async function inspectNewVideo(videoPath: string): Promise<ProjectState> {
  if (!isTauriRuntime()) {
    throw new Error('Videodatei-Inspektion & NVENC-Proxy benötigen die Tauri Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<ProjectState>('create_project_from_video', { videoPath });
}

export async function cancelMediaLoad(): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('cancel_media_load');
  }
}

export async function confirmAppExit(): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('confirm_app_exit');
  } else {
    window.close();
  }
}

export async function listenAppCloseRequested(cb: () => void): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen('app-close-requested', () => cb());
}

export async function startBackgroundProxy(
  projectId: string,
  videoPath: string,
  durationSec: number
): Promise<void> {
  if (!isTauriRuntime()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('start_background_proxy', { projectId, videoPath, durationSec });
}

export async function cancelBackgroundProxy(): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('cancel_background_proxy');
  }
}

export async function listenProxyProgress(
  handler: (ev: ProxyProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<ProxyProgressEvent>('proxy-progress', (e) => handler(e.payload));
}

export async function startAnalysis(project: ProjectState): Promise<void> {
  if (!isTauriRuntime()) {
    throw new Error('Die KI-Analyse benötigt die Tauri Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('start_analysis', { project });
}

export async function cancelAnalysis(): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('cancel_analysis');
  }
}

export async function inspectAudioTracksVad(
  project: ProjectState
): Promise<AudioTrackInfo[]> {
  if (!isTauriRuntime()) return project.audioTracks;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<AudioTrackInfo[]>('inspect_audio_tracks_vad', { project });
}

export async function renderTrackPreview(
  videoPath: string,
  streamIndex: number,
  startSec = -1
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Audio-Vorschau benötigt die Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('render_track_preview', { videoPath, streamIndex, startSec });
}

export async function computeAiEpisodeSplits(
  project: ProjectState,
  splitMode: EpisodeSplitMode,
  desiredCount: number,
  targetMin: number,
  toleranceMin: number
): Promise<EpisodeSplit[]> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<EpisodeSplit[]>('compute_episode_splits', {
      project,
      splitMode,
      desiredCount,
      targetMin,
      toleranceMin,
    });
  }
  throw new Error('KI-Folgen-Splitting benötigt die Desktop-App.');
}

export async function findHighlights(project: ProjectState): Promise<HighlightClip[]> {
  if (!isTauriRuntime()) {
    throw new Error('KI-Highlight-Erkennung benötigt die Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<HighlightClip[]>('find_highlights', { project });
}

export async function renderHighlightPreview(
  project: ProjectState,
  format: HighlightFormat
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Highlight-Vorschau-Rendering benötigt die Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('render_highlight_preview', { project, format });
}

export async function openHighlightPreviewWindow(
  videoPath: string,
  format: HighlightFormat,
  title: string
): Promise<void> {
  if (!isTauriRuntime()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_highlight_preview_window', { videoPath, format, title });
}

export async function getHighlightPreviewState(): Promise<HighlightPreviewState | null> {
  if (!isTauriRuntime()) return null;
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<HighlightPreviewState | null>('get_highlight_preview_state');
}

export async function listenHighlightPreviewUpdated(
  handler: (ev: HighlightPreviewState) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<HighlightPreviewState>('highlight-preview-updated', (e) => handler(e.payload));
}

export async function estimateExportSize(
  project: ProjectState,
  exportConfig: ExportConfig,
  runCqpProbe: boolean
): Promise<SizeEstimateResult> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<SizeEstimateResult>('estimate_export_size', {
      project,
      exportConfig,
      runCqpProbe,
    });
  }

  const episodes = computeEpisodes(
    project.durationSec,
    project.cuts,
    project.redZones,
    project.episodeSplits,
    project.name,
    exportConfig.filenameTemplate,
    exportConfig.container,
    exportConfig.mode
  );
  return estimateSizesClientSide(
    episodes,
    exportConfig,
    project.videoBitrateKbps,
    project.audioTracks.length
  );
}

export async function startExport(
  project: ProjectState,
  exportConfig: ExportConfig
): Promise<string[]> {
  if (!isTauriRuntime()) {
    throw new Error('FFmpeg-Export benötigt die Tauri Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string[]>('start_export', { project, exportConfig });
}

export async function cancelExport(): Promise<void> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('cancel_export');
  }
}

export async function exportNleProjectFiles(
  project: ProjectState,
  outputDir: string,
  format: 'fcpxml' | 'edl'
): Promise<string> {
  if (isTauriRuntime()) {
    const { invoke } = await import('@tauri-apps/api/core');
    return invoke<string>('export_nle_project', { project, outputDir, format });
  }

  const content = format === 'fcpxml' ? buildFcpxml(project) : buildEdl(project);
  const ext = format === 'fcpxml' ? 'fcpxml' : 'edl';
  const fileName = `${project.name.replace(/\s+/g, '_')}_Vorschnitt.${ext}`;
  triggerBrowserDownload(new Blob([content], { type: 'text/plain;charset=utf-8' }), fileName);
  return fileName;
}

export async function listenMediaLoadProgress(
  handler: (ev: MediaLoadProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<MediaLoadProgressEvent>('media-load-progress', (e) => handler(e.payload));
}

export async function listenPythonSetupProgress(
  handler: (ev: PythonSetupProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<PythonSetupProgressEvent>('python-setup-progress', (e) => handler(e.payload));
}

export async function listenAnalysisProgress(
  handler: (ev: AnalysisProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<AnalysisProgressEvent>('analysis-progress', (e) => handler(e.payload));
}

export interface HighlightPreviewProgressEvent {
  percent: number;
  speed?: string | null;
  etaSec?: number | null;
  message: string;
  status: 'running' | 'completed' | 'cancelled' | 'error';
}

export async function cancelHighlightPreview(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('cancel_highlight_preview');
}

export async function exportHighlightStandalone(
  project: ProjectState,
  format: 'landscape' | 'vertical'
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Highlight-Export benötigt die Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('export_highlight_standalone', { project, format });
}

export async function saveHighlightPreviewToExport(
  project: ProjectState,
  format: 'landscape' | 'vertical'
): Promise<string> {
  if (!isTauriRuntime()) {
    throw new Error('Speichern benötigt die Desktop-App.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<string>('save_highlight_preview_to_export', { project, format });
}

export async function listenHighlightPreviewProgress(
  handler: (ev: HighlightPreviewProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<HighlightPreviewProgressEvent>('highlight-preview-progress', (e) =>
    handler(e.payload)
  );
}

export async function listenExportProgress(
  handler: (ev: ExportProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<ExportProgressEvent>('export-progress', (e) => handler(e.payload));
}

export async function listenOllamaPullProgress(
  handler: (ev: OllamaPullProgressEvent) => void
): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  return listen<OllamaPullProgressEvent>('ollama-pull-progress', (e) => handler(e.payload));
}

export async function listenNativeFileDrop(handlers: {
  onHoverChange: (hovering: boolean) => void;
  onDropPaths: (paths: string[]) => void;
}): Promise<() => void> {
  if (!isTauriRuntime()) return () => {};
  const { getCurrentWebview } = await import('@tauri-apps/api/webview');
  return getCurrentWebview().onDragDropEvent((event) => {
    const payload = event.payload;
    if (payload.type === 'enter' || payload.type === 'over') {
      handlers.onHoverChange(true);
    } else if (payload.type === 'drop') {
      handlers.onHoverChange(false);
      if (payload.paths && payload.paths.length > 0) {
        handlers.onDropPaths(payload.paths);
      }
    } else {
      handlers.onHoverChange(false);
    }
  });
}

function triggerBrowserDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export type { AnalysisConfig };
