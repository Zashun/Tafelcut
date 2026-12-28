import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, UploadCloud, X } from 'lucide-react';
import { CutReviewModal } from './components/CutReviewModal';
import { DropZoneWorkspace } from './components/DropZoneWorkspace';
import { ExportStudioModal } from './components/ExportStudioModal';
import { HighlightsModal } from './components/HighlightsModal';
import { InspectorPanel } from './components/InspectorPanel';
import { SetupCheckModal } from './components/SetupCheckModal';
import { SpotlightTour } from './components/SpotlightTour';
import { TimelineContainer } from './components/Timeline/TimelineContainer';
import { TopBar } from './components/TopBar';
import { TrackConfirmModal } from './components/TrackConfirmModal';
import { UpdateNotification } from './components/UpdateNotification';
import { VideoPreview } from './components/VideoPreview';
import {
  checkForAppUpdate,
  checkForAppUpdateDetailed,
  relaunchApp,
  type PendingAppUpdate,
  type UpdateDownloadProgress,
} from './services/updater';
import {
  autosaveProject,
  cancelAnalysis,
  cancelBackgroundProxy,
  cancelExport,
  cancelMediaLoad,
  checkSystem,
  cleanupOldCache,
  confirmAppExit,
  getCacheStats,
  inspectAudioTracksVad,
  inspectNewVideo,
  listenAnalysisProgress,
  listenAppCloseRequested,
  listenExportProgress,
  listenMediaLoadProgress,
  listenNativeFileDrop,
  listenOllamaPullProgress,
  listenProxyProgress,
  listenPythonSetupProgress,
  loadAppSettings,
  loadProjectFromPath,
  openProjectFileDialog,
  openVideoFileDialog,
  pullOllamaModel,
  saveAppSettings,
  saveProjectFile,
  setupPythonWorker,
  startAnalysis,
  startBackgroundProxy,
  startExport,
} from './services/tauriBridge';
import { useProjectStore } from './store/useProjectStore';
import {
  DEFAULT_ANALYSIS_STAGES,
  type AnalysisStageSelection,
  type AppSettings,
  type CacheStats,
  type CutSegment,
  type OllamaPullProgressEvent,
  type ProjectState,
  type ProxyProgressEvent,
  type PythonSetupProgressEvent,
  type SystemCheckResult,
} from './types/project';
import { formatBytes } from './utils/timelineMath';

const SUPPORTED_VIDEO_EXTS = ['.mp4', '.mkv', '.mov', '.avi', '.ts', '.webm'];

function isVideoPath(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return SUPPORTED_VIDEO_EXTS.some((ext) => lower.endsWith(ext));
}

function isDirectPlayContainer(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.mp4') || lower.endsWith('.mov');
}

export function App() {
  const store = useProjectStore();
  const [setupOpen, setSetupOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [trackConfirmOpen, setTrackConfirmOpen] = useState(false);
  const [scanningTracks, setScanningTracks] = useState(false);
  const [systemCheck, setSystemCheck] = useState<SystemCheckResult | null>(null);
  const [checkingSystem, setCheckingSystem] = useState(false);
  const [pullProgress, setPullProgress] = useState<OllamaPullProgressEvent | null>(null);
  const [pythonSetupProgress, setPythonSetupProgress] = useState<PythonSetupProgressEvent | null>(
    null
  );
  const [pythonSetupLogs, setPythonSetupLogs] = useState<string[]>([]);
  const [proxyProgress, setProxyProgress] = useState<ProxyProgressEvent | null>(null);
  const [appSettings, setAppSettings] = useState<AppSettings | null>(null);
  const [autoProxyForMp4, setAutoProxyForMp4] = useState<boolean>(false);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [cleaningCache, setCleaningCache] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [closingApp, setClosingApp] = useState(false);
  const [pendingUpdate, setPendingUpdate] = useState<PendingAppUpdate | null>(null);
  const [updateBannerVisible, setUpdateBannerVisible] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateCheckMessage, setUpdateCheckMessage] = useState<string | null>(null);
  const [installingUpdate, setInstallingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateDownloadProgress | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const dismissedUpdateVersionRef = useRef<string | null>(null);
  const lastAutoUpdateCheckRef = useRef<number>(0);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const [markInSec, setMarkInSec] = useState<number | null>(null);
  const [markOutSec, setMarkOutSec] = useState<number | null>(null);
  const [splitPercent, setSplitPercent] = useState(60);
  const [timelineHeightPx, setTimelineHeightPx] = useState(325);
  const projectRef = useRef<ProjectState | null>(null);
  projectRef.current = store.project;

  // Auto-open interactive Click-Tour once on first start (after Setup modal is closed)
  useEffect(() => {
    if (setupOpen) return;
    try {
      if (localStorage.getItem('tafelcut_tour_seen_v09') === '1') return;
    } catch {
      return;
    }
    const timer = window.setTimeout(() => {
      setTourOpen(true);
    }, 1100);
    return () => window.clearTimeout(timer);
  }, [setupOpen]);

  const handleCloseTour = useCallback(() => {
    setTourOpen(false);
    try {
      localStorage.setItem('tafelcut_tour_seen_v09', '1');
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const handleCutMarkRange = useCallback(() => {
    if (markInSec === null || markOutSec === null) return;
    const s = Math.min(markInSec, markOutSec);
    const e = Math.max(markInSec, markOutSec);
    if (e - s < 0.3) {
      store.showToast('In/Out-Bereich ist kürzer als 0,3s');
      return;
    }
    store.addCut(s, e);
    setMarkInSec(null);
    setMarkOutSec(null);
  }, [markInSec, markOutSec, store]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let active = true;
    void listenAppCloseRequested(() => {
      if (active) setCloseConfirmOpen(true);
    }).then((fn) => {
      if (active) {
        unlisten = fn;
      } else {
        fn();
      }
    });
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  // Silent Auto-Update check on startup (3s), every 5 minutes while open, and on window focus (throttled 2m)
  useEffect(() => {
    let active = true;
    const runCheck = async () => {
      lastAutoUpdateCheckRef.current = Date.now();
      const found = await checkForAppUpdate();
      if (!active || !found) return;
      setPendingUpdate(found);
      setUpdateCheckMessage(`Update v${found.version} ist verfügbar!`);
      if (dismissedUpdateVersionRef.current !== found.version) {
        setUpdateBannerVisible(true);
      }
    };
    const onFocus = () => {
      if (Date.now() - lastAutoUpdateCheckRef.current > 2 * 60 * 1000) {
        void runCheck();
      }
    };
    const startTimer = window.setTimeout(() => void runCheck(), 3000);
    const intervalId = window.setInterval(() => void runCheck(), 5 * 60 * 1000);
    window.addEventListener('focus', onFocus);
    return () => {
      active = false;
      window.clearTimeout(startTimer);
      window.clearInterval(intervalId);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const handleManualUpdateCheck = useCallback(async () => {
    if (checkingUpdate) return;
    setCheckingUpdate(true);
    setUpdateCheckMessage('Suche auf GitHub nach einer neuen Version…');
    try {
      const res = await checkForAppUpdateDetailed();
      if (res.error) {
        setUpdateCheckMessage(`Fehler bei der Update-Prüfung: ${res.error}`);
      } else if (res.update) {
        setPendingUpdate(res.update);
        dismissedUpdateVersionRef.current = null;
        setUpdateBannerVisible(true);
        setUpdateCheckMessage(`Neue Version v${res.update.version} verfügbar!`);
        store.showToast(`Update v${res.update.version} verfügbar!`);
      } else {
        setUpdateCheckMessage('Du nutzt bereits die neueste Version von Tafelcut.');
        store.showToast('Tafelcut ist auf dem neuesten Stand');
      }
    } finally {
      setCheckingUpdate(false);
    }
  }, [checkingUpdate, store]);

  const handleInstallUpdateNow = async () => {
    if (!pendingUpdate || installingUpdate) return;
    setInstallingUpdate(true);
    setUpdateError(null);
    setUpdateProgress({ downloadedBytes: 0, totalBytes: null, percent: 0 });
    try {
      const cur = projectRef.current;
      if (cur) {
        try {
          await autosaveProject(cur);
        } catch {
          // ignore autosave errors before update
        }
      }
      await pendingUpdate.downloadAndInstall((p) => setUpdateProgress(p));
      await relaunchApp();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setUpdateError(`Update fehlgeschlagen: ${msg}`);
      setInstallingUpdate(false);
    }
  };

  const refreshCacheStats = useCallback(async () => {
    try {
      const cur = projectRef.current;
      const stats = await getCacheStats(cur?.id ?? null, cur?.sourceVideoPath ?? null);
      setCacheStats(stats);
    } catch {
      // ignore
    }
  }, []);

  const performAutosave = useCallback(
    async (proj: ProjectState) => {
      try {
        const savedPath = await autosaveProject(proj);
        if (savedPath && savedPath !== proj.projectFilePath) {
          store.updateProjectDirect({ projectFilePath: savedPath });
        }
        store.setIsDirty(false);
      } catch {
        // Silent fallback: autosave should never interrupt editing
      }
    },
    [store]
  );

  const runSystemCheck = useCallback(async () => {
    setCheckingSystem(true);
    try {
      const res = await checkSystem();
      setSystemCheck(res);
    } catch {
      // ignore
    } finally {
      setCheckingSystem(false);
    }
  }, []);

  const triggerBackgroundProxy = useCallback(
    async (projectId: string, videoPath: string, durationSec: number) => {
      setProxyProgress({
        projectId,
        percent: 1,
        message: 'Starte 720p CUDA-Proxy im Hintergrund...',
        status: 'running',
      });
      try {
        await startBackgroundProxy(projectId, videoPath, durationSec);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setProxyProgress({
          projectId,
          percent: 0,
          message: 'Hintergrund-Proxy fehlgeschlagen',
          status: 'error',
          error: msg,
        });
        store.showToast(`Hintergrund-Proxy fehlgeschlagen: ${msg.slice(0, 90)}`);
      }
    },
    [store]
  );

  const loadVideoByPath = useCallback(
    async (path: string) => {
      store.setErrorBanner(null);
      setProxyProgress(null);
      store.setMediaLoadProgress({
        stage: 'probe',
        percent: 5,
        message: '1/3: Lese Video- & Audiospuren...',
        status: 'running',
      });

      try {
        const newProj = await inspectNewVideo(path);
        store.loadProjectState(newProj);
        store.setMediaLoadProgress(null);
        // Autosave immediately to %LOCALAPPDATA%\Tafelcut\projects\ once video is loaded
        void performAutosave(newProj);
        store.showToast(
          `Editor bereit: ${newProj.name} (${newProj.audioTracks.length} Audiospur(en))`
        );

        // Non-blocking background proxy: always on for MKV/non-MP4, optional for MP4/MOV
        const shouldAutoProxy = !isDirectPlayContainer(path) || autoProxyForMp4;
        if (!newProj.proxyVideoPath && shouldAutoProxy) {
          void triggerBackgroundProxy(newProj.id, newProj.sourceVideoPath, newProj.durationSec);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        store.setMediaLoadProgress(null);
        store.setErrorBanner(msg);
        store.showToast(`Fehler beim Laden: ${msg.slice(0, 110)}`);
      }
    },
    [autoProxyForMp4, store, triggerBackgroundProxy]
  );

  const handleDroppedPaths = useCallback(
    async (paths: string[]) => {
      const first = paths[0];
      if (!first) return;
      if (first.toLowerCase().endsWith('.tafelcut') || first.toLowerCase().endsWith('.json')) {
        try {
          const loaded = await loadProjectFromPath(first);
          store.loadProjectState(loaded);
          store.showToast(`Projekt geladen: ${loaded.name}`);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          store.setErrorBanner(`Projekt konnte nicht geladen werden: ${msg}`);
          store.showToast('Projekt konnte nicht geöffnet werden');
        }
        return;
      }

      if (isVideoPath(first)) {
        await loadVideoByPath(first);
      } else {
        const msg = `Nicht unterstütztes Dateiformat: ${first}. Bitte .mp4, .mkv, .mov oder .tafelcut verwenden.`;
        store.setErrorBanner(msg);
        store.showToast(msg);
      }
    },
    [loadVideoByPath, store]
  );

  // Initial settings, system check & Tauri event listeners (incl. native Drag & Drop)
  useEffect(() => {
    let unlistenMedia: (() => void) | undefined;
    let unlistenProxy: (() => void) | undefined;
    let unlistenPySetup: (() => void) | undefined;
    let unlistenAnalysis: (() => void) | undefined;
    let unlistenExport: (() => void) | undefined;
    let unlistenPull: (() => void) | undefined;
    let unlistenDrop: (() => void) | undefined;

    (async () => {
      const settings = await loadAppSettings();
      setAppSettings(settings);
      setAutoProxyForMp4(Boolean(settings.autoBackgroundProxyForMp4));
      if (settings.preferredModels) {
        store.setDefaultModels(settings.preferredModels);
      }
      if (!settings.firstRunCompleted) {
        setSetupOpen(true);
      }
      await runSystemCheck();

      unlistenMedia = await listenMediaLoadProgress((ev) => {
        if (ev.status === 'error') {
          store.setMediaLoadProgress(null);
          store.setErrorBanner(ev.error || ev.message);
        } else if (ev.status === 'completed') {
          store.setMediaLoadProgress(null);
        } else {
          store.setMediaLoadProgress(ev);
        }
      });

      unlistenProxy = await listenProxyProgress((ev) => {
        if (ev.status === 'cancelled') {
          setProxyProgress(null);
          return;
        }
        setProxyProgress(ev);
        if (ev.status === 'completed' && ev.proxyPath) {
          store.updateProjectDirect({ proxyVideoPath: ev.proxyPath });
          store.showToast('720p CUDA-Proxy bereit – Vorschau nahtlos umgeschaltet');
        } else if (ev.status === 'error') {
          store.showToast(`Hintergrund-Proxy Fehler: ${(ev.error || ev.message).slice(0, 90)}`);
        }
      });

      unlistenPySetup = await listenPythonSetupProgress((ev) => {
        setPythonSetupProgress(ev);
        if (ev.logLine) {
          setPythonSetupLogs((prev) => [...prev.slice(-150), ev.logLine!]);
        }
      });

      unlistenAnalysis = await listenAnalysisProgress((ev) => {
        store.setAnalysisProgress((prev) => {
          if (!prev || prev.stage !== ev.stage) {
            store.setStageStartedAtMs(Date.now());
          }
          return ev;
        });
        if (ev.diaryEntry) {
          store.addActivityEntry(ev.stage, ev.diaryEntry, ev.diaryKind || 'info');
        }
        if (ev.status === 'completed' && ev.resultPayload) {
          store.updateProjectDirect(ev.resultPayload);
          const cur = projectRef.current;
          if (cur) {
            void performAutosave({ ...cur, ...ev.resultPayload });
          }
          store.showToast('KI-Analyse abgeschlossen & automatisch gespeichert');
        } else if (ev.status === 'error') {
          store.setErrorBanner(ev.message);
          store.showToast(`Analyse-Fehler: ${ev.message.slice(0, 90)}`);
        }
      });

      unlistenExport = await listenExportProgress((ev) => {
        store.setExportProgress(ev);
        if (ev.status === 'completed') {
          store.showToast(ev.message);
        } else if (ev.status === 'error') {
          store.setErrorBanner(ev.message);
          store.showToast(`Export-Fehler: ${ev.message.slice(0, 90)}`);
        }
      });

      unlistenPull = await listenOllamaPullProgress((ev) => {
        setPullProgress(ev);
        if (ev.done) {
          runSystemCheck();
        }
      });

      unlistenDrop = await listenNativeFileDrop({
        onHoverChange: (hovering) => setIsDraggingFile(hovering),
        onDropPaths: (paths) => {
          void handleDroppedPaths(paths);
        },
      });
    })();

    return () => {
      unlistenMedia?.();
      unlistenProxy?.();
      unlistenPySetup?.();
      unlistenAnalysis?.();
      unlistenExport?.();
      unlistenPull?.();
      unlistenDrop?.();
    };
  }, [runSystemCheck]); // eslint-disable-line react-hooks/exhaustive-deps

  // Refresh cache stats whenever the Settings modal opens
  useEffect(() => {
    if (setupOpen) {
      void refreshCacheStats();
    }
  }, [setupOpen, refreshCacheStats]);

  // Debounced Autosave (1.5s) on any project change (cuts, red zones, rename, splits, highlights, rules)
  useEffect(() => {
    if (!store.project || !store.isDirty) return;
    if (store.analysisProgress?.status === 'running') return;
    const projToSave = store.project;
    const timer = window.setTimeout(() => {
      void performAutosave(projToSave);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [store.project, store.isDirty, store.analysisProgress?.status, performAutosave]);

  const handleOpenVideo = async () => {
    try {
      const path = await openVideoFileDialog();
      if (!path) return;
      await loadVideoByPath(path);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.setErrorBanner(msg);
      store.showToast(msg);
    }
  };

  const handleOpenProject = async () => {
    try {
      const loaded = await openProjectFileDialog();
      if (!loaded) return;
      store.loadProjectState(loaded);
      store.showToast(`Projekt geladen: ${loaded.name}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.setErrorBanner(msg);
      store.showToast(msg);
    }
  };

  const handleSaveProject = useCallback(async () => {
    if (!store.project) return;
    try {
      const savedPath = await saveProjectFile(store.project);
      if (savedPath) {
        store.updateProjectDirect({ projectFilePath: savedPath });
        store.setIsDirty(false);
        store.showToast(`Gespeichert: ${savedPath}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.setErrorBanner(msg);
      store.showToast(msg);
    }
  }, [store]);

  const runAnalysisPipeline = async (projectToAnalyze: NonNullable<typeof store.project>) => {
    store.setErrorBanner(null);
    store.clearActivityLog();
    const now = Date.now();
    store.setAnalysisStartedAtMs(now);
    store.setStageStartedAtMs(now);
    store.setAnalysisProgress({
      stage: 1,
      totalStages: 5,
      stageName: 'Aufnahme prüfen',
      percent: 2,
      stagePercent: 0,
      message: 'Ich bereite die Analyse vor…',
      status: 'running',
    });

    try {
      await startAnalysis(projectToAnalyze);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.setAnalysisProgress({
        stage: 1,
        totalStages: 5,
        stageName: 'Fehler',
        percent: 0,
        message: msg,
        status: 'error',
      });
      store.setErrorBanner(msg);
      store.showToast(`Analyse fehlgeschlagen: ${msg.slice(0, 90)}`);
    }
  };

  // Re-runs ONLY Stage 4 (Text Context + Game Briefing) & Stage 5 (Visual Check)
  // using the existing transcript and the user's updated rules/gameContext/customPrompt.
  const handleRecutOnly = async () => {
    if (!store.project || store.project.transcript.length === 0) return;
    const prevStages = store.project.analysisConfig.enabledStages ?? DEFAULT_ANALYSIS_STAGES;
    const recutProject = {
      ...store.project,
      analysisConfig: {
        ...store.project.analysisConfig,
        enabledStages: {
          ...prevStages,
          vocalSeparation: false,
          transcription: false,
          textContext: true,
          visualCheck: prevStages.visualCheck ?? true,
          episodeSplit: false,
          forceReTranscribe: false,
        },
      },
    };
    store.showToast('Starte Neuschnitt mit aktuellem Spiel-Setting & Kontext…');
    await runAnalysisPipeline(recutProject);
  };

  // Opens interactive Voice Track Confirmation modal and runs fast CPU Silero VAD track check
  const handleStartAnalysis = async () => {
    if (!store.project) return;
    if (store.project.audioTracks.length === 0) {
      await runAnalysisPipeline(store.project);
      return;
    }

    setTrackConfirmOpen(true);
    setScanningTracks(true);
    try {
      const enrichedTracks = await inspectAudioTracksVad(store.project);
      store.updateProjectDirect({ audioTracks: enrichedTracks });
    } catch {
      // Keep Rust FFmpeg metrics already stored on project.audioTracks
    } finally {
      setScanningTracks(false);
    }
  };

  const handleConfirmTracksAndAnalyze = async (payload: {
    selectedVoiceTrackIndices: number[];
    speakerNames: Record<string, string>;
    trackNeedsVocalIsolation: Record<string, boolean>;
    vocalIsolationMode: NonNullable<typeof store.project>['analysisConfig']['vocalIsolationMode'];
    enabledStages: AnalysisStageSelection;
    rememberForTrackCount: boolean;
  }) => {
    if (!store.project) return;
    setTrackConfirmOpen(false);

    const updatedTracks = store.project.audioTracks.map((t) => ({
      ...t,
      speakerName: payload.speakerNames[String(t.index)] || t.speakerName,
    }));

    const nextConfig = {
      ...store.project.analysisConfig,
      selectedVoiceTrackIndices: payload.selectedVoiceTrackIndices,
      selectedAudioTrackIndex: payload.selectedVoiceTrackIndices[0] ?? null,
      trackSpeakerNames: payload.speakerNames,
      trackNeedsVocalIsolation: payload.trackNeedsVocalIsolation,
      vocalIsolationMode: payload.vocalIsolationMode,
      enabledStages: payload.enabledStages,
    };

    const nextProject = {
      ...store.project,
      audioTracks: updatedTracks,
      analysisConfig: nextConfig,
    };
    store.updateProjectDirect({
      audioTracks: updatedTracks,
      analysisConfig: nextConfig,
    });

    if (payload.rememberForTrackCount && updatedTracks.length > 0) {
      const key = String(updatedTracks.length);
      const nextSettings: AppSettings = {
        firstRunCompleted: appSettings?.firstRunCompleted ?? false,
        preferredModels: store.activeModels,
        defaultOutputDir:
          appSettings?.defaultOutputDir || store.project.exportConfig.outputDir,
        autoBackgroundProxyForMp4: autoProxyForMp4,
        trackPresets: {
          ...(appSettings?.trackPresets || {}),
          [key]: {
            voiceTrackIndices: payload.selectedVoiceTrackIndices,
            speakerNames: payload.speakerNames,
            trackNeedsVocalIsolation: payload.trackNeedsVocalIsolation,
          },
        },
      };
      setAppSettings(nextSettings);
      await saveAppSettings(nextSettings);
    }

    await runAnalysisPipeline(nextProject);
  };

  const handleStartExport = async () => {
    if (!store.project) return;
    store.setErrorBanner(null);
    store.setExportProgress({
      currentEpisode: 1,
      totalEpisodes:
        store.project.exportConfig.mode === 'single'
          ? 1
          : store.project.episodeSplits.length + 1,
      episodeName: store.project.name,
      percent: 1,
      message: 'Starte FFmpeg-Export aus Originaldatei...',
      status: 'running',
    });

    try {
      await startExport(store.project, store.project.exportConfig);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      store.setExportProgress({
        currentEpisode: 1,
        totalEpisodes: 1,
        episodeName: 'Fehler',
        percent: 0,
        message: msg,
        status: 'error',
      });
      store.setErrorBanner(msg);
      store.showToast(`Export fehlgeschlagen: ${msg.slice(0, 90)}`);
    }
  };

  const handleSetupPythonWorker = async () => {
    setPythonSetupLogs([]);
    setPythonSetupProgress({
      step: 'init',
      percent: 1,
      message: 'Starte automatische Einrichtung unter %APPDATA%\\Tafelcut\\python-worker\\.venv...',
      status: 'running',
    });

    try {
      const updated = await setupPythonWorker();
      setSystemCheck(updated);
      store.showToast('Python-Worker erfolgreich eingerichtet!');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPythonSetupProgress({
        step: 'error',
        percent: 0,
        message: `Einrichtung fehlgeschlagen: ${msg}`,
        status: 'error',
        error: msg,
      });
      store.showToast(`Python-Setup fehlgeschlagen`);
    }
  };

  const handlePullModel = async (model: string) => {
    setPullProgress({
      model,
      status: 'Starte Download...',
      completedBytes: 0,
      totalBytes: 1,
      percent: 0,
      done: false,
    });
    try {
      await pullOllamaModel(model, (ev) => {
        setPullProgress(ev);
      });
      setPullProgress({
        model,
        status: 'success',
        completedBytes: 1,
        totalBytes: 1,
        percent: 100,
        done: true,
      });
      await runSystemCheck();
    } catch (err) {
      setPullProgress({
        model,
        status: `Fehler: ${String(err)}`,
        completedBytes: 0,
        totalBytes: 1,
        percent: 0,
        done: true,
        error: String(err),
      });
    }
  };

  const handleOneClickSetupAll = async () => {
    try {
      await handleSetupPythonWorker();
      const freshCheck = await checkSystem().catch(() => null);
      if (freshCheck) {
        setSystemCheck(freshCheck);
        if (freshCheck.ollamaReachable) {
          const neededModels = Array.from(
            new Set([store.activeModels.textModel, store.activeModels.visionModel])
          );
          for (const m of neededModels) {
            const installed = freshCheck.installedOllamaModels.some(
              (name) => name === m || name === `${m}:latest`
            );
            if (!installed) {
              await handlePullModel(m);
            }
          }
        }
      }
    } finally {
      setPullProgress((prev) => (prev ? { ...prev, done: true, percent: 100 } : null));
      setPythonSetupProgress((prev) =>
        prev && prev.status === 'running' ? { ...prev, status: 'completed', percent: 100 } : prev
      );
      await runSystemCheck();
    }
  };

  const handleCleanupCache = async (olderThanDays: number, removeAllInactive: boolean) => {
    setCleaningCache(true);
    try {
      const cur = projectRef.current;
      const res = await cleanupOldCache(
        cur?.id ?? null,
        cur?.sourceVideoPath ?? null,
        olderThanDays,
        removeAllInactive
      );
      await refreshCacheStats();
      if (res.removedFolders > 0) {
        store.showToast(
          `Cache bereinigt: ${res.removedFolders} Ordner gelöscht (${formatBytes(res.freedBytes)} frei)`
        );
      } else {
        store.showToast('Keine alten inaktiven Cache-Ordner gefunden');
      }
    } catch (err) {
      store.showToast(`Cache-Bereinigung fehlgeschlagen: ${String(err).slice(0, 80)}`);
    } finally {
      setCleaningCache(false);
    }
  };

  const handleToggleAutoProxyForMp4 = async (enabled: boolean) => {
    setAutoProxyForMp4(enabled);
    const nextSettings: AppSettings = {
      firstRunCompleted: appSettings?.firstRunCompleted ?? false,
      preferredModels: store.activeModels,
      defaultOutputDir:
        appSettings?.defaultOutputDir ||
        store.project?.exportConfig.outputDir ||
        'C:\\Videos\\Tafelcut_Exports',
      autoBackgroundProxyForMp4: enabled,
      trackPresets: appSettings?.trackPresets || {},
    };
    setAppSettings(nextSettings);
    await saveAppSettings(nextSettings);
  };

  const handleCloseSetup = async (markCompleted: boolean) => {
    setSetupOpen(false);
    const nextSettings: AppSettings = {
      firstRunCompleted: markCompleted,
      preferredModels: store.activeModels,
      defaultOutputDir:
        appSettings?.defaultOutputDir ||
        store.project?.exportConfig.outputDir ||
        'C:\\Videos\\Tafelcut_Exports',
      autoBackgroundProxyForMp4: autoProxyForMp4,
      trackPresets: appSettings?.trackPresets || {},
    };
    setAppSettings(nextSettings);
    await saveAppSettings(nextSettings);
  };

  const handleProtectCut = (cut: CutSegment) => {
    store.addRedZone(cut.start, cut.end, `Schutz: ${cut.reason.slice(0, 28)}`);
  };

  const jumpToRelativeCut = useCallback(
    (direction: -1 | 1) => {
      if (!store.project || store.project.cuts.length === 0) return;
      const sorted = [...store.project.cuts]
        .filter((c) => !c.collapsedByPadding)
        .sort((a, b) => a.start - b.start);
      if (sorted.length === 0) return;
      const curIdx =
        store.selectedEntity?.type === 'cut'
          ? sorted.findIndex((c) => c.id === store.selectedEntity?.id)
          : -1;
      let target: CutSegment | undefined;
      if (curIdx >= 0) {
        const nextIdx = Math.max(0, Math.min(sorted.length - 1, curIdx + direction));
        target = sorted[nextIdx];
      } else if (direction === 1) {
        target = sorted.find((c) => c.start > store.playheadSec + 0.5) ?? sorted[0];
      } else {
        target =
          [...sorted].reverse().find((c) => c.start < store.playheadSec - 0.5) ??
          sorted[sorted.length - 1];
      }
      if (!target) return;
      store.setSelectedEntity({ type: 'cut', id: target.id });
      const cue = Math.max(0, target.start - 2.5);
      store.setPlayheadSec(cue);
      store.setPlaybackRate(1);
      store.setIsPlaying(true);
    },
    [store]
  );

  const toggleCurrentCut = useCallback(() => {
    if (!store.project) return;
    let target: CutSegment | undefined;
    if (store.selectedEntity?.type === 'cut') {
      target = store.project.cuts.find((c) => c.id === store.selectedEntity?.id);
    }
    if (!target) {
      target = store.project.cuts.find(
        (c) => store.playheadSec >= c.start - 1.5 && store.playheadSec <= c.end + 1.5
      );
    }
    if (!target) return;
    const nextEnabled = !target.enabled;
    store.updateCut(target.id, { enabled: nextEnabled, reviewed: true }, true);
    store.showToast(nextEnabled ? 'Schnitt aktiviert' : 'Schnitt verworfen (Stelle behalten)');
  }, [store]);

  // Global NLE Keyboard Shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (setupOpen || reviewOpen || exportOpen || highlightsOpen || tourOpen || !store.project) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        store.redo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveProject();
        return;
      }

      switch (e.key.toLowerCase()) {
        case ' ':
          e.preventDefault();
          store.setPlaybackRate(1);
          store.setIsPlaying((p) => !p);
          break;
        case 'k':
          e.preventDefault();
          store.setIsPlaying(false);
          store.setPlaybackRate(1);
          break;
        case 'j':
          e.preventDefault();
          store.setPlaybackRate((r) => (r <= -2 ? -4 : -2));
          store.setIsPlaying(true);
          break;
        case 'l':
          e.preventDefault();
          store.setPlaybackRate((r) => (r >= 2 ? 4 : r === 1 ? 2 : 1));
          store.setIsPlaying(true);
          break;
        case 'arrowleft':
          e.preventDefault();
          store.setPlayheadSec((t) =>
            Math.max(0, t - (e.shiftKey ? 1 : 1 / Math.max(1, store.project?.fps || 30)))
          );
          break;
        case 'arrowright':
          e.preventDefault();
          store.setPlayheadSec((t) =>
            Math.min(
              store.project?.durationSec || 0,
              t + (e.shiftKey ? 1 : 1 / Math.max(1, store.project?.fps || 30))
            )
          );
          break;
        case 'v':
          store.setActiveTool('select');
          break;
        case 'b':
        case 'c':
          store.setActiveTool('razor');
          break;
        case 'r':
          if (e.shiftKey) {
            store.addRedZone(
              store.playheadSec,
              Math.min(store.project.durationSec, store.playheadSec + 15)
            );
          } else {
            store.setActiveTool('redzone');
          }
          break;
        case 'tab':
          e.preventDefault();
          jumpToRelativeCut(e.shiftKey ? -1 : 1);
          break;
        case 'q':
          e.preventDefault();
          toggleCurrentCut();
          break;
        case 'm':
          e.preventDefault();
          store.lockCutsBeforePlayhead(store.playheadSec);
          break;
        case 'e':
          store.setActiveTool('episode');
          break;
        case 'i':
          e.preventDefault();
          setMarkInSec(store.playheadSec);
          store.showToast('Mark-In gesetzt (drücke O für Ende, dann Entf zum Schneiden)');
          break;
        case 'o':
          e.preventDefault();
          setMarkOutSec(store.playheadSec);
          store.showToast('Mark-Out gesetzt (drücke Entf zum Ausschneiden)');
          break;
        case 'escape':
          if (store.selectedEntity !== null) {
            e.preventDefault();
            store.setSelectedEntity(null);
          }
          break;
        case 'delete':
        case 'backspace':
          e.preventDefault();
          if (
            markInSec !== null &&
            markOutSec !== null &&
            Math.abs(markOutSec - markInSec) >= 0.3
          ) {
            handleCutMarkRange();
          } else {
            store.deleteSelectedEntity();
          }
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    exportOpen,
    handleCutMarkRange,
    handleSaveProject,
    highlightsOpen,
    jumpToRelativeCut,
    markInSec,
    markOutSec,
    reviewOpen,
    setupOpen,
    store,
    toggleCurrentCut,
    tourOpen,
  ]);

  const project = store.project;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#0d0f14] text-[#e6eaf2] overflow-hidden relative">
      {/* Zone 1: Top Bar */}
      <TopBar
        project={project}
        activeModels={store.activeModels}
        stats={store.stats}
        isDirty={store.isDirty}
        mediaLoadProgress={store.mediaLoadProgress}
        proxyProgress={proxyProgress}
        analysisProgress={store.analysisProgress}
        analysisStartedAtMs={store.analysisStartedAtMs}
        stageStartedAtMs={store.stageStartedAtMs}
        activityLog={store.activityLog}
        systemCheck={systemCheck}
        onOpenVideo={handleOpenVideo}
        onOpenProject={handleOpenProject}
        onSaveProject={handleSaveProject}
        onRenameProject={store.renameProject}
        onProfileChange={store.setModelProfile}
        onStartAnalysis={handleStartAnalysis}
        onRecutOnly={() => void handleRecutOnly()}
        canRecut={Boolean(project && project.transcript.length > 0)}
        onCancelAnalysis={cancelAnalysis}
        onCancelProxy={() => {
          void cancelBackgroundProxy();
          setProxyProgress(null);
          store.showToast('Hintergrund-Proxy abgebrochen');
        }}
        onOpenSetupCheck={() => setSetupOpen(true)}
        onOpenTour={() => setTourOpen(true)}
        availableUpdateVersion={pendingUpdate?.version ?? null}
        onShowUpdate={() => setUpdateBannerVisible(true)}
        onOpenReview={() => {
          store.setIsPlaying(false);
          setReviewOpen(true);
        }}
        onOpenHighlights={() => setHighlightsOpen(true)}
        onOpenExport={() => setExportOpen(true)}
      />

      {/* Global Multi-Line Error Banner (shows Python stderr / FFmpeg errors in full) */}
      {project && store.errorBanner && (
        <div className="px-4 py-2.5 bg-rose-950/85 border-b border-rose-500/55 text-xs text-rose-100 flex items-start justify-between gap-3 shrink-0 shadow-lg">
          <div className="flex items-start gap-2.5 min-w-0 flex-1">
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <pre className="whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed max-h-44 overflow-y-auto flex-1 m-0 text-rose-100">
              {store.errorBanner}
            </pre>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(store.errorBanner || '').catch(() => {});
                store.showToast('Fehlermeldung kopiert');
              }}
              className="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/35 text-[11px] text-rose-100 cursor-pointer"
            >
              Kopieren
            </button>
            <button
              type="button"
              onClick={() => store.setErrorBanner(null)}
              title="Schließen"
              className="p-1 rounded hover:bg-rose-500/25 text-rose-200 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Content: Either Clean Empty DropZone Workspace or Full 3-Zone NLE */}
      {!project ? (
        <DropZoneWorkspace
          isDraggingOver={isDraggingFile}
          mediaLoadProgress={store.mediaLoadProgress}
          errorBanner={store.errorBanner}
          onSelectVideo={handleOpenVideo}
          onOpenProject={handleOpenProject}
          onOpenSetup={() => setSetupOpen(true)}
          onCancelLoad={() => {
            void cancelMediaLoad();
            store.setMediaLoadProgress(null);
            store.showToast('Ladevorgang abgebrochen');
          }}
          onDismissError={() => store.setErrorBanner(null)}
        />
      ) : (
        <>
          {/* Zone 2: Middle Split View (Video Preview | Inspector & AI Rules) */}
          <div className="flex-1 min-h-0 flex relative overflow-hidden">
            <div style={{ width: `${splitPercent}%` }} className="h-full min-w-[360px]">
              <VideoPreview
                project={project}
                proxyProgress={proxyProgress}
                playheadSec={store.playheadSec}
                isPlaying={store.isPlaying}
                playbackRate={store.playbackRate}
                previewSkipCuts={store.previewSkipCuts}
                audioSourceMode={store.audioSourceMode}
                onPlayheadChange={store.setPlayheadSec}
                onTogglePlay={() => {
                  store.setPlaybackRate(1);
                  store.setIsPlaying((p) => !p);
                }}
                onToggleSkipCuts={() => store.setPreviewSkipCuts((v) => !v)}
                onSetPlaybackRate={(rate) => {
                  store.setPlaybackRate(rate);
                  store.setIsPlaying(true);
                }}
                onSetAudioSourceMode={store.setAudioSourceMode}
                onTriggerBackgroundProxy={() => {
                  void triggerBackgroundProxy(
                    project.id,
                    project.sourceVideoPath,
                    project.durationSec
                  );
                }}
                onJumpPrevCut={() => jumpToRelativeCut(-1)}
                onJumpNextCut={() => jumpToRelativeCut(1)}
              />
            </div>

            {/* Vertical Splitter */}
            <div
              onMouseDown={(e) => {
                const startX = e.clientX;
                const startPct = splitPercent;
                const onMove = (ev: MouseEvent) => {
                  const dx = ev.clientX - startX;
                  const deltaPct = (dx / window.innerWidth) * 100;
                  setSplitPercent(Math.max(38, Math.min(76, startPct + deltaPct)));
                };
                const onUp = () => {
                  window.removeEventListener('mousemove', onMove);
                  window.removeEventListener('mouseup', onUp);
                };
                window.addEventListener('mousemove', onMove);
                window.addEventListener('mouseup', onUp);
              }}
              className="w-1 bg-[#272e3f] hover:bg-sky-500 cursor-col-resize shrink-0 transition-colors"
            />

            <div style={{ width: `${100 - splitPercent}%` }} className="h-full min-w-[300px]">
              <InspectorPanel
                project={project}
                playheadSec={store.playheadSec}
                activityLog={store.activityLog}
                selectedEntity={store.selectedEntity}
                onSelectEntity={store.setSelectedEntity}
                onSeek={store.setPlayheadSec}
                onUpdateCut={(id, patch) => store.updateCut(id, patch, true)}
                onDeleteCut={store.deleteCut}
                onProtectCutWithRedZone={handleProtectCut}
                onUpdateRedZone={(id, patch) => store.updateRedZone(id, patch, true)}
                onDeleteRedZone={store.deleteRedZone}
                onUpdateEpisodeSplit={(id, patch) => store.updateEpisodeSplit(id, patch, true)}
                onDeleteEpisodeSplit={store.deleteEpisodeSplit}
                onUpdateAnalysisConfig={store.updateAnalysisConfig}
                onResetCutOverrides={store.resetCutPresetOverrides}
                onApplyCutPresetScoped={(preset, scope) =>
                  store.applyCutPresetScoped(preset, scope, store.playheadSec)
                }
                onApplyPausePadding={(pre, post, scope, rec) =>
                  store.applyPausePadding(pre, post, scope, store.playheadSec, rec)
                }
                onLockBeforePlayhead={() => store.lockCutsBeforePlayhead(store.playheadSec)}
              />
            </div>
          </div>

          {/* Horizontal Splitter (grippier handle, expandable up to 65% of window height) */}
          <div
            onMouseDown={(e) => {
              const startY = e.clientY;
              const startH = timelineHeightPx;
              const maxH = Math.max(460, Math.floor(window.innerHeight * 0.65));
              const onMove = (ev: MouseEvent) => {
                const dy = startY - ev.clientY;
                setTimelineHeightPx(Math.max(245, Math.min(maxH, startH + dy)));
              };
              const onUp = () => {
                window.removeEventListener('mousemove', onMove);
                window.removeEventListener('mouseup', onUp);
              };
              window.addEventListener('mousemove', onMove);
              window.addEventListener('mouseup', onUp);
            }}
            title="Ziehen zum Vergrößern/Verkleinern der Timeline"
            className="h-2 bg-[#161a24] border-y border-[#272e3f] hover:bg-sky-500/35 hover:border-sky-500/70 cursor-row-resize shrink-0 transition-colors flex items-center justify-center group"
          >
            <div className="w-12 h-0.5 rounded-full bg-slate-600 group-hover:bg-sky-300 transition-colors" />
          </div>

          {/* Zone 3: Multi-Layer Timeline */}
          <div style={{ height: timelineHeightPx }} className="shrink-0 min-h-[245px]">
            <TimelineContainer
              project={project}
              playheadSec={store.playheadSec}
              activeTool={store.activeTool}
              zoomPxPerSec={store.zoomPxPerSec}
              snapEnabled={store.snapEnabled}
              audioSourceMode={store.audioSourceMode}
              selectedEntity={store.selectedEntity}
              markInSec={markInSec}
              markOutSec={markOutSec}
              canUndo={store.canUndo}
              canRedo={store.canRedo}
              onPlayheadChange={store.setPlayheadSec}
              onSetTool={store.setActiveTool}
              onSetZoom={store.setZoomPxPerSec}
              onToggleSnap={() => store.setSnapEnabled((s) => !s)}
              onSetAudioSourceMode={store.setAudioSourceMode}
              onSelectEntity={store.setSelectedEntity}
              onClearMarkRange={() => {
                setMarkInSec(null);
                setMarkOutSec(null);
              }}
              onCutMarkRange={handleCutMarkRange}
              onUndo={store.undo}
              onRedo={store.redo}
              onAddCut={(s, e) => store.addCut(s, e)}
              onUpdateCut={store.updateCut}
              onMergeCuts={store.mergeAdjacentCuts}
              onSplitCutAt={store.splitCutAt}
              onAddRedZone={(s, e) => store.addRedZone(s, e)}
              onUpdateRedZone={store.updateRedZone}
              onAddEpisodeSplit={(t) => store.addEpisodeSplit(t)}
              onUpdateEpisodeSplit={store.updateEpisodeSplit}
              onDeleteSelected={store.deleteSelectedEntity}
            />
          </div>
        </>
      )}

      {/* Live Proxy/Media Loading Overlay when switching videos with an active project */}
      {project && store.mediaLoadProgress?.status === 'running' && (
        <div className="fixed inset-0 z-40 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md p-6 rounded-2xl bg-[#13161e] border border-sky-500/45 shadow-2xl space-y-4">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-100">Neue Aufnahme wird geladen...</span>
              <span className="font-mono font-bold text-sky-300">
                {store.mediaLoadProgress.percent}%
              </span>
            </div>
            <div className="h-2 bg-[#0d0f14] rounded-full overflow-hidden">
              <div
                className="h-full bg-sky-400 transition-all duration-200"
                style={{ width: `${Math.max(3, store.mediaLoadProgress.percent)}%` }}
              />
            </div>
            <div className="text-[11px] text-slate-400">{store.mediaLoadProgress.message}</div>
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  void cancelMediaLoad();
                  store.setMediaLoadProgress(null);
                }}
                className="h-7 px-3 rounded bg-rose-600 hover:bg-rose-500 text-xs text-white cursor-pointer"
              >
                Abbrechen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Window Native Drag & Drop Overlay when a project is already open */}
      {project && isDraggingFile && (
        <div className="fixed inset-0 z-40 bg-sky-950/75 backdrop-blur-sm border-4 border-dashed border-sky-400 flex items-center justify-center pointer-events-none">
          <div className="text-center space-y-2">
            <UploadCloud className="w-12 h-12 text-sky-300 mx-auto" />
            <div className="text-lg font-bold text-white">
              Videodatei (.mp4 / .mkv) oder .tafelcut zum Laden loslassen
            </div>
          </div>
        </div>
      )}

      {/* Modals */}
      <SetupCheckModal
        open={setupOpen}
        systemCheck={systemCheck}
        checking={checkingSystem}
        models={store.activeModels}
        pullProgress={pullProgress}
        pythonSetupProgress={pythonSetupProgress}
        pythonSetupLogs={pythonSetupLogs}
        autoBackgroundProxyForMp4={autoProxyForMp4}
        cacheStats={cacheStats}
        cleaningCache={cleaningCache}
        appVersion="0.9.3"
        checkingUpdate={checkingUpdate}
        updateCheckMessage={updateCheckMessage}
        availableUpdateVersion={pendingUpdate?.version ?? null}
        onCheckForUpdate={() => void handleManualUpdateCheck()}
        onInstallUpdate={() => {
          setSetupOpen(false);
          setUpdateBannerVisible(true);
          void handleInstallUpdateNow();
        }}
        onCleanupCache={(days, all) => void handleCleanupCache(days, all)}
        onToggleAutoProxyForMp4={handleToggleAutoProxyForMp4}
        onRefresh={runSystemCheck}
        onSetupPythonWorker={handleSetupPythonWorker}
        onOneClickSetupAll={handleOneClickSetupAll}
        onSelectProfile={store.setModelProfile}
        onUpdateCustomModels={(models) => store.updateAnalysisConfig({ models })}
        onPullModel={handlePullModel}
        onClose={handleCloseSetup}
      />

      {project && (
        <TrackConfirmModal
          open={trackConfirmOpen}
          videoPath={project.sourceVideoPath}
          tracks={project.audioTracks}
          scanning={scanningTracks}
          initialSelectedIndices={(() => {
            const preset = appSettings?.trackPresets?.[String(project.audioTracks.length)];
            if (preset && preset.voiceTrackIndices.length > 0) {
              const valid = preset.voiceTrackIndices.filter((idx) =>
                project.audioTracks.some((t) => t.index === idx)
              );
              if (valid.length > 0) return valid;
            }
            if (project.analysisConfig.selectedVoiceTrackIndices?.length > 0) {
              return project.analysisConfig.selectedVoiceTrackIndices;
            }
            const mics = project.audioTracks
              .filter((t) => !t.isDuplicate && !t.isMixSum && t.role === 'mic')
              .map((t) => t.index);
            if (mics.length > 0) return mics;
            return project.audioTracks.slice(0, 1).map((t) => t.index);
          })()}
          initialSpeakerNames={
            appSettings?.trackPresets?.[String(project.audioTracks.length)]?.speakerNames ||
            project.analysisConfig.trackSpeakerNames ||
            {}
          }
          initialNeedsIsolation={
            appSettings?.trackPresets?.[String(project.audioTracks.length)]
              ?.trackNeedsVocalIsolation ||
            project.analysisConfig.trackNeedsVocalIsolation ||
            {}
          }
          initialVocalIsolationMode={project.analysisConfig.vocalIsolationMode || 'mdx_fast'}
          initialEnabledStages={{
            ...DEFAULT_ANALYSIS_STAGES,
            ...(project.analysisConfig.enabledStages || {}),
          }}
          onCancel={() => setTrackConfirmOpen(false)}
          onConfirm={(payload) => void handleConfirmTracksAndAnalyze(payload)}
        />
      )}

      {project && (
        <CutReviewModal
          open={reviewOpen}
          project={project}
          onClose={() => setReviewOpen(false)}
          onUpdateCut={(id, patch) => store.updateCut(id, patch, true)}
          onSeekTimeline={(sec) => {
            store.setPlayheadSec(sec);
            setReviewOpen(false);
          }}
          onShowToast={store.showToast}
        />
      )}

      {project && (
        <HighlightsModal
          open={highlightsOpen}
          project={project}
          onClose={() => setHighlightsOpen(false)}
          onSetHighlights={store.setHighlights}
          onToggleSelected={store.toggleHighlightSelected}
          onUpdateConfig={store.updateHighlightConfig}
          onAutoSelectLimit={store.autoSelectHighlightsUnderLimit}
          onSeekTimeline={(sec) => {
            store.setPlayheadSec(sec);
            setHighlightsOpen(false);
          }}
          onShowToast={store.showToast}
        />
      )}

      {project && (
        <ExportStudioModal
          open={exportOpen}
          project={project}
          exportProgress={store.exportProgress}
          onClose={() => setExportOpen(false)}
          onUpdateExportConfig={store.updateExportConfig}
          onReplaceEpisodeSplits={store.replaceEpisodeSplits}
          onSeekToSplit={(t, id) => {
            store.setPlayheadSec(t);
            store.setSelectedEntity({ type: 'episode', id });
          }}
          onOpenHighlights={() => {
            setExportOpen(false);
            setHighlightsOpen(true);
          }}
          onStartExport={handleStartExport}
          onCancelExport={cancelExport}
          onShowToast={store.showToast}
        />
      )}

      {/* Confirm App Exit Modal */}
      {closeConfirmOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-xl bg-[#151821] border border-[#2a3040] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#252a36] flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-100">Tafelcut wirklich beenden?</h2>
              <button
                type="button"
                disabled={closingApp}
                onClick={() => setCloseConfirmOpen(false)}
                className="p-1 rounded hover:bg-[#222736] text-slate-400 hover:text-slate-200 cursor-pointer disabled:opacity-40"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-5 py-4 space-y-3 text-xs text-slate-300 leading-relaxed">
              <p>
                Alle laufenden Hintergrundprozesse werden sauber beendet und der Programm-Ordner
                wird komplett freigegeben.
              </p>
              {(store.analysisProgress?.status === 'running' ||
                store.exportProgress?.status === 'running' ||
                proxyProgress?.status === 'running') && (
                <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-amber-200 text-[11px]">
                  Hinweis: Es läuft aktuell noch ein aktiver Vorgang (
                  {[
                    store.analysisProgress?.status === 'running' ? 'KI-Analyse' : null,
                    store.exportProgress?.status === 'running' ? 'Export' : null,
                    proxyProgress?.status === 'running' ? 'Proxy-Erstellung' : null,
                  ]
                    .filter(Boolean)
                    .join(', ')}
                  ). Dieser wird beim Beenden abgebrochen.
                </div>
              )}
            </div>
            <div className="px-5 py-3.5 bg-[#11131a] border-t border-[#252a36] flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={closingApp}
                onClick={() => setCloseConfirmOpen(false)}
                className="px-3.5 py-1.5 rounded-lg bg-[#1d2230] hover:bg-[#252b3d] border border-[#30374a] text-xs text-slate-200 cursor-pointer disabled:opacity-40"
              >
                Abbrechen
              </button>
              <button
                type="button"
                disabled={closingApp}
                onClick={async () => {
                  setClosingApp(true);
                  try {
                    const cur = projectRef.current;
                    if (cur) {
                      await autosaveProject(cur);
                    }
                  } catch {
                    // ignore autosave error on exit
                  }
                  await confirmAppExit();
                }}
                className="px-4 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-medium text-white cursor-pointer disabled:opacity-50"
              >
                {closingApp ? 'Beende Prozesse…' : 'Ja, beenden'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Auto-Update Notification */}
      {pendingUpdate && updateBannerVisible && (
        <UpdateNotification
          update={pendingUpdate}
          isBusy={
            store.analysisProgress?.status === 'running' ||
            store.exportProgress?.status === 'running' ||
            proxyProgress?.status === 'running'
          }
          busyReason={
            [
              store.analysisProgress?.status === 'running' ? 'die KI-Analyse' : null,
              store.exportProgress?.status === 'running' ? 'ein Export' : null,
              proxyProgress?.status === 'running' ? 'die Proxy-Erstellung' : null,
            ]
              .filter(Boolean)
              .join(' & ') || undefined
          }
          installing={installingUpdate}
          progress={updateProgress}
          errorMsg={updateError}
          onInstallNow={() => void handleInstallUpdateNow()}
          onInstallLater={() => {
            dismissedUpdateVersionRef.current = pendingUpdate.version;
            setUpdateBannerVisible(false);
          }}
        />
      )}

      {/* Interactive 8-Step Spotlight Click-Tour */}
      <SpotlightTour open={tourOpen} onClose={handleCloseTour} />

      {/* Toast Notification */}
      {store.toastMessage && (
        <div className="fixed bottom-4 right-4 z-50 px-3.5 py-2 rounded-lg bg-[#1a1f2b] border border-sky-500/50 text-xs text-slate-100 shadow-xl">
          {store.toastMessage}
        </div>
      )}
    </div>
  );
}

export default App;
