import { useCallback, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_HIGHLIGHT_CONFIG,
  MODEL_PROFILES,
  type ActivityLogItem,
  type AnalysisConfig,
  type AnalysisProgressEvent,
  type CutCategory,
  type CutSegment,
  type EpisodeSplit,
  type ExportConfig,
  type ExportProgressEvent,
  type HighlightClip,
  type HighlightConfig,
  type MediaLoadProgressEvent,
  type ModelProfileId,
  type ModelSelection,
  type ProjectState,
  type RedZone,
  type SelectedEntity,
  type TimelineTool,
} from '../types/project';
import {
  computeEffectiveCuts,
  computeProjectStats,
  formatTimecode,
} from '../utils/timelineMath';
import {
  LIVE_CUT_FILTER_KEYS,
  recomputeCutsForConfig,
} from '../utils/cutPresets';
import { applyPausePaddingToCuts } from '../utils/pausePadding';

interface HistorySnapshot {
  cuts: CutSegment[];
  redZones: RedZone[];
  episodeSplits: EpisodeSplit[];
}

export function useProjectStore() {
  const [project, setProject] = useState<ProjectState | null>(null);
  const [defaultModels, setDefaultModels] = useState<ModelSelection>({
    ...MODEL_PROFILES.turbo,
  });
  const [undoStack, setUndoStack] = useState<HistorySnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<HistorySnapshot[]>([]);
  const [playheadSec, setPlayheadSec] = useState<number>(0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [previewSkipCuts, setPreviewSkipCuts] = useState<boolean>(true);
  const [audioSourceMode, setAudioSourceMode] = useState<'original' | 'vocals'>('original');
  const [activeTool, setActiveTool] = useState<TimelineTool>('select');
  const [zoomPxPerSec, setZoomPxPerSec] = useState<number>(1.8);
  const [snapEnabled, setSnapEnabled] = useState<boolean>(true);
  const [selectedEntity, setSelectedEntity] = useState<SelectedEntity>(null);
  const [isDirty, setIsDirty] = useState<boolean>(false);
  const [mediaLoadProgress, setMediaLoadProgress] = useState<MediaLoadProgressEvent | null>(null);
  const [analysisProgress, setAnalysisProgress] = useState<AnalysisProgressEvent | null>(null);
  const [analysisStartedAtMs, setAnalysisStartedAtMs] = useState<number | null>(null);
  const [stageStartedAtMs, setStageStartedAtMs] = useState<number | null>(null);
  const [activityLog, setActivityLog] = useState<ActivityLogItem[]>([]);
  const [exportProgress, setExportProgress] = useState<ExportProgressEvent | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);

  const addActivityEntry = useCallback(
    (stage: number, text: string, kind: ActivityLogItem['kind'] = 'info') => {
      const now = new Date();
      const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
      setActivityLog((prev) => {
        if (prev.length > 0 && prev[prev.length - 1].text === text) return prev;
        return [
          ...prev.slice(-120),
          {
            id: `log-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
            timestamp: ts,
            stage,
            text,
            kind,
          },
        ];
      });
    },
    []
  );

  const clearActivityLog = useCallback(() => {
    setActivityLog([]);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMessage(null), 4000);
  }, []);

  const commitWithHistory = useCallback((updater: (prev: ProjectState) => ProjectState) => {
    setProject((prev) => {
      if (!prev) return prev;
      const snapshot: HistorySnapshot = {
        cuts: prev.cuts,
        redZones: prev.redZones,
        episodeSplits: prev.episodeSplits,
      };
      setUndoStack((u) => [...u.slice(-49), snapshot]);
      setRedoStack([]);
      setIsDirty(true);
      return {
        ...updater(prev),
        updatedAt: new Date().toISOString(),
      };
    });
  }, []);

  const undo = useCallback(() => {
    setUndoStack((prevUndo) => {
      if (prevUndo.length === 0) return prevUndo;
      const last = prevUndo[prevUndo.length - 1];
      setProject((curr) => {
        if (!curr) return curr;
        setRedoStack((r) => [
          ...r,
          { cuts: curr.cuts, redZones: curr.redZones, episodeSplits: curr.episodeSplits },
        ]);
        return {
          ...curr,
          cuts: last.cuts,
          redZones: last.redZones,
          episodeSplits: last.episodeSplits,
        };
      });
      setIsDirty(true);
      showToast('Rückgängig gemacht');
      return prevUndo.slice(0, -1);
    });
  }, [showToast]);

  const redo = useCallback(() => {
    setRedoStack((prevRedo) => {
      if (prevRedo.length === 0) return prevRedo;
      const next = prevRedo[prevRedo.length - 1];
      setProject((curr) => {
        if (!curr) return curr;
        setUndoStack((u) => [
          ...u,
          { cuts: curr.cuts, redZones: curr.redZones, episodeSplits: curr.episodeSplits },
        ]);
        return {
          ...curr,
          cuts: next.cuts,
          redZones: next.redZones,
          episodeSplits: next.episodeSplits,
        };
      });
      setIsDirty(true);
      showToast('Wiederhergestellt');
      return prevRedo.slice(0, -1);
    });
  }, [showToast]);

  const loadProjectState = useCallback(
    (nextProject: ProjectState) => {
      const withModels: ProjectState = {
        ...nextProject,
        analysisConfig: {
          ...nextProject.analysisConfig,
          models: nextProject.analysisConfig?.models || defaultModels,
        },
      };
      setProject(withModels);
      setDefaultModels(withModels.analysisConfig.models);
      setUndoStack([]);
      setRedoStack([]);
      setPlayheadSec(0);
      setIsPlaying(false);
      setPlaybackRate(1);
      setSelectedEntity(withModels.cuts[0] ? { type: 'cut', id: withModels.cuts[0].id } : null);
      setIsDirty(false);
      setErrorBanner(null);
      setExportProgress(null);
      setAnalysisProgress(null);
      setAnalysisStartedAtMs(null);
      setStageStartedAtMs(null);
      setActivityLog([]);
    },
    [defaultModels]
  );

  const updateProjectDirect = useCallback((patch: Partial<ProjectState>) => {
    setProject((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        ...patch,
        updatedAt: new Date().toISOString(),
      };
    });
  }, []);

  const updateAnalysisConfig = useCallback((patch: Partial<AnalysisConfig>) => {
    if (patch.models) {
      setDefaultModels(patch.models);
    }
    const shouldRecompute = LIVE_CUT_FILTER_KEYS.some((k) => k in patch);
    setProject((prev) => {
      if (!prev) return prev;
      const nextCfg: AnalysisConfig = { ...prev.analysisConfig, ...patch };
      return {
        ...prev,
        analysisConfig: nextCfg,
        cuts: shouldRecompute ? recomputeCutsForConfig(prev.cuts, nextCfg, false) : prev.cuts,
        updatedAt: new Date().toISOString(),
      };
    });
    setIsDirty(true);
  }, []);

  const resetCutPresetOverrides = useCallback(() => {
    commitWithHistory((prev) => ({
      ...prev,
      cuts: recomputeCutsForConfig(prev.cuts, prev.analysisConfig, true),
    }));
    showToast('Alle KI-Schnitte auf das aktuelle Preset zurückgesetzt');
  }, [commitWithHistory, showToast]);

  const applyCutPresetScoped = useCallback(
    (preset: AnalysisConfig['cutPreset'], scope: 'from_playhead' | 'all', fromSec: number) => {
      if (!preset) return;
      commitWithHistory((prev) => {
        const nextCfg: AnalysisConfig = { ...prev.analysisConfig, cutPreset: preset };
        if (scope === 'all') {
          return {
            ...prev,
            analysisConfig: nextCfg,
            cuts: recomputeCutsForConfig(prev.cuts, nextCfg, false),
          };
        }
        const before = prev.cuts.filter((c) => c.start < fromSec - 0.1);
        const after = prev.cuts.filter((c) => c.start >= fromSec - 0.1);
        const updatedAfter = recomputeCutsForConfig(after, nextCfg, false);
        return {
          ...prev,
          analysisConfig: nextCfg,
          cuts: [...before, ...updatedAfter].sort((a, b) => a.start - b.start),
        };
      });
      const label =
        preset === 'gentle' ? 'Sanft' : preset === 'tight' ? 'Straff' : 'Ausgewogen';
      showToast(
        scope === 'from_playhead'
          ? `Preset „${label}“ ab ${formatTimecode(fromSec)} angewendet (davor unberührt)`
          : `Preset „${label}“ auf das ganze Video angewendet`
      );
    },
    [commitWithHistory, showToast]
  );

  const applyPausePadding = useCallback(
    (
      preSec: number,
      postSec: number,
      scope: 'from_playhead' | 'all',
      fromSec: number,
      recordHistory: boolean
    ) => {
      const fn = (prev: ProjectState): ProjectState => {
        const nextCfg: AnalysisConfig = {
          ...prev.analysisConfig,
          prePaddingMs: Math.round(Math.max(0, Math.min(5, preSec)) * 1000),
          postPaddingMs: Math.round(Math.max(0, Math.min(5, postSec)) * 1000),
        };
        const nextCuts = applyPausePaddingToCuts(
          prev.cuts,
          prev.transcript,
          nextCfg,
          preSec,
          postSec,
          scope === 'from_playhead' ? fromSec : null,
          prev.durationSec
        );
        return {
          ...prev,
          analysisConfig: nextCfg,
          cuts: nextCuts,
          updatedAt: new Date().toISOString(),
        };
      };
      if (recordHistory) {
        commitWithHistory(fn);
      } else {
        setProject((prev) => (prev ? fn(prev) : prev));
        setIsDirty(true);
      }
    },
    [commitWithHistory]
  );

  const lockCutsBeforePlayhead = useCallback(
    (fromSec: number) => {
      let lockedCount = 0;
      commitWithHistory((prev) => ({
        ...prev,
        cuts: prev.cuts.map((c) => {
          if (c.source === 'ai' && c.end <= fromSec + 0.5 && (!c.userOverride || !c.reviewed)) {
            lockedCount += 1;
            return { ...c, userOverride: true, reviewed: true };
          }
          return c;
        }),
      }));
      showToast(
        lockedCount > 0
          ? `${lockedCount} Schnitte bis ${formatTimecode(fromSec)} als fertig geschützt`
          : `Alle Schnitte bis ${formatTimecode(fromSec)} waren bereits geschützt`
      );
    },
    [commitWithHistory, showToast]
  );

  const setModelProfile = useCallback((profile: ModelProfileId) => {
    const nextModels =
      profile === 'custom'
        ? { ...defaultModels, profile: 'custom' as const }
        : { ...MODEL_PROFILES[profile] };
    setDefaultModels(nextModels);
    setProject((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        analysisConfig: {
          ...prev.analysisConfig,
          models:
            profile === 'custom'
              ? { ...prev.analysisConfig.models, profile: 'custom' }
              : { ...MODEL_PROFILES[profile] },
        },
      };
    });
    setIsDirty(true);
  }, [defaultModels]);

  const updateExportConfig = useCallback((patch: Partial<ExportConfig>) => {
    setProject((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        exportConfig: { ...prev.exportConfig, ...patch },
      };
    });
    setIsDirty(true);
  }, []);

  const addCut = useCallback(
    (start: number, end: number, category: CutCategory = 'manual') => {
      if (!project) return null;
      const s = Math.max(0, Math.min(start, end));
      const e = Math.min(project.durationSec, Math.max(start, end));
      if (e - s < 0.25) return null;
      const newCut: CutSegment = {
        id: `cut-m-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        start: Number(s.toFixed(2)),
        end: Number(e.toFixed(2)),
        category,
        source: 'manual',
        enabled: true,
        confidence: 1.0,
        reason: 'Manuell in der Timeline markierter Schnittbereich.',
        transcriptExcerpt: '(Manueller Schnitt)',
        visualCheckMethod: 'none',
      };
      commitWithHistory((prev) => ({
        ...prev,
        cuts: [...prev.cuts, newCut].sort((a, b) => a.start - b.start),
      }));
      setSelectedEntity({ type: 'cut', id: newCut.id });
      return newCut;
    },
    [commitWithHistory, project]
  );

  const updateCut = useCallback(
    (id: string, patch: Partial<CutSegment>, recordHistory = true) => {
      const fn = (prev: ProjectState): ProjectState => ({
        ...prev,
        cuts: prev.cuts.map((c) => {
          if (c.id !== id) return c;
          const nextPatch: Partial<CutSegment> = { ...patch };
          // Protect manual enable/disable toggles on AI cuts during preset switches
          if (
            c.source === 'ai' &&
            patch.enabled !== undefined &&
            patch.userOverride === undefined
          ) {
            nextPatch.userOverride = true;
          }
          return { ...c, ...nextPatch };
        }),
      });
      if (recordHistory) {
        commitWithHistory(fn);
      } else {
        setProject((prev) => (prev ? fn(prev) : prev));
        setIsDirty(true);
      }
    },
    [commitWithHistory]
  );

  const deleteCut = useCallback(
    (id: string) => {
      commitWithHistory((prev) => ({
        ...prev,
        cuts: prev.cuts.filter((c) => c.id !== id),
      }));
      setSelectedEntity((sel) => (sel?.type === 'cut' && sel.id === id ? null : sel));
    },
    [commitWithHistory]
  );

  const splitCutAt = useCallback(
    (cutId: string, timeSec: number) => {
      if (!project) return;
      const target = project.cuts.find((c) => c.id === cutId);
      if (!target || timeSec <= target.start + 0.3 || timeSec >= target.end - 0.3) return;
      const left: CutSegment = { ...target, end: Number(timeSec.toFixed(2)) };
      const right: CutSegment = {
        ...target,
        id: `${target.id}-split-${Date.now()}`,
        start: Number(timeSec.toFixed(2)),
      };
      commitWithHistory((prev) => ({
        ...prev,
        cuts: prev.cuts
          .flatMap((c) => (c.id === cutId ? [left, right] : [c]))
          .sort((a, b) => a.start - b.start),
      }));
      setSelectedEntity({ type: 'cut', id: right.id });
    },
    [commitWithHistory, project]
  );

  const mergeAdjacentCuts = useCallback(
    (leftId: string, rightId: string) => {
      commitWithHistory((prev) => {
        const a = prev.cuts.find((c) => c.id === leftId);
        const b = prev.cuts.find((c) => c.id === rightId);
        if (!a || !b) return prev;
        const merged: CutSegment = {
          ...a,
          start: Number(Math.min(a.start, b.start).toFixed(2)),
          end: Number(Math.max(a.end, b.end).toFixed(2)),
          enabled: a.enabled || b.enabled,
          userOverride: true,
          rawStart: undefined,
          rawEnd: undefined,
          collapsedByPadding: false,
          reason:
            a.reason === b.reason
              ? a.reason
              : `Zusammengeführt: ${a.reason.slice(0, 60)} + ${b.reason.slice(0, 60)}`,
        };
        return {
          ...prev,
          cuts: prev.cuts
            .filter((c) => c.id !== leftId && c.id !== rightId)
            .concat(merged)
            .sort((x, y) => x.start - y.start),
        };
      });
      setSelectedEntity({ type: 'cut', id: leftId });
      showToast('Zwei Schnitte sauber miteinander verbunden');
    },
    [commitWithHistory, showToast]
  );

  const addRedZone = useCallback(
    (start: number, end: number, label = 'Red Zone (Sperrzone)') => {
      if (!project) return null;
      const s = Math.max(0, Math.min(start, end));
      const e = Math.min(project.durationSec, Math.max(start, end));
      if (e - s < 0.5) return null;
      const rz: RedZone = {
        id: `rz-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        start: Number(s.toFixed(2)),
        end: Number(e.toFixed(2)),
        label,
      };
      commitWithHistory((prev) => ({
        ...prev,
        redZones: [...prev.redZones, rz].sort((a, b) => a.start - b.start),
      }));
      setSelectedEntity({ type: 'redzone', id: rz.id });
      showToast('Red Zone gesetzt – KI-Schnitte werden dort blockiert');
      return rz;
    },
    [commitWithHistory, project, showToast]
  );

  const updateRedZone = useCallback(
    (id: string, patch: Partial<RedZone>, recordHistory = true) => {
      const fn = (prev: ProjectState): ProjectState => ({
        ...prev,
        redZones: prev.redZones.map((rz) => (rz.id === id ? { ...rz, ...patch } : rz)),
      });
      if (recordHistory) {
        commitWithHistory(fn);
      } else {
        setProject((prev) => (prev ? fn(prev) : prev));
        setIsDirty(true);
      }
    },
    [commitWithHistory]
  );

  const deleteRedZone = useCallback(
    (id: string) => {
      commitWithHistory((prev) => ({
        ...prev,
        redZones: prev.redZones.filter((rz) => rz.id !== id),
      }));
      setSelectedEntity((sel) => (sel?.type === 'redzone' && sel.id === id ? null : sel));
    },
    [commitWithHistory]
  );

  const addEpisodeSplit = useCallback(
    (time: number, title?: string, reason?: string) => {
      if (!project) return null;
      const clamped = Math.max(5, Math.min(project.durationSec - 5, time));
      const ep: EpisodeSplit = {
        id: `ep-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        time: Number(clamped.toFixed(2)),
        title: title || `Folge ${project.episodeSplits.length + 1}`,
        reason: reason || 'Manuell gesetzte Folgen-Trennlinie',
        source: 'manual',
      };
      commitWithHistory((prev) => ({
        ...prev,
        episodeSplits: [...prev.episodeSplits, ep].sort((a, b) => a.time - b.time),
      }));
      setSelectedEntity({ type: 'episode', id: ep.id });
      return ep;
    },
    [commitWithHistory, project]
  );

  const updateEpisodeSplit = useCallback(
    (id: string, patch: Partial<EpisodeSplit>, recordHistory = true) => {
      const fn = (prev: ProjectState): ProjectState => ({
        ...prev,
        episodeSplits: prev.episodeSplits
          .map((ep) => (ep.id === id ? { ...ep, ...patch } : ep))
          .sort((a, b) => a.time - b.time),
      });
      if (recordHistory) {
        commitWithHistory(fn);
      } else {
        setProject((prev) => (prev ? fn(prev) : prev));
        setIsDirty(true);
      }
    },
    [commitWithHistory]
  );

  const replaceEpisodeSplits = useCallback(
    (splits: EpisodeSplit[]) => {
      commitWithHistory((prev) => ({
        ...prev,
        episodeSplits: [...splits].sort((a, b) => a.time - b.time),
      }));
    },
    [commitWithHistory]
  );

  const deleteEpisodeSplit = useCallback(
    (id: string) => {
      commitWithHistory((prev) => ({
        ...prev,
        episodeSplits: prev.episodeSplits.filter((ep) => ep.id !== id),
      }));
      setSelectedEntity((sel) => (sel?.type === 'episode' && sel.id === id ? null : sel));
    },
    [commitWithHistory]
  );

  const deleteSelectedEntity = useCallback(() => {
    if (!selectedEntity) return;
    if (selectedEntity.type === 'cut') deleteCut(selectedEntity.id);
    if (selectedEntity.type === 'redzone') deleteRedZone(selectedEntity.id);
    if (selectedEntity.type === 'episode') deleteEpisodeSplit(selectedEntity.id);
  }, [deleteCut, deleteEpisodeSplit, deleteRedZone, selectedEntity]);

  const setHighlights = useCallback((highlights: HighlightClip[]) => {
    setProject((prev) =>
      prev ? { ...prev, highlights, updatedAt: new Date().toISOString() } : prev
    );
    setIsDirty(true);
  }, []);

  const renameProject = useCallback((newName: string) => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    setProject((prev) =>
      prev && prev.name !== trimmed
        ? { ...prev, name: trimmed, updatedAt: new Date().toISOString() }
        : prev
    );
    setIsDirty(true);
  }, []);

  const toggleHighlightSelected = useCallback((id: string) => {
    setProject((prev) => {
      if (!prev) return prev;
      const list = prev.highlights ?? [];
      return {
        ...prev,
        highlights: list.map((h) => (h.id === id ? { ...h, selected: !h.selected } : h)),
        updatedAt: new Date().toISOString(),
      };
    });
    setIsDirty(true);
  }, []);

  const updateHighlightClip = useCallback((id: string, patch: Partial<HighlightClip>) => {
    setProject((prev) => {
      if (!prev) return prev;
      const list = prev.highlights ?? [];
      return {
        ...prev,
        highlights: list.map((h) => (h.id === id ? { ...h, ...patch } : h)),
        updatedAt: new Date().toISOString(),
      };
    });
    setIsDirty(true);
  }, []);

  const updateHighlightConfig = useCallback((patch: Partial<HighlightConfig>) => {
    setProject((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        highlightConfig: {
          ...DEFAULT_HIGHLIGHT_CONFIG,
          ...(prev.highlightConfig || {}),
          ...patch,
        },
        updatedAt: new Date().toISOString(),
      };
    });
    setIsDirty(true);
  }, []);

  const autoSelectHighlightsUnderLimit = useCallback((maxSec = 60) => {
    setProject((prev) => {
      if (!prev) return prev;
      const list = prev.highlights ?? [];
      const ranked = [...list].sort((a, b) => b.score - a.score);
      const keepIds = new Set<string>();
      let acc = 0;
      for (const c of ranked) {
        const dur = Math.max(0, c.end - c.start);
        if (acc + dur <= maxSec) {
          keepIds.add(c.id);
          acc += dur;
        }
      }
      return {
        ...prev,
        highlights: list.map((h) => ({ ...h, selected: keepIds.has(h.id) })),
        updatedAt: new Date().toISOString(),
      };
    });
    setIsDirty(true);
  }, []);

  const effectiveCuts = useMemo(
    () =>
      project
        ? computeEffectiveCuts(project.cuts, project.redZones)
        : computeEffectiveCuts([], []),
    [project]
  );

  const stats = useMemo(
    () =>
      project
        ? computeProjectStats(
            project.durationSec,
            project.cuts,
            project.redZones,
            project.episodeSplits
          )
        : computeProjectStats(0, [], [], []),
    [project]
  );

  const activeModels = project ? project.analysisConfig.models : defaultModels;

  return {
    project,
    activeModels,
    setDefaultModels,
    stats,
    effectiveCuts,
    canUndo: undoStack.length > 0,
    canRedo: redoStack.length > 0,
    playheadSec,
    setPlayheadSec,
    isPlaying,
    setIsPlaying,
    playbackRate,
    setPlaybackRate,
    previewSkipCuts,
    setPreviewSkipCuts,
    audioSourceMode,
    setAudioSourceMode,
    activeTool,
    setActiveTool,
    zoomPxPerSec,
    setZoomPxPerSec,
    snapEnabled,
    setSnapEnabled,
    selectedEntity,
    setSelectedEntity,
    isDirty,
    setIsDirty,
    mediaLoadProgress,
    setMediaLoadProgress,
    analysisProgress,
    setAnalysisProgress,
    analysisStartedAtMs,
    setAnalysisStartedAtMs,
    stageStartedAtMs,
    setStageStartedAtMs,
    activityLog,
    addActivityEntry,
    clearActivityLog,
    exportProgress,
    setExportProgress,
    errorBanner,
    setErrorBanner,
    toastMessage,
    showToast,
    undo,
    redo,
    loadProjectState,
    updateProjectDirect,
    updateAnalysisConfig,
    resetCutPresetOverrides,
    applyCutPresetScoped,
    applyPausePadding,
    lockCutsBeforePlayhead,
    setModelProfile,
    updateExportConfig,
    addCut,
    updateCut,
    deleteCut,
    splitCutAt,
    mergeAdjacentCuts,
    addRedZone,
    updateRedZone,
    deleteRedZone,
    addEpisodeSplit,
    updateEpisodeSplit,
    replaceEpisodeSplits,
    deleteEpisodeSplit,
    deleteSelectedEntity,
    renameProject,
    setHighlights,
    toggleHighlightSelected,
    updateHighlightClip,
    updateHighlightConfig,
    autoSelectHighlightsUnderLimit,
  };
}
