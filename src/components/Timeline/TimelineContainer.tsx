import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Flag,
  Layers,
  Link2,
  Magnet,
  Maximize2,
  Mic,
  MousePointer,
  Redo2,
  Scissors,
  Shield,
  Trash2,
  Undo2,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  CutSegment,
  EpisodeSplit,
  ProjectState,
  RedZone,
  SelectedEntity,
  TimelineTool,
} from '../../types/project';
import {
  CATEGORY_LABELS,
  computeEffectiveCuts,
  formatDurationHuman,
  formatTimecodeShort,
} from '../../utils/timelineMath';
import {
  buildCompactLayout,
  clampCutWithoutOverlap,
  compactToSource,
  findMergeableCutPairs,
  sourceToCompact,
} from '../../utils/rippleTimeline';
import { TranscriptTrack } from './TranscriptTrack';
import { WaveformCanvas } from './WaveformCanvas';

interface TimelineContainerProps {
  project: ProjectState;
  playheadSec: number;
  activeTool: TimelineTool;
  zoomPxPerSec: number;
  snapEnabled: boolean;
  audioSourceMode: 'original' | 'vocals';
  selectedEntity: SelectedEntity;
  canUndo: boolean;
  canRedo: boolean;
  markInSec: number | null;
  markOutSec: number | null;
  onClearMarkRange: () => void;
  onCutMarkRange: () => void;
  onPlayheadChange: (sec: number) => void;
  onSetTool: (tool: TimelineTool) => void;
  onSetZoom: (zoom: number) => void;
  onToggleSnap: () => void;
  onSetAudioSourceMode: (mode: 'original' | 'vocals') => void;
  onSelectEntity: (entity: SelectedEntity) => void;
  onUndo: () => void;
  onRedo: () => void;
  onAddCut: (start: number, end: number) => void;
  onUpdateCut: (id: string, patch: Partial<CutSegment>, recordHistory?: boolean) => void;
  onSplitCutAt: (cutId: string, timeSec: number) => void;
  onMergeCuts: (leftId: string, rightId: string) => void;
  onAddRedZone: (start: number, end: number) => void;
  onUpdateRedZone: (id: string, patch: Partial<RedZone>, recordHistory?: boolean) => void;
  onAddEpisodeSplit: (time: number) => void;
  onUpdateEpisodeSplit: (id: string, patch: Partial<EpisodeSplit>, recordHistory?: boolean) => void;
  onDeleteSelected: () => void;
}

type TrackScale = 'sm' | 'md' | 'lg';
const WAVE_HEIGHT_BY_SCALE: Record<TrackScale, number> = {
  sm: 72,
  md: 112,
  lg: 156,
};

type DragState =
  | { kind: 'scrub' }
  | { kind: 'create_cut'; anchorSec: number; currentSec: number }
  | { kind: 'create_redzone'; anchorSec: number; currentSec: number }
  | {
      kind: 'cut_move' | 'cut_left' | 'cut_right';
      id: string;
      startX: number;
      origStart: number;
      origEnd: number;
    }
  | {
      kind: 'ripple_cut_left' | 'ripple_cut_right';
      cutId: string;
      startX: number;
      origStart: number;
      origEnd: number;
    }
  | {
      kind: 'rz_move' | 'rz_left' | 'rz_right';
      id: string;
      startX: number;
      origStart: number;
      origEnd: number;
    }
  | { kind: 'ep_move'; id: string; startX: number; origTime: number };

const HEADER_WIDTH = 168;

export function TimelineContainer({
  project,
  playheadSec,
  activeTool,
  zoomPxPerSec,
  snapEnabled,
  audioSourceMode,
  selectedEntity,
  canUndo,
  canRedo,
  markInSec,
  markOutSec,
  onClearMarkRange,
  onCutMarkRange,
  onPlayheadChange,
  onSetTool,
  onSetZoom,
  onToggleSnap,
  onSetAudioSourceMode,
  onSelectEntity,
  onUndo,
  onRedo,
  onAddCut,
  onUpdateCut,
  onSplitCutAt,
  onMergeCuts,
  onAddRedZone,
  onUpdateRedZone,
  onAddEpisodeSplit,
  onUpdateEpisodeSplit,
  onDeleteSelected,
}: TimelineContainerProps) {
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(1000);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [viewMode, setViewMode] = useState<'compact' | 'source'>('compact');
  const [trackScale, setTrackScale] = useState<TrackScale>('md');
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [razorAnchorSec, setRazorAnchorSec] = useState<number | null>(null);
  const [hoveredPinId, setHoveredPinId] = useState<string | null>(null);

  const waveHeight = WAVE_HEIGHT_BY_SCALE[trackScale];

  const effective = useMemo(
    () => computeEffectiveCuts(project.cuts, project.redZones),
    [project.cuts, project.redZones]
  );

  const compactLayout = useMemo(
    () => buildCompactLayout(project.durationSec, project.cuts, project.redZones),
    [project.cuts, project.durationSec, project.redZones]
  );

  const mergeablePairs = useMemo(
    () => findMergeableCutPairs(project.cuts, 1.0),
    [project.cuts]
  );

  const inactiveCuts = useMemo(
    () => project.cuts.filter((c) => !c.enabled && !c.collapsedByPadding),
    [project.cuts]
  );

  const displayDurationSec =
    viewMode === 'compact' ? compactLayout.netDurationSec : project.durationSec;

  // True NLE Virtual Viewport: DOM never exceeds viewportWidth (~1600 px), so we can safely
  // zoom up to 35 px/s even on 6h+ recordings without EVER crashing WebView2's GPU compositor!
  const minSafeZoom = Math.min(
    0.15,
    Math.max(0.03, (viewportWidth - 60) / Math.max(1, displayDurationSec))
  );
  const maxSafeZoom = 35;
  const effectiveZoom = Math.max(minSafeZoom, Math.min(maxSafeZoom, zoomPxPerSec));

  const totalContentWidthPx = Math.max(
    viewportWidth,
    Math.ceil(displayDurationSec * effectiveZoom) + 140
  );
  const maxScrollLeft = Math.max(0, totalContentWidthPx - viewportWidth);
  const clampedScrollLeft = Math.max(0, Math.min(maxScrollLeft, scrollLeft));

  const visLeft = clampedScrollLeft - 180;
  const visRight = clampedScrollLeft + viewportWidth + 180;

  const setVirtualScrollLeft = (next: number) => {
    setScrollLeft(Math.max(0, Math.min(maxScrollLeft, next)));
  };

  // Logarithmic slider helpers (0..100 -> minSafeZoom..maxSafeZoom) for smooth zooming at any duration
  const zoomToSlider = (z: number): number => {
    const ratio = maxSafeZoom / Math.max(0.001, minSafeZoom);
    if (ratio <= 1.01) return 0;
    const clamped = Math.max(minSafeZoom, Math.min(maxSafeZoom, z));
    return Math.round((Math.log(clamped / minSafeZoom) / Math.log(ratio)) * 100);
  };
  const sliderToZoom = (val: number): number => {
    const ratio = maxSafeZoom / Math.max(0.001, minSafeZoom);
    const t = Math.max(0, Math.min(1, val / 100));
    return minSafeZoom * Math.pow(ratio, t);
  };

  // Keep playhead roughly anchored in viewport when changing zoom via slider or +/- buttons
  const applyZoomAnchored = (nextRaw: number, anchorClientX?: number) => {
    const nextZoom = Math.max(minSafeZoom, Math.min(maxSafeZoom, nextRaw));
    const el = scrollContainerRef.current;
    if (el && effectiveZoom > 0) {
      const rect = el.getBoundingClientRect();
      const anchorX =
        anchorClientX !== undefined
          ? Math.max(0, Math.min(el.clientWidth, anchorClientX - rect.left))
          : Math.max(0, Math.min(el.clientWidth, timeToX(playheadSec) - clampedScrollLeft));
      const timeAtAnchor = (clampedScrollLeft + anchorX) / effectiveZoom;
      const nextMaxScroll = Math.max(
        0,
        Math.ceil(displayDurationSec * nextZoom) + 140 - viewportWidth
      );
      onSetZoom(nextZoom);
      setScrollLeft(Math.max(0, Math.min(nextMaxScroll, timeAtAnchor * nextZoom - anchorX)));
    } else {
      onSetZoom(nextZoom);
    }
  };

  // Fast O(1) pin lookup maps for Ripple-Trim handles (avoids O(N^2) scan on 500+ clips)
  const pinMaps = useMemo(() => {
    const byEnd = new Map<number, (typeof compactLayout.pins)[number]>();
    const byStart = new Map<number, (typeof compactLayout.pins)[number]>();
    for (const p of compactLayout.pins) {
      byEnd.set(Math.round(p.sourceEnd * 10), p);
      byStart.set(Math.round(p.sourceStart * 10), p);
    }
    return { byEnd, byStart };
  }, [compactLayout.pins]);

  const timeToX = (sourceSec: number): number => {
    if (viewMode === 'compact') {
      return sourceToCompact(sourceSec, compactLayout) * effectiveZoom;
    }
    return sourceSec * effectiveZoom;
  };

  const xToSourceTime = (xPx: number): number => {
    const t = Math.max(0, xPx / effectiveZoom);
    if (viewMode === 'compact') {
      return compactToSource(t, compactLayout);
    }
    return Math.max(0, Math.min(project.durationSec, t));
  };

  // Clear razor anchor when switching tools
  useEffect(() => {
    if (activeTool !== 'razor') setRazorAnchorSec(null);
  }, [activeTool]);

  // Measure viewport width
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const update = () => setViewportWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Keep playhead in view when playing
  useEffect(() => {
    if (dragState) return;
    const x = timeToX(playheadSec);
    if (x > clampedScrollLeft + viewportWidth - 40) {
      setVirtualScrollLeft(x - viewportWidth * 0.25);
    } else if (x < clampedScrollLeft) {
      setVirtualScrollLeft(x - viewportWidth * 0.25);
    }
  }, [playheadSec, effectiveZoom, dragState, viewMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const snapSourceTime = (sec: number): number => {
    const clamped = Math.max(0, Math.min(project.durationSec, sec));
    if (!snapEnabled) return clamped;
    const thresholdSec = 8 / effectiveZoom;
    const candidates: number[] = [playheadSec];
    for (const c of project.cuts) candidates.push(c.start, c.end);
    for (const rz of project.redZones) candidates.push(rz.start, rz.end);
    for (const ep of project.episodeSplits) candidates.push(ep.time);

    let best = clamped;
    let bestDiff = thresholdSec;
    for (const cand of candidates) {
      const diff = Math.abs(cand - clamped);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = cand;
      }
    }
    return best;
  };

  const clientXToSourceTime = (clientX: number): number => {
    const el = scrollContainerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + clampedScrollLeft;
    return xToSourceTime(x);
  };

  // Global mouse move/up for timeline drag interactions (with strict No-Overlap collision guard!)
  useEffect(() => {
    if (!dragState) return;

    const handleMove = (e: MouseEvent) => {
      if (dragState.kind === 'scrub') {
        onPlayheadChange(clientXToSourceTime(e.clientX));
      } else if (dragState.kind === 'create_cut' || dragState.kind === 'create_redzone') {
        const cur = snapSourceTime(clientXToSourceTime(e.clientX));
        setDragState({ ...dragState, currentSec: cur });
      } else if (
        dragState.kind === 'cut_move' ||
        dragState.kind === 'cut_left' ||
        dragState.kind === 'cut_right'
      ) {
        const dxSec = (e.clientX - dragState.startX) / zoomPxPerSec;
        if (dragState.kind === 'cut_move') {
          const dur = dragState.origEnd - dragState.origStart;
          const clamped = clampCutWithoutOverlap(
            dragState.id,
            dragState.origStart + dxSec,
            dragState.origStart + dxSec + dur,
            project.cuts,
            project.durationSec
          );
          onUpdateCut(dragState.id, { start: clamped.start, end: clamped.end }, false);
        } else if (dragState.kind === 'cut_left') {
          const clamped = clampCutWithoutOverlap(
            dragState.id,
            dragState.origStart + dxSec,
            dragState.origEnd,
            project.cuts,
            project.durationSec
          );
          onUpdateCut(dragState.id, { start: clamped.start }, false);
        } else {
          const clamped = clampCutWithoutOverlap(
            dragState.id,
            dragState.origStart,
            dragState.origEnd + dxSec,
            project.cuts,
            project.durationSec
          );
          onUpdateCut(dragState.id, { end: clamped.end }, false);
        }
      } else if (dragState.kind === 'ripple_cut_left') {
        // Dragging the RIGHT edge of the clip BEFORE the cut:
        // dragging LEFT (dx < 0) shrinks clip -> extends cut.start earlier!
        // dragging RIGHT (dx > 0) expands clip -> shortens cut.start later!
        const dxSec = (e.clientX - dragState.startX) / zoomPxPerSec;
        const clamped = clampCutWithoutOverlap(
          dragState.cutId,
          dragState.origStart + dxSec,
          dragState.origEnd,
          project.cuts,
          project.durationSec
        );
        onUpdateCut(dragState.cutId, { start: clamped.start }, false);
      } else if (dragState.kind === 'ripple_cut_right') {
        // Dragging the LEFT edge of the clip AFTER the cut:
        // dragging RIGHT (dx > 0) trims clip start later -> extends cut.end!
        // dragging LEFT (dx < 0) pulls material back -> shortens cut.end!
        const dxSec = (e.clientX - dragState.startX) / zoomPxPerSec;
        const clamped = clampCutWithoutOverlap(
          dragState.cutId,
          dragState.origStart,
          dragState.origEnd + dxSec,
          project.cuts,
          project.durationSec
        );
        onUpdateCut(dragState.cutId, { end: clamped.end }, false);
      } else if (
        dragState.kind === 'rz_move' ||
        dragState.kind === 'rz_left' ||
        dragState.kind === 'rz_right'
      ) {
        const dxSec = (e.clientX - dragState.startX) / zoomPxPerSec;
        if (dragState.kind === 'rz_move') {
          const dur = dragState.origEnd - dragState.origStart;
          const ns = Math.max(0, Math.min(project.durationSec - dur, dragState.origStart + dxSec));
          onUpdateRedZone(dragState.id, { start: ns, end: ns + dur }, false);
        } else if (dragState.kind === 'rz_left') {
          const ns = Math.max(0, Math.min(dragState.origEnd - 0.5, dragState.origStart + dxSec));
          onUpdateRedZone(dragState.id, { start: ns }, false);
        } else {
          const ne = Math.min(
            project.durationSec,
            Math.max(dragState.origStart + 0.5, dragState.origEnd + dxSec)
          );
          onUpdateRedZone(dragState.id, { end: ne }, false);
        }
      } else if (dragState.kind === 'ep_move') {
        const dxSec = (e.clientX - dragState.startX) / zoomPxPerSec;
        const nt = Math.max(10, Math.min(project.durationSec - 10, dragState.origTime + dxSec));
        onUpdateEpisodeSplit(dragState.id, { time: Number(nt.toFixed(1)) }, false);
      }
    };

    const handleUp = () => {
      if (dragState.kind === 'create_cut') {
        if (Math.abs(dragState.currentSec - dragState.anchorSec) >= 0.4) {
          onAddCut(dragState.anchorSec, dragState.currentSec);
        }
      } else if (dragState.kind === 'create_redzone') {
        if (Math.abs(dragState.currentSec - dragState.anchorSec) >= 0.5) {
          onAddRedZone(dragState.anchorSec, dragState.currentSec);
        }
      } else if (
        dragState.kind === 'cut_move' ||
        dragState.kind === 'cut_left' ||
        dragState.kind === 'cut_right'
      ) {
        const cur = project.cuts.find((c) => c.id === dragState.id);
        if (cur) onUpdateCut(cur.id, { start: cur.start, end: cur.end }, true);
      } else if (
        dragState.kind === 'ripple_cut_left' ||
        dragState.kind === 'ripple_cut_right'
      ) {
        const cur = project.cuts.find((c) => c.id === dragState.cutId);
        if (cur) onUpdateCut(cur.id, { start: cur.start, end: cur.end }, true);
      } else if (
        dragState.kind === 'rz_move' ||
        dragState.kind === 'rz_left' ||
        dragState.kind === 'rz_right'
      ) {
        const cur = project.redZones.find((r) => r.id === dragState.id);
        if (cur) onUpdateRedZone(cur.id, { start: cur.start, end: cur.end }, true);
      } else if (dragState.kind === 'ep_move') {
        const cur = project.episodeSplits.find((ep) => ep.id === dragState.id);
        if (cur) onUpdateEpisodeSplit(cur.id, { time: cur.time }, true);
      }
      setDragState(null);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [
    dragState,
    onAddCut,
    onAddRedZone,
    onPlayheadChange,
    onUpdateCut,
    onUpdateEpisodeSplit,
    onUpdateRedZone,
    project.cuts,
    project.durationSec,
    project.episodeSplits,
    project.redZones,
    zoomPxPerSec,
  ]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep latest zoom & virtual scroll state in a ref for native non-passive wheel listener
  const wheelStateRef = useRef({
    effectiveZoom,
    minSafeZoom,
    maxSafeZoom,
    clampedScrollLeft,
    maxScrollLeft,
    displayDurationSec,
    viewportWidth,
    onSetZoom,
  });
  wheelStateRef.current = {
    effectiveZoom,
    minSafeZoom,
    maxSafeZoom,
    clampedScrollLeft,
    maxScrollLeft,
    displayDurationSec,
    viewportWidth,
    onSetZoom,
  };

  // Native non-passive wheel listener:
  // - Ctrl/Alt + Wheel zooms smoothly on the mouse cursor
  // - Plain Wheel ONLY scrolls horizontally (never vertically at the same time!)
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const s = wheelStateRef.current;
      if (e.ctrlKey || e.metaKey || e.altKey) {
        const factor = e.deltaY < 0 ? 1.25 : 0.8;
        const nextZoom = Math.max(s.minSafeZoom, Math.min(s.maxSafeZoom, s.effectiveZoom * factor));
        const rect = el.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const timeAtMouse = (s.clampedScrollLeft + mouseX) / s.effectiveZoom;
        const nextMax = Math.max(
          0,
          Math.ceil(s.displayDurationSec * nextZoom) + 140 - s.viewportWidth
        );
        s.onSetZoom(nextZoom);
        setScrollLeft(Math.max(0, Math.min(nextMax, timeAtMouse * nextZoom - mouseX)));
      } else {
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        setScrollLeft((prev) => Math.max(0, Math.min(s.maxScrollLeft, prev + delta * 1.2)));
      }
    };
    el.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => el.removeEventListener('wheel', onNativeWheel);
  }, []);

  // Time ruler tick intervals
  const rulerTicks = useMemo(() => {
    const minPxBetweenTicks = 84;
    const rawStepSec = minPxBetweenTicks / effectiveZoom;
    const niceSteps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
    const stepSec = niceSteps.find((s) => s >= rawStepSec) ?? 1800;

    const firstVisibleSec = Math.max(
      0,
      Math.floor(clampedScrollLeft / effectiveZoom / stepSec) * stepSec
    );
    const lastVisibleSec = Math.min(
      displayDurationSec,
      Math.ceil((clampedScrollLeft + viewportWidth) / effectiveZoom) + stepSec
    );

    const ticks: number[] = [];
    for (let t = firstVisibleSec; t <= lastVisibleSec; t += stepSec) {
      ticks.push(t);
    }
    return ticks;
  }, [displayDurationSec, clampedScrollLeft, viewportWidth, effectiveZoom]);

  const handleTrackCanvasClick = (
    e: React.MouseEvent,
    trackKind: 'redzone' | 'cuts' | 'audio'
  ) => {
    const t = snapSourceTime(clientXToSourceTime(e.clientX));
    if (activeTool === 'episode') {
      onAddEpisodeSplit(t);
      return;
    }
    if (activeTool === 'redzone' || trackKind === 'redzone') {
      if (activeTool === 'redzone') {
        setDragState({ kind: 'create_redzone', anchorSec: t, currentSec: t });
        return;
      }
    }
    if (activeTool === 'razor') {
      // Precise 2-click cut in compact/audio mode (or split existing cut in source mode)
      if (viewMode === 'source') {
        const hitCut = project.cuts.find((c) => t > c.start + 0.3 && t < c.end - 0.3);
        if (hitCut) {
          onSplitCutAt(hitCut.id, t);
          return;
        }
      }
      if (razorAnchorSec === null) {
        setRazorAnchorSec(t);
      } else {
        if (Math.abs(t - razorAnchorSec) >= 0.4) {
          onAddCut(razorAnchorSec, t);
        }
        setRazorAnchorSec(null);
      }
      return;
    }
    onPlayheadChange(t);
  };

  const activePeaks =
    audioSourceMode === 'vocals' && project.waveform.isolatedVocalsPeaks.length > 0
      ? project.waveform.isolatedVocalsPeaks
      : project.waveform.originalPeaks;

  const playheadX = timeToX(playheadSec);
  const hoverX = hoverSec !== null ? timeToX(hoverSec) : null;

  return (
    <section
      data-tour="timeline"
      className="flex flex-col h-full bg-[#11141c] border-t border-[#272e3f] select-none overflow-hidden"
    >
      {/* Timeline Toolbar */}
      <div className="h-10 shrink-0 bg-[#151923] border-b border-[#272e3f] px-3 flex items-center justify-between gap-2 text-xs overflow-x-auto">
        <div className="flex items-center gap-1.5 shrink-0">
          {/* View Mode Switcher: CapCut Compact vs Full Source */}
          <div
            data-tour="timeline-view-mode"
            className="flex items-center bg-[#0d0f14] border border-[#2c3448] rounded-md p-0.5 mr-1"
          >
            <button
              type="button"
              onClick={() => setViewMode('compact')}
              title="CapCut-Ansicht: Geschnittene Stellen ziehen sich zusammen, nur rote Schnitt-Pins bleiben"
              className={`h-6 px-2 rounded text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                viewMode === 'compact'
                  ? 'bg-sky-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Layers className="w-3 h-3" />
              <span>Kompakt</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('source')}
              title="Vollansicht: Zeigt alle Schnitte im ungekürzten Original-Zeitstrahl"
              className={`h-6 px-2 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                viewMode === 'source'
                  ? 'bg-sky-600 text-white shadow-sm'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <span>Vollansicht</span>
            </button>
          </div>

          {/* Tools */}
          {[
            { id: 'select' as const, label: 'Auswahl', key: 'V', Icon: MousePointer },
            { id: 'razor' as const, label: 'Schneiden', key: 'B', Icon: Scissors },
            { id: 'redzone' as const, label: 'Red Zone', key: 'R', Icon: Shield },
            { id: 'episode' as const, label: 'Folge', key: 'E', Icon: Flag },
          ].map(({ id, label, key, Icon }) => {
            const active = activeTool === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => onSetTool(id)}
                title={`${label} (${key})`}
                className={`h-7 px-2 rounded flex items-center gap-1 border text-[11px] transition-colors cursor-pointer ${
                  active
                    ? id === 'redzone'
                      ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200'
                      : id === 'episode'
                        ? 'bg-purple-500/20 border-purple-400 text-purple-200'
                        : id === 'razor'
                          ? 'bg-amber-500/20 border-amber-400 text-amber-200'
                          : 'bg-sky-500/20 border-sky-400 text-sky-200'
                    : 'bg-[#1a1f2b] border-[#2c3448] text-slate-300 hover:bg-[#252b3b]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">{label}</span>
                <kbd className="text-[9px] opacity-65 font-mono">{key}</kbd>
              </button>
            );
          })}

          {razorAnchorSec !== null && (
            <span className="ml-1 px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/50 text-amber-200 text-[10px] font-mono flex items-center gap-1">
              Start {formatTimecodeShort(razorAnchorSec)} → 2. Klick schneidet
              <button
                type="button"
                onClick={() => setRazorAnchorSec(null)}
                className="hover:text-white cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {(markInSec !== null || markOutSec !== null) && (
            <div className="ml-1 flex items-center gap-1 px-2 py-0.5 rounded bg-orange-500/20 border border-orange-400/50 text-[10px] text-orange-100 font-mono">
              <span>
                In {markInSec !== null ? formatTimecodeShort(markInSec) : '–'} · Out{' '}
                {markOutSec !== null ? formatTimecodeShort(markOutSec) : '–'}
              </span>
              {markInSec !== null && markOutSec !== null && Math.abs(markOutSec - markInSec) >= 0.3 && (
                <button
                  type="button"
                  onClick={onCutMarkRange}
                  className="ml-1 px-1.5 py-0.2 rounded bg-orange-500 hover:bg-orange-400 text-slate-950 font-semibold cursor-pointer"
                >
                  Ausschneiden
                </button>
              )}
              <button
                type="button"
                onClick={onClearMarkRange}
                title="In/Out-Markierung löschen"
                className="hover:text-white cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}

          <div className="h-4 w-px bg-[#272e3f] mx-0.5" />

          <button
            type="button"
            onClick={onToggleSnap}
            title="Magnetisches Einrasten"
            className={`h-7 px-2 rounded border flex items-center gap-1 text-[11px] cursor-pointer ${
              snapEnabled
                ? 'bg-sky-500/15 border-sky-500/40 text-sky-300'
                : 'bg-[#1a1f2b] border-[#2c3448] text-slate-400'
            }`}
          >
            <Magnet className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Rückgängig (Strg+Z)"
            className="h-7 w-7 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-35 border border-[#2c3448] flex items-center justify-center text-slate-200 cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Wiederherstellen (Strg+Y)"
            className="h-7 w-7 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-35 border border-[#2c3448] flex items-center justify-center text-slate-200 cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onDeleteSelected}
            disabled={!selectedEntity}
            title="Auswahl löschen (Entf)"
            className="h-7 w-7 rounded bg-[#1a1f2b] hover:bg-rose-500/20 disabled:opacity-35 border border-[#2c3448] flex items-center justify-center text-rose-300 cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Right: Track Height Scale (S/M/L) + Zoom */}
        <div className="flex items-center gap-2 shrink-0">
          <div
            className="flex items-center bg-[#0d0f14] border border-[#2c3448] rounded p-0.5 text-[10px]"
            title="Spurhöhe der Wellenform skalieren"
          >
            {(['sm', 'md', 'lg'] as TrackScale[]).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setTrackScale(s)}
                className={`px-1.5 py-0.5 rounded uppercase font-mono cursor-pointer ${
                  trackScale === s
                    ? 'bg-sky-500/25 text-sky-200 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {s === 'sm' ? 'S' : s === 'md' ? 'M' : 'L'}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => applyZoomAnchored(effectiveZoom * 0.72)}
              title="Herauszoomen (Strg+Mausrad)"
              className="p-1 rounded hover:bg-[#252b3b] text-slate-300 cursor-pointer"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={zoomToSlider(effectiveZoom)}
              onChange={(e) => applyZoomAnchored(sliderToZoom(Number(e.target.value)))}
              className="w-24 accent-sky-400 cursor-pointer"
              aria-label="Timeline-Zoom"
            />
            <button
              type="button"
              onClick={() => applyZoomAnchored(effectiveZoom * 1.35)}
              title="Hineinzoomen (Strg+Mausrad)"
              className="p-1 rounded hover:bg-[#252b3b] text-slate-300 cursor-pointer"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const fitZoom = Math.max(
                  minSafeZoom,
                  (viewportWidth - 40) / Math.max(1, displayDurationSec)
                );
                onSetZoom(Math.min(maxSafeZoom, fitZoom));
                setScrollLeft(0);
              }}
              title="Gesamte Timeline einpassen"
              className="h-7 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer"
            >
              <Maximize2 className="w-3 h-3" /> Fit
            </button>
          </div>
        </div>
      </div>

      {/* Main Split: Fixed Track Headers (Left) + Scrollable Tracks with Thick Scrollbar (Right) */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Track Labels Column */}
        <div
          style={{ width: HEADER_WIDTH }}
          className="shrink-0 bg-[#13161e] border-r border-[#272e3f] flex flex-col text-[11px]"
        >
          {/* Ruler Header */}
          <div className="h-7 border-b border-[#272e3f] px-2.5 flex items-center justify-between text-[10px] font-mono text-slate-400 shrink-0">
            <span>{viewMode === 'compact' ? 'NETTO' : 'QUELLE'}</span>
            <span className="text-sky-300">{formatTimecodeShort(playheadSec)}</span>
          </div>

          {/* Track 0 Header (Compact only): Inactive / Suggested Grey Cut Pins */}
          {viewMode === 'compact' && (
            <div className="h-8 border-b border-[#272e3f] px-2.5 flex items-center justify-between shrink-0 bg-[#11141d]">
              <div className="flex items-center gap-1.5 text-slate-400 font-medium">
                <span className="w-2 h-2 rounded-full bg-slate-500" />
                <span>Vorgemerkt</span>
              </div>
              <span className="font-mono text-[10px] text-slate-500">{inactiveCuts.length}</span>
            </div>
          )}

          {/* Track 1 Header: Cut Pins (Compact) or Cut Blocks (Source) */}
          <div className="h-10 border-b border-[#272e3f] px-2.5 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-1.5 text-rose-300 font-medium">
              <Scissors className="w-3.5 h-3.5" />
              <span>{viewMode === 'compact' ? 'Schnitt-Pins' : 'Schnitte'}</span>
            </div>
            <span className="font-mono text-[10px] text-slate-400">
              {project.cuts.filter((c) => c.enabled).length}
            </span>
          </div>

          {/* Track 2 Header: CapCut Clips & Audio Waveform */}
          <div
            style={{ height: waveHeight }}
            className="border-b border-[#272e3f] px-2.5 flex flex-col justify-center gap-1.5 shrink-0"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-sky-300 font-medium">
                <Volume2 className="w-3.5 h-3.5" />
                <span>{viewMode === 'compact' ? 'Clips & Audio' : 'Wellenform'}</span>
              </div>
              <span className="font-mono text-[9px] text-slate-500">
                {viewMode === 'compact' ? `${compactLayout.clips.length} Clips` : ''}
              </span>
            </div>
            <div className="flex rounded bg-[#0d0f14] border border-[#2c3448] p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => onSetAudioSourceMode('original')}
                className={`flex-1 py-0.5 rounded text-center cursor-pointer transition-colors ${
                  audioSourceMode === 'original'
                    ? 'bg-sky-500/25 text-sky-200 font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Original
              </button>
              <button
                type="button"
                onClick={() => onSetAudioSourceMode('vocals')}
                className={`flex-1 py-0.5 rounded text-center flex items-center justify-center gap-0.5 cursor-pointer transition-colors ${
                  audioSourceMode === 'vocals'
                    ? 'bg-purple-500/25 text-purple-200 font-medium'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Mic className="w-2.5 h-2.5" /> Stimmen
              </button>
            </div>
          </div>

          {/* Track 3 Header: Red Zones */}
          <div className="h-8 border-b border-[#272e3f] px-2.5 flex items-center justify-between shrink-0">
            <div className="flex items-center gap-1.5 text-emerald-400 font-medium">
              <Shield className="w-3.5 h-3.5" />
              <span>Red Zones</span>
            </div>
            <span className="font-mono text-[10px] text-slate-400">{project.redZones.length}</span>
          </div>

          {/* Track 4 Header: Transcript */}
          <div className="h-11 px-2.5 flex items-center justify-between text-slate-300 shrink-0">
            <span className="font-medium">Transkript</span>
            <span className="font-mono text-[10px] text-slate-500">
              {project.transcript.length}
            </span>
          </div>
        </div>

        {/* Virtual Multi-Track Viewport (NEVER wider than viewportWidth -> zero WebView2 GPU blackscreens!) */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden bg-[#0c0f15]">
          <div
            ref={scrollContainerRef}
            onMouseMove={(e) => {
              if (!dragState) {
                setHoverSec(clientXToSourceTime(e.clientX));
              }
            }}
            onMouseLeave={() => setHoverSec(null)}
            className="flex-1 overflow-hidden relative bg-[#0c0f15]"
          >
            <div className="relative w-full h-full overflow-hidden">
              {/* Time Ruler */}
              <div
                onMouseDown={(e) => {
                  onPlayheadChange(clientXToSourceTime(e.clientX));
                  setDragState({ kind: 'scrub' });
                }}
                className="h-7 bg-[#151923] border-b border-[#272e3f] relative cursor-ew-resize overflow-hidden"
              >
                {rulerTicks.map((t) => (
                  <div
                    key={t}
                    style={{ left: t * effectiveZoom - clampedScrollLeft }}
                    className="absolute top-0 bottom-0 border-l border-[#2c3448] pl-1 text-[10px] font-mono text-slate-400 flex items-center pointer-events-none"
                  >
                    {formatTimecodeShort(t)}
                  </div>
                ))}
              </div>

              {/* TRACK 0 (Compact Mode only): Inactive / Suggested Grey Cut Pins */}
              {viewMode === 'compact' && (
                <div
                  onMouseDown={(e) => handleTrackCanvasClick(e, 'cuts')}
                  className="h-8 border-b border-[#272e3f] relative bg-[#10131b] overflow-hidden"
                >
                  {inactiveCuts.map((cut) => {
                    const worldX =
                      sourceToCompact((cut.start + cut.end) / 2, compactLayout) * effectiveZoom;
                    if (worldX < visLeft || worldX > visRight) return null;
                    const x = worldX - clampedScrollLeft;
                    const dur = Math.max(0, cut.end - cut.start);
                    const isSel = selectedEntity?.type === 'cut' && selectedEntity.id === cut.id;
                    return (
                      <div
                        key={`inact-${cut.id}`}
                        style={{ left: x }}
                        className="absolute top-0 bottom-0 -translate-x-1/2 flex items-center z-20"
                      >
                        <div
                          onMouseDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEntity({ type: 'cut', id: cut.id });
                            onPlayheadChange(Math.max(0, cut.start - 2));
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            onUpdateCut(cut.id, { enabled: true, reviewed: true }, true);
                          }}
                          title={`Vorgemerkt (inaktiv): ${CATEGORY_LABELS[cut.category]} (-${dur.toFixed(1)}s)\n${cut.reason}\nKlick: Prüfen · Klick auf + oder Doppelklick: Aktivieren`}
                          className={`pl-1.5 pr-1 h-5 rounded-full border text-[10px] font-mono whitespace-nowrap flex items-center gap-1 cursor-pointer ${
                            isSel
                              ? 'bg-slate-400 border-white text-slate-950 font-semibold z-30'
                              : 'bg-slate-700/65 hover:bg-slate-600/80 border-slate-500/80 text-slate-200'
                          }`}
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-slate-300 shrink-0" />
                          <span>{dur.toFixed(1)}s</span>
                          <button
                            type="button"
                            onMouseDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateCut(cut.id, { enabled: true, reviewed: true }, true);
                            }}
                            title="Schnitt aktivieren (rausschneiden)"
                            className="ml-0.5 w-3.5 h-3.5 rounded-full bg-emerald-500/25 hover:bg-emerald-500 text-emerald-200 hover:text-slate-950 flex items-center justify-center text-[10px] font-bold leading-none cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* TRACK 1: Active Cut Pins (Compact CapCut Mode) OR Classic Cut Blocks (Source Mode) */}
              {viewMode === 'compact' ? (
                <div
                  onMouseDown={(e) => handleTrackCanvasClick(e, 'cuts')}
                  className="h-10 border-b border-[#272e3f] relative bg-[#12151f] overflow-hidden"
                >
                  {compactLayout.pins.map((pin) => {
                    const worldX = pin.compactTime * effectiveZoom;
                    if (worldX < visLeft || worldX > visRight) return null;
                    const x = worldX - clampedScrollLeft;
                    const isSel = selectedEntity?.type === 'cut' && selectedEntity.id === pin.cut.id;
                    const isHovered = hoveredPinId === pin.id;
                    return (
                      <div
                        key={pin.id}
                        style={{ left: x }}
                        className="absolute top-0 bottom-0 -translate-x-1/2 flex flex-col items-center justify-center z-20"
                      >
                        <button
                          type="button"
                          onMouseDown={(e) => e.stopPropagation()}
                          onMouseEnter={() => setHoveredPinId(pin.id)}
                          onMouseLeave={() => setHoveredPinId(null)}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectEntity({ type: 'cut', id: pin.cut.id });
                            onPlayheadChange(Math.max(0, pin.sourceStart - 2));
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            setViewMode('source');
                            onSelectEntity({ type: 'cut', id: pin.cut.id });
                            onPlayheadChange(pin.sourceStart);
                          }}
                          title={`${CATEGORY_LABELS[pin.cut.category]} (-${pin.duration.toFixed(1)}s): ${pin.cut.reason}\nDoppelklick: In Vollansicht aufklappen`}
                          className={`px-1.5 h-6 rounded-full border text-[10px] font-mono whitespace-nowrap flex items-center gap-1 cursor-pointer ${
                            isSel
                              ? 'bg-rose-500 border-white text-white z-30'
                              : isHovered
                                ? 'bg-rose-500/90 border-rose-200 text-white z-30'
                                : pin.cut.source === 'manual'
                                  ? 'bg-orange-500/25 border-orange-400/75 text-orange-200'
                                  : 'bg-rose-500/25 border-rose-400/70 text-rose-200'
                          }`}
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-current shrink-0" />
                          <span>-{pin.duration.toFixed(1)}s</span>
                          {(isSel || isHovered || effectiveZoom >= 3) && (
                            <span className="max-w-[90px] truncate font-sans opacity-90">
                              {CATEGORY_LABELS[pin.cut.category].split(' ')[0]}
                            </span>
                          )}
                        </button>
                        <div className="w-0.5 flex-1 bg-rose-500/80 pointer-events-none" />
                      </div>
                    );
                  })}

                  {/* Conscious Merge Buttons (🔗) between close adjacent cuts */}
                  {mergeablePairs.map(({ left, right, gapSec }) => {
                    const worldMidX =
                      sourceToCompact((left.end + right.start) / 2, compactLayout) * effectiveZoom;
                    if (worldMidX < visLeft || worldMidX > visRight) return null;
                    const midX = worldMidX - clampedScrollLeft;
                    return (
                      <button
                        key={`merge-${left.id}-${right.id}`}
                        type="button"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onMergeCuts(left.id, right.id);
                        }}
                        title={`Beide Schnitte bewusst verbinden (${gapSec.toFixed(2)}s Lücke dazwischen)`}
                        style={{ left: midX }}
                        className="absolute bottom-0.5 -translate-x-1/2 z-30 h-4 px-1 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 text-[9px] font-bold flex items-center gap-0.5 cursor-pointer"
                      >
                        <Link2 className="w-2.5 h-2.5" />
                      </button>
                    );
                  })}
                </div>
              ) : (
                /* Classic Source Mode Cut Track (with strict No-Overlap drag!) */
                <div
                  onMouseDown={(e) => handleTrackCanvasClick(e, 'cuts')}
                  className="h-10 border-b border-[#272e3f] relative bg-[#12151e] overflow-hidden"
                >
                  {project.cuts.map((cut) => {
                    if (cut.collapsedByPadding) return null;
                    const worldLeft = cut.start * effectiveZoom;
                    const width = Math.max(8, (cut.end - cut.start) * effectiveZoom);
                    if (worldLeft + width < visLeft || worldLeft > visRight) return null;
                    const left = worldLeft - clampedScrollLeft;
                  const isSel = selectedEntity?.type === 'cut' && selectedEntity.id === cut.id;
                  const isProtected = effective.protectedCutIds.has(cut.id);

                  const colorClasses = !cut.enabled
                    ? 'cut-hatched-disabled border-slate-500/70 text-slate-300'
                    : cut.source === 'manual'
                      ? 'bg-orange-500/35 border-orange-400 text-orange-100'
                      : 'bg-rose-500/35 border-rose-400 text-rose-100';

                  return (
                    <div
                      key={cut.id}
                      style={{ left, width }}
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        onSelectEntity({ type: 'cut', id: cut.id });
                        if (activeTool === 'razor') {
                          const t = clientXToSourceTime(e.clientX);
                          onSplitCutAt(cut.id, t);
                          return;
                        }
                        setDragState({
                          kind: 'cut_move',
                          id: cut.id,
                          startX: e.clientX,
                          origStart: cut.start,
                          origEnd: cut.end,
                        });
                      }}
                      title={`${CATEGORY_LABELS[cut.category]} (${(cut.end - cut.start).toFixed(1)}s): ${cut.reason}`}
                      className={`absolute top-1 bottom-1 rounded border text-[10px] px-1.5 flex items-center overflow-hidden cursor-grab active:cursor-grabbing ${colorClasses} ${
                        isSel ? 'ring-2 ring-white z-20' : 'z-10'
                      }`}
                    >
                      {isProtected && (
                        <div className="absolute inset-0 protected-cut-overlay pointer-events-none" />
                      )}
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          onSelectEntity({ type: 'cut', id: cut.id });
                          setDragState({
                            kind: 'cut_left',
                            id: cut.id,
                            startX: e.clientX,
                            origStart: cut.start,
                            origEnd: cut.end,
                          });
                        }}
                        className="absolute left-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/40 z-10"
                      />
                      <span className="truncate relative z-0 font-medium">
                        {!cut.enabled ? '✕ ' : ''}
                        {CATEGORY_LABELS[cut.category]} · {(cut.end - cut.start).toFixed(1)}s
                      </span>
                      <div
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          onSelectEntity({ type: 'cut', id: cut.id });
                          setDragState({
                            kind: 'cut_right',
                            id: cut.id,
                            startX: e.clientX,
                            origStart: cut.start,
                            origEnd: cut.end,
                          });
                        }}
                        className="absolute right-0 top-0 bottom-0 w-2 cursor-ew-resize hover:bg-white/40 z-10"
                      />
                    </div>
                  );
                })}

                {/* Conscious Merge Buttons (🔗) in Source Mode */}
                {mergeablePairs.map(({ left, right, gapSec }) => {
                  const worldMidX = ((left.end + right.start) / 2) * effectiveZoom;
                  if (worldMidX < visLeft || worldMidX > visRight) return null;
                  const midX = worldMidX - clampedScrollLeft;
                  return (
                    <button
                      key={`merge-src-${left.id}-${right.id}`}
                      type="button"
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        onMergeCuts(left.id, right.id);
                      }}
                      title={`Beide Schnitte bewusst verbinden (${gapSec.toFixed(2)}s Lücke dazwischen)`}
                      style={{ left: midX }}
                      className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 z-30 h-5 px-1 rounded-full bg-sky-500 hover:bg-sky-400 text-slate-950 text-[9px] font-bold flex items-center cursor-pointer"
                    >
                      <Link2 className="w-3 h-3" />
                    </button>
                  );
                })}
              </div>
            )}

            {/* TRACK 2: CapCut Clip Cards + Rich Audio Waveform */}
            <div
              style={{ height: waveHeight }}
              onMouseDown={(e) => handleTrackCanvasClick(e, 'audio')}
              className={`border-b border-[#272e3f] relative bg-[#0c1018] overflow-hidden ${
                activeTool === 'razor' ? 'cursor-crosshair' : 'cursor-pointer'
              }`}
            >
              <WaveformCanvas
                peaks={activePeaks}
                sampleRateHz={project.waveform.sampleRateHz}
                durationSec={project.durationSec}
                zoomPxPerSec={effectiveZoom}
                scrollLeft={clampedScrollLeft}
                viewportWidth={viewportWidth}
                height={waveHeight}
                viewMode={viewMode}
                compactLayout={compactLayout}
                audioSourceMode={audioSourceMode}
                effectiveCuts={effective.intervals}
                redZones={project.redZones}
              />

              {/* Compact Mode: Clip Borders, Clip Duration Labels, Red Cut Seam Lines & Ripple-Trim Handles! */}
              {viewMode === 'compact' && (
                <div className="absolute inset-0 pointer-events-none">
                  {compactLayout.clips.map((clip) => {
                    const worldLeft = clip.compactStart * effectiveZoom;
                    const width = Math.max(4, clip.duration * effectiveZoom);
                    if (worldLeft + width < visLeft || worldLeft > visRight) {
                      return null;
                    }
                    const left = worldLeft - clampedScrollLeft;
                    const leftPin = pinMaps.byEnd.get(Math.round(clip.sourceStart * 10));
                    const rightPin = pinMaps.byStart.get(Math.round(clip.sourceEnd * 10));
                    return (
                      <div
                        key={clip.id}
                        style={{ left, width }}
                        className="absolute top-1 bottom-1 rounded-md border border-sky-400/25 pointer-events-none overflow-hidden"
                      >
                        {width >= 68 && (
                          <div className="px-1.5 py-0.5 text-[9px] font-mono text-sky-200/75 bg-gradient-to-b from-slate-950/75 to-transparent truncate">
                            {formatDurationHuman(clip.duration)}
                          </div>
                        )}

                        {/* Left Ripple-Trim Handle (adjusts cut BEFORE this clip) */}
                        {leftPin && width >= 14 && (
                          <div
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              onSelectEntity({ type: 'cut', id: leftPin.cut.id });
                              setDragState({
                                kind: 'ripple_cut_right',
                                cutId: leftPin.cut.id,
                                startX: e.clientX,
                                origStart: leftPin.cut.start,
                                origEnd: leftPin.cut.end,
                              });
                            }}
                            title="Clip-Anfang ziehen (Schnitt davor verlängern / verkürzen)"
                            className="pointer-events-auto absolute left-0 top-0 bottom-0 w-2.5 cursor-ew-resize hover:bg-sky-400/50 transition-colors flex items-center justify-center group"
                          >
                            <div className="w-0.5 h-5 rounded-full bg-sky-300/60 group-hover:bg-white" />
                          </div>
                        )}

                        {/* Right Ripple-Trim Handle (adjusts cut AFTER this clip) */}
                        {rightPin && width >= 14 && (
                          <div
                            onMouseDown={(e) => {
                              e.stopPropagation();
                              onSelectEntity({ type: 'cut', id: rightPin.cut.id });
                              setDragState({
                                kind: 'ripple_cut_left',
                                cutId: rightPin.cut.id,
                                startX: e.clientX,
                                origStart: rightPin.cut.start,
                                origEnd: rightPin.cut.end,
                              });
                            }}
                            title="Clip-Ende ziehen (Schnitt danach verlängern / verkürzen)"
                            className="pointer-events-auto absolute right-0 top-0 bottom-0 w-2.5 cursor-ew-resize hover:bg-sky-400/50 transition-colors flex items-center justify-center group"
                          >
                            <div className="w-0.5 h-5 rounded-full bg-sky-300/60 group-hover:bg-white" />
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* Crisp vertical red seam lines connecting pins down through the clip track (virtualized) */}
                  {compactLayout.pins.map((pin) => {
                    const worldX = pin.compactTime * effectiveZoom;
                    if (worldX < visLeft || worldX > visRight) return null;
                    const x = worldX - clampedScrollLeft;
                    const isSel = selectedEntity?.type === 'cut' && selectedEntity.id === pin.cut.id;
                    return (
                      <div
                        key={`seam-${pin.id}`}
                        style={{ left: x }}
                        className={`absolute top-0 bottom-0 -translate-x-1/2 pointer-events-none ${
                          isSel ? 'w-0.5 bg-rose-400' : 'w-px bg-rose-500/75'
                        }`}
                      />
                    );
                  })}
                </div>
              )}

              {/* Mark In / Mark Out visual highlight */}
              {markInSec !== null && markOutSec !== null && Math.abs(markOutSec - markInSec) > 0.1 && (
                <div
                  style={{
                    left: Math.min(timeToX(markInSec), timeToX(markOutSec)) - clampedScrollLeft,
                    width: Math.max(4, Math.abs(timeToX(markOutSec) - timeToX(markInSec))),
                  }}
                  className="absolute top-0 bottom-0 bg-orange-500/25 border-x-2 border-orange-400 pointer-events-none z-20"
                />
              )}

              {/* Razor anchor preview */}
              {razorAnchorSec !== null && (
                <div
                  style={{ left: timeToX(razorAnchorSec) - clampedScrollLeft }}
                  className="absolute top-0 bottom-0 w-0.5 bg-amber-400 pointer-events-none z-20"
                />
              )}
            </div>

            {/* TRACK 3: Red Zones (Sperrzonen) */}
            <div
              onMouseDown={(e) => handleTrackCanvasClick(e, 'redzone')}
              className="h-8 border-b border-[#272e3f] relative bg-[#10141c] overflow-hidden"
            >
              {project.redZones.map((rz) => {
                const worldLeft = timeToX(rz.start);
                const worldRight = timeToX(rz.end);
                const width = Math.max(8, worldRight - worldLeft);
                if (worldLeft + width < visLeft || worldLeft > visRight) return null;
                const left = worldLeft - clampedScrollLeft;
                const isSel = selectedEntity?.type === 'redzone' && selectedEntity.id === rz.id;
                return (
                  <div
                    key={rz.id}
                    style={{ left, width }}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onSelectEntity({ type: 'redzone', id: rz.id });
                      setDragState({
                        kind: 'rz_move',
                        id: rz.id,
                        startX: e.clientX,
                        origStart: rz.start,
                        origEnd: rz.end,
                      });
                    }}
                    className={`absolute top-1 bottom-1 rounded redzone-striped border border-emerald-400/80 text-emerald-200 text-[10px] px-1.5 flex items-center overflow-hidden cursor-grab active:cursor-grabbing ${
                      isSel ? 'ring-2 ring-emerald-300 z-20' : 'z-10'
                    }`}
                  >
                    <div
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        onSelectEntity({ type: 'redzone', id: rz.id });
                        setDragState({
                          kind: 'rz_left',
                          id: rz.id,
                          startX: e.clientX,
                          origStart: rz.start,
                          origEnd: rz.end,
                        });
                      }}
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-emerald-300/60"
                    />
                    <span className="truncate font-medium">🔒 {rz.label}</span>
                    <div
                      onMouseDown={(e) => {
                        e.stopPropagation();
                        onSelectEntity({ type: 'redzone', id: rz.id });
                        setDragState({
                          kind: 'rz_right',
                          id: rz.id,
                          startX: e.clientX,
                          origStart: rz.start,
                          origEnd: rz.end,
                        });
                      }}
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-emerald-300/60"
                    />
                  </div>
                );
              })}

              {dragState?.kind === 'create_redzone' && (
                <div
                  style={{
                    left:
                      Math.min(timeToX(dragState.anchorSec), timeToX(dragState.currentSec)) -
                      clampedScrollLeft,
                    width: Math.max(
                      4,
                      Math.abs(timeToX(dragState.currentSec) - timeToX(dragState.anchorSec))
                    ),
                  }}
                  className="absolute top-1 bottom-1 rounded bg-emerald-400/30 border border-dashed border-emerald-300 pointer-events-none"
                />
              )}
            </div>

            {/* TRACK 4: Synchronized Transcript Strip */}
            <TranscriptTrack
              transcript={project.transcript}
              zoomPxPerSec={effectiveZoom}
              scrollLeft={clampedScrollLeft}
              viewportWidth={viewportWidth}
              playheadSec={playheadSec}
              viewMode={viewMode}
              compactLayout={compactLayout}
              onSeek={onPlayheadChange}
            />

            {/* Episode Split Lines */}
            {project.episodeSplits.map((ep) => {
              const worldX = timeToX(ep.time);
              if (worldX < visLeft || worldX > visRight) return null;
              const x = worldX - clampedScrollLeft;
              const isSel = selectedEntity?.type === 'episode' && selectedEntity.id === ep.id;
              return (
                <div
                  key={ep.id}
                  style={{ left: x }}
                  className="absolute top-0 bottom-0 z-30 pointer-events-none"
                >
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      onSelectEntity({ type: 'episode', id: ep.id });
                      setDragState({
                        kind: 'ep_move',
                        id: ep.id,
                        startX: e.clientX,
                        origTime: ep.time,
                      });
                    }}
                    title={`${ep.title} (${formatTimecodeShort(ep.time)}): ${ep.reason}`}
                    className={`pointer-events-auto -translate-x-1/2 px-1.5 py-0.5 rounded-b text-[9px] font-semibold whitespace-nowrap cursor-ew-resize flex items-center gap-1 shadow ${
                      isSel
                        ? 'bg-purple-500 text-white ring-2 ring-white'
                        : 'bg-purple-600/90 hover:bg-purple-500 text-purple-50'
                    }`}
                  >
                    <Flag className="w-2.5 h-2.5" />
                    <span>{ep.title}</span>
                  </div>
                  <div className="w-0.5 h-full bg-purple-500/80 -translate-x-[1px]" />
                </div>
              );
            })}

            {/* Magnetic Razor Hover Guide Line */}
            {activeTool === 'razor' && hoverX !== null && hoverSec !== null && (
              <div
                style={{ left: hoverX - clampedScrollLeft }}
                className="absolute top-7 bottom-0 w-px bg-amber-400/90 pointer-events-none z-35"
              >
                <div className="absolute -top-0.5 left-1 px-1.5 py-0.2 rounded bg-amber-500 text-slate-950 font-mono text-[9px] font-bold whitespace-nowrap flex items-center gap-0.5 shadow">
                  <Scissors className="w-2.5 h-2.5" />
                  {formatTimecodeShort(hoverSec)}
                </div>
              </div>
            )}

            {/* Synchronized Playhead */}
            {playheadX >= visLeft && playheadX <= visRight && (
              <div
                style={{ left: playheadX - clampedScrollLeft }}
                className="absolute top-0 bottom-0 z-40 pointer-events-none"
              >
                <div className="w-3 h-3 -translate-x-1/2 bg-sky-400 rotate-45 -mt-1.5" />
                <div className="w-0.5 h-full bg-sky-400 -translate-x-[1px]" />
              </div>
            )}
          </div>
          </div>

          {/* Dedicated 16px Virtual Horizontal Scrollbar (zero GPU overflow at any video length!) */}
          <div
            onMouseDown={(e) => {
              if (maxScrollLeft <= 0) return;
              const track = e.currentTarget;
              const rect = track.getBoundingClientRect();
              const thumbW = Math.max(
                48,
                Math.round((viewportWidth / Math.max(1, totalContentWidthPx)) * rect.width)
              );
              const usableTrack = Math.max(1, rect.width - thumbW);
              const clickX = e.clientX - rect.left - thumbW / 2;
              const nextRatio = Math.max(0, Math.min(1, clickX / usableTrack));
              setVirtualScrollLeft(nextRatio * maxScrollLeft);
            }}
            className="h-4 shrink-0 bg-[#0b0e14] border-t border-[#272e3f] relative select-none cursor-pointer"
          >
            {maxScrollLeft > 0 ? (
              (() => {
                const trackW = Math.max(100, viewportWidth);
                const thumbW = Math.max(
                  48,
                  Math.min(trackW, Math.round((viewportWidth / Math.max(1, totalContentWidthPx)) * trackW))
                );
                const usable = Math.max(1, trackW - thumbW);
                const thumbLeft = Math.round((clampedScrollLeft / maxScrollLeft) * usable);
                return (
                  <div
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      const startX = e.clientX;
                      const startScroll = clampedScrollLeft;
                      const curMax = maxScrollLeft;
                      const curUsable = usable;
                      const onMove = (ev: MouseEvent) => {
                        const dx = ev.clientX - startX;
                        const next = startScroll + (dx / curUsable) * curMax;
                        setScrollLeft(Math.max(0, Math.min(curMax, next)));
                      };
                      const onUp = () => {
                        window.removeEventListener('mousemove', onMove);
                        window.removeEventListener('mouseup', onUp);
                      };
                      window.addEventListener('mousemove', onMove);
                      window.addEventListener('mouseup', onUp);
                    }}
                    style={{ left: thumbLeft, width: thumbW }}
                    title="Ziehen zum horizontalen Scrollen durch die Timeline"
                    className="absolute top-0.5 bottom-0.5 rounded-full bg-[#384664] hover:bg-sky-500 active:bg-sky-400 border border-[#52658e] transition-colors cursor-grab active:cursor-grabbing"
                  />
                );
              })()
            ) : (
              <div className="absolute inset-x-1 top-1 bottom-1 rounded-full bg-[#1d2436]" />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
