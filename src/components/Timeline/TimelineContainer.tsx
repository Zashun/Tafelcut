import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Flag,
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
  formatTimecodeShort,
} from '../../utils/timelineMath';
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
  onAddRedZone: (start: number, end: number) => void;
  onUpdateRedZone: (id: string, patch: Partial<RedZone>, recordHistory?: boolean) => void;
  onAddEpisodeSplit: (time: number) => void;
  onUpdateEpisodeSplit: (id: string, patch: Partial<EpisodeSplit>, recordHistory?: boolean) => void;
  onDeleteSelected: () => void;
}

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
      kind: 'rz_move' | 'rz_left' | 'rz_right';
      id: string;
      startX: number;
      origStart: number;
      origEnd: number;
    }
  | { kind: 'ep_move'; id: string; startX: number; origTime: number };

const HEADER_WIDTH = 176;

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

  const effective = useMemo(
    () => computeEffectiveCuts(project.cuts, project.redZones),
    [project.cuts, project.redZones]
  );

  const timelineWidthPx = Math.max(
    viewportWidth,
    Math.ceil(project.durationSec * zoomPxPerSec) + 120
  );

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
    const el = scrollContainerRef.current;
    if (!el || dragState) return;
    const x = playheadSec * zoomPxPerSec;
    if (x > el.scrollLeft + el.clientWidth - 40) {
      el.scrollLeft = Math.max(0, x - el.clientWidth * 0.25);
    } else if (x < el.scrollLeft) {
      el.scrollLeft = Math.max(0, x - el.clientWidth * 0.25);
    }
  }, [playheadSec, zoomPxPerSec, dragState]);

  const snapTime = (sec: number): number => {
    const clamped = Math.max(0, Math.min(project.durationSec, sec));
    if (!snapEnabled) return clamped;
    const thresholdSec = 8 / zoomPxPerSec;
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

  const clientXToTime = (clientX: number): number => {
    const el = scrollContainerRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left + el.scrollLeft;
    return Math.max(0, Math.min(project.durationSec, x / zoomPxPerSec));
  };

  // Global mouse move/up for timeline drag interactions
  useEffect(() => {
    if (!dragState) return;

    const handleMove = (e: MouseEvent) => {
      if (dragState.kind === 'scrub') {
        onPlayheadChange(clientXToTime(e.clientX));
      } else if (dragState.kind === 'create_cut' || dragState.kind === 'create_redzone') {
        const cur = snapTime(clientXToTime(e.clientX));
        setDragState({ ...dragState, currentSec: cur });
      } else if (
        dragState.kind === 'cut_move' ||
        dragState.kind === 'cut_left' ||
        dragState.kind === 'cut_right'
      ) {
        const dxSec = (e.clientX - dragState.startX) / zoomPxPerSec;
        if (dragState.kind === 'cut_move') {
          const dur = dragState.origEnd - dragState.origStart;
          const ns = Math.max(0, Math.min(project.durationSec - dur, dragState.origStart + dxSec));
          onUpdateCut(dragState.id, { start: ns, end: ns + dur }, false);
        } else if (dragState.kind === 'cut_left') {
          const ns = Math.max(0, Math.min(dragState.origEnd - 0.3, dragState.origStart + dxSec));
          onUpdateCut(dragState.id, { start: ns }, false);
        } else {
          const ne = Math.min(
            project.durationSec,
            Math.max(dragState.origStart + 0.3, dragState.origEnd + dxSec)
          );
          onUpdateCut(dragState.id, { end: ne }, false);
        }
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
        const nextT = Math.max(5, Math.min(project.durationSec - 5, dragState.origTime + dxSec));
        onUpdateEpisodeSplit(dragState.id, { time: nextT }, false);
      }
    };

    const handleUp = () => {
      if (dragState.kind === 'create_cut') {
        const s = Math.min(dragState.anchorSec, dragState.currentSec);
        const e = Math.max(dragState.anchorSec, dragState.currentSec);
        if (e - s >= 0.4) {
          onAddCut(s, e);
        }
      } else if (dragState.kind === 'create_redzone') {
        const s = Math.min(dragState.anchorSec, dragState.currentSec);
        const e = Math.max(dragState.anchorSec, dragState.currentSec);
        if (e - s >= 0.6) {
          onAddRedZone(s, e);
        }
      }
      setDragState(null);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  });

  // Wheel zoom (Ctrl+Wheel or Alt+Wheel or plain Wheel over timeline)
  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const el = scrollContainerRef.current;
    if (!el) return;
    if (e.shiftKey) {
      el.scrollLeft += e.deltaY;
      return;
    }
    e.preventDefault();
    const rect = el.getBoundingClientRect();
    const cursorX = e.clientX - rect.left;
    const timeAtCursor = (el.scrollLeft + cursorX) / zoomPxPerSec;

    const factor = e.deltaY < 0 ? 1.22 : 1 / 1.22;
    const nextZoom = Math.max(0.12, Math.min(40, zoomPxPerSec * factor));
    onSetZoom(nextZoom);

    requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollLeft = Math.max(0, timeAtCursor * nextZoom - cursorX);
      }
    });
  };

  // Ruler ticks calculation
  const rulerTicks = useMemo(() => {
    const targetPx = 110;
    const rawStepSec = targetPx / zoomPxPerSec;
    const niceSteps = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800];
    const step = niceSteps.find((s) => s >= rawStepSec) ?? 1800;
    const startSec = Math.max(0, Math.floor(scrollLeft / zoomPxPerSec / step) * step);
    const endSec = Math.min(
      project.durationSec,
      Math.ceil((scrollLeft + viewportWidth) / zoomPxPerSec / step) * step + step
    );
    const ticks: number[] = [];
    for (let t = startSec; t <= endSec; t += step) {
      ticks.push(t);
    }
    return { step, ticks };
  }, [project.durationSec, scrollLeft, viewportWidth, zoomPxPerSec]);

  const zoomToFit = () => {
    if (project.durationSec <= 0) return;
    const fit = Math.max(0.12, (viewportWidth - 40) / project.durationSec);
    onSetZoom(fit);
    if (scrollContainerRef.current) scrollContainerRef.current.scrollLeft = 0;
  };

  const handleTrackMouseDown = (e: React.MouseEvent<HTMLDivElement>, track: 'redzone' | 'cuts') => {
    if (e.button !== 0) return;
    const t = snapTime(clientXToTime(e.clientX));
    if (activeTool === 'redzone' || (track === 'redzone' && activeTool === 'select' && e.shiftKey)) {
      setDragState({ kind: 'create_redzone', anchorSec: t, currentSec: t });
      return;
    }
    if (activeTool === 'razor') {
      const hitCut = project.cuts.find((c) => t > c.start + 0.3 && t < c.end - 0.3);
      if (hitCut && !e.shiftKey) {
        onSplitCutAt(hitCut.id, t);
      } else {
        setDragState({ kind: 'create_cut', anchorSec: t, currentSec: t });
      }
      return;
    }
    if (activeTool === 'episode') {
      onAddEpisodeSplit(t);
      return;
    }
    onPlayheadChange(t);
  };

  const playheadX = playheadSec * zoomPxPerSec;

  return (
    <section className="h-full flex flex-col bg-[#11141c] select-none min-h-0">
      {/* Timeline Toolbar */}
      <div className="h-9 px-3 bg-[#13161e] border-b border-[#272e3f] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-1">
          {[
            { id: 'select' as const, label: 'Auswahl (V)', icon: MousePointer },
            { id: 'razor' as const, label: 'Rasierklinge / Schnitt (B / C)', icon: Scissors },
            { id: 'redzone' as const, label: 'Red Zone aufziehen (R)', icon: Shield },
            { id: 'episode' as const, label: 'Folgen-Trennlinie (E)', icon: Flag },
          ].map((tool) => {
            const Icon = tool.icon;
            const active = activeTool === tool.id;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onSetTool(tool.id)}
                title={tool.label}
                className={`h-7 px-2 rounded text-[11px] flex items-center gap-1.5 border transition-colors cursor-pointer ${
                  active
                    ? tool.id === 'redzone'
                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                      : tool.id === 'razor'
                        ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                        : tool.id === 'episode'
                          ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                          : 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                    : 'bg-[#1a1f2b] text-slate-300 border-[#272e3f] hover:bg-[#252b3b]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="hidden md:inline">{tool.label.split(' ')[0]}</span>
              </button>
            );
          })}

          <div className="h-4 w-px bg-[#272e3f] mx-1" />

          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo}
            title="Rückgängig (Strg+Z)"
            className="h-7 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-35 text-slate-200 border border-[#272e3f] cursor-pointer"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo}
            title="Wiederherstellen (Strg+Y)"
            className="h-7 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] disabled:opacity-35 text-slate-200 border border-[#272e3f] cursor-pointer"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={onToggleSnap}
            title="Magnetisches Einrasten (Snapping)"
            className={`h-7 px-2 rounded border text-[11px] flex items-center gap-1 cursor-pointer ${
              snapEnabled
                ? 'bg-sky-500/15 text-sky-300 border-sky-500/40'
                : 'bg-[#1a1f2b] text-slate-400 border-[#272e3f]'
            }`}
          >
            <Magnet className="w-3.5 h-3.5" />
          </button>

          {selectedEntity && (
            <button
              type="button"
              onClick={onDeleteSelected}
              title="Ausgewähltes Element löschen (Entf)"
              className="h-7 px-2 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 text-[11px] flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Entf</span>
            </button>
          )}
        </div>

        {/* Zoom Controls */}
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-slate-400 hidden lg:inline">
            Shortcuts: Leertaste · J/K/L · R (Red Zone) · B/C (Schnitt) · Entf
          </span>
          <button
            type="button"
            onClick={() => onSetZoom(Math.max(0.12, zoomPxPerSec / 1.3))}
            className="p-1 rounded hover:bg-[#252b3b] text-slate-300 cursor-pointer"
            title="Herauszoomen"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <input
            type="range"
            aria-label="Timeline Zoom"
            min={0.12}
            max={25}
            step={0.1}
            value={Math.min(25, zoomPxPerSec)}
            onChange={(e) => onSetZoom(Number(e.target.value))}
            className="w-24 accent-sky-400 cursor-pointer"
          />
          <button
            type="button"
            onClick={() => onSetZoom(Math.min(40, zoomPxPerSec * 1.3))}
            className="p-1 rounded hover:bg-[#252b3b] text-slate-300 cursor-pointer"
            title="Hineinzoomen"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={zoomToFit}
            title="Gesamte Aufnahme einpassen"
            className="h-7 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#272e3f] text-[11px] text-slate-300 flex items-center gap-1 cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" />
            <span>Fit</span>
          </button>
        </div>
      </div>

      {/* Tracks + Scrollable Canvas */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Sticky Track Headers */}
        <div
          style={{ width: HEADER_WIDTH }}
          className="shrink-0 bg-[#13161e] border-r border-[#272e3f] flex flex-col text-[11px]"
        >
          <div className="h-7 px-2.5 border-b border-[#272e3f] flex items-center text-[10px] font-mono text-slate-400">
            ZEITACHSE
          </div>

          <div className="h-9 px-2.5 border-b border-[#272e3f] flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-emerald-300 font-medium">
              <Shield className="w-3.5 h-3.5" /> Red Zones
            </span>
            <span className="text-[10px] font-mono text-slate-500">{project.redZones.length}</span>
          </div>

          <div className="h-14 px-2.5 border-b border-[#272e3f] flex flex-col justify-center">
            <span className="flex items-center gap-1.5 text-slate-200 font-medium">
              <Scissors className="w-3.5 h-3.5 text-rose-400" /> Schnitte &amp; Folgen
            </span>
            <span className="text-[10px] text-slate-500">
              Rot: KI · Orange: Manuell
            </span>
          </div>

          <div className="h-14 px-2.5 border-b border-[#272e3f] flex flex-col justify-center gap-1">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-slate-200 font-medium">
                <Volume2 className="w-3.5 h-3.5 text-sky-400" /> Wellenform
              </span>
            </div>
            <div className="flex rounded bg-[#0d0f14] p-0.5 border border-[#272e3f]">
              <button
                type="button"
                onClick={() => onSetAudioSourceMode('original')}
                className={`flex-1 py-0.5 rounded text-[9px] font-medium cursor-pointer ${
                  audioSourceMode === 'original'
                    ? 'bg-sky-500/25 text-sky-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Original
              </button>
              <button
                type="button"
                onClick={() => onSetAudioSourceMode('vocals')}
                className={`flex-1 py-0.5 rounded text-[9px] font-medium flex items-center justify-center gap-0.5 cursor-pointer ${
                  audioSourceMode === 'vocals'
                    ? 'bg-purple-500/25 text-purple-200'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Mic className="w-2.5 h-2.5" /> Stimmen
              </button>
            </div>
          </div>

          <div className="h-12 px-2.5 flex items-center justify-between">
            <span className="text-slate-300 font-medium">Transkript</span>
            <span className="text-[10px] font-mono text-slate-500">
              {project.transcript.length} Seg.
            </span>
          </div>
        </div>

        {/* Scrollable Multi-Layer Tracks */}
        <div
          ref={scrollContainerRef}
          onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
          onWheel={handleWheel}
          className="flex-1 overflow-x-auto overflow-y-hidden relative bg-[#0d0f14]"
        >
          <div style={{ width: timelineWidthPx }} className="relative h-full">
            {/* Ruler */}
            <div
              onMouseDown={(e) => {
                setDragState({ kind: 'scrub' });
                onPlayheadChange(clientXToTime(e.clientX));
              }}
              className="h-7 bg-[#151923] border-b border-[#272e3f] relative cursor-ew-resize"
            >
              {rulerTicks.ticks.map((t) => (
                <div
                  key={t}
                  style={{ left: t * zoomPxPerSec }}
                  className="absolute top-0 bottom-0 border-l border-[#2f374b] pl-1 text-[10px] font-mono text-slate-400 flex items-center pointer-events-none"
                >
                  {formatTimecodeShort(t)}
                </div>
              ))}
            </div>

            {/* Track 1: Red Zones */}
            <div
              onMouseDown={(e) => handleTrackMouseDown(e, 'redzone')}
              className="h-9 border-b border-[#272e3f] relative bg-[#0e1319] cursor-crosshair"
            >
              {project.redZones.map((rz) => {
                const left = rz.start * zoomPxPerSec;
                const width = Math.max(8, (rz.end - rz.start) * zoomPxPerSec);
                const selected = selectedEntity?.type === 'redzone' && selectedEntity.id === rz.id;
                return (
                  <div
                    key={rz.id}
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
                    style={{ left, width }}
                    title={`${rz.label} (${(rz.end - rz.start).toFixed(1)}s)`}
                    className={`absolute top-1 bottom-1 rounded redzone-striped border flex items-center px-2 text-[10px] font-medium text-emerald-200 cursor-grab active:cursor-grabbing ${
                      selected
                        ? 'border-emerald-300 ring-1 ring-emerald-400/70 z-10'
                        : 'border-emerald-500/60'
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
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-emerald-300/60 rounded-l"
                    />
                    <span className="truncate pointer-events-none">{rz.label}</span>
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
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-emerald-300/60 rounded-r"
                    />
                  </div>
                );
              })}

              {/* Drag preview for new Red Zone */}
              {dragState?.kind === 'create_redzone' && (
                <div
                  style={{
                    left: Math.min(dragState.anchorSec, dragState.currentSec) * zoomPxPerSec,
                    width: Math.max(
                      4,
                      Math.abs(dragState.currentSec - dragState.anchorSec) * zoomPxPerSec
                    ),
                  }}
                  className="absolute top-1 bottom-1 rounded bg-emerald-500/35 border border-emerald-300 pointer-events-none"
                />
              )}
            </div>

            {/* Track 2: Cut Segments */}
            <div
              onMouseDown={(e) => handleTrackMouseDown(e, 'cuts')}
              className="h-14 border-b border-[#272e3f] relative bg-[#10141c]"
            >
              {project.cuts.map((cut) => {
                const left = cut.start * zoomPxPerSec;
                const width = Math.max(6, (cut.end - cut.start) * zoomPxPerSec);
                const selected = selectedEntity?.type === 'cut' && selectedEntity.id === cut.id;
                const isProtected = effective.protectedCutIds.has(cut.id);

                let blockClass =
                  'bg-rose-500/30 border-rose-500/80 text-rose-100 hover:bg-rose-500/40';
                if (!cut.enabled) {
                  blockClass =
                    'cut-hatched-disabled border-slate-500/70 text-slate-300 opacity-85';
                } else if (cut.source === 'manual') {
                  blockClass =
                    'bg-orange-500/35 border-orange-400 text-orange-100 hover:bg-orange-500/45';
                }

                return (
                  <div
                    key={cut.id}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      if (activeTool === 'razor') {
                        onSplitCutAt(cut.id, snapTime(clientXToTime(e.clientX)));
                        return;
                      }
                      onSelectEntity({ type: 'cut', id: cut.id });
                      setDragState({
                        kind: 'cut_move',
                        id: cut.id,
                        startX: e.clientX,
                        origStart: cut.start,
                        origEnd: cut.end,
                      });
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onUpdateCut(cut.id, { enabled: !cut.enabled }, true);
                    }}
                    title={`${CATEGORY_LABELS[cut.category]} · ${(cut.end - cut.start).toFixed(1)}s — ${cut.reason}`}
                    style={{ left, width }}
                    className={`absolute top-1.5 bottom-1.5 rounded border px-1.5 flex items-center justify-between text-[10px] overflow-hidden cursor-grab active:cursor-grabbing ${blockClass} ${
                      selected ? 'ring-2 ring-sky-400 z-10' : ''
                    }`}
                  >
                    {/* Left Trim Handle */}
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
                      className="absolute left-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 z-20"
                    />

                    {/* Visual Red Zone mask overlay on overlapped portions */}
                    {isProtected &&
                      project.redZones
                        .filter((rz) => rz.end > cut.start && rz.start < cut.end)
                        .map((rz) => {
                          const ovStart = Math.max(cut.start, rz.start);
                          const ovEnd = Math.min(cut.end, rz.end);
                          return (
                            <div
                              key={`${cut.id}-${rz.id}`}
                              style={{
                                left: (ovStart - cut.start) * zoomPxPerSec,
                                width: Math.max(2, (ovEnd - ovStart) * zoomPxPerSec),
                              }}
                              className="absolute top-0 bottom-0 protected-cut-overlay border-x border-emerald-400/70 pointer-events-none"
                            />
                          );
                        })}

                    <span className="truncate relative z-10 pointer-events-none font-medium">
                      {width > 42 ? CATEGORY_LABELS[cut.category] : ''}
                    </span>

                    {/* Right Trim Handle */}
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
                      className="absolute right-0 top-0 bottom-0 w-1.5 cursor-ew-resize hover:bg-white/40 z-20"
                    />
                  </div>
                );
              })}

              {/* Drag preview for new manual Cut */}
              {dragState?.kind === 'create_cut' && (
                <div
                  style={{
                    left: Math.min(dragState.anchorSec, dragState.currentSec) * zoomPxPerSec,
                    width: Math.max(
                      4,
                      Math.abs(dragState.currentSec - dragState.anchorSec) * zoomPxPerSec
                    ),
                  }}
                  className="absolute top-1.5 bottom-1.5 rounded bg-orange-500/40 border border-orange-300 pointer-events-none"
                />
              )}
            </div>

            {/* Track 3: Waveform */}
            <div
              onMouseDown={(e) => {
                if (e.button === 0) onPlayheadChange(clientXToTime(e.clientX));
              }}
              className="h-14 border-b border-[#272e3f] relative bg-[#0c0f15]"
            >
              <WaveformCanvas
                peaks={
                  audioSourceMode === 'vocals'
                    ? project.waveform.isolatedVocalsPeaks
                    : project.waveform.originalPeaks
                }
                sampleRateHz={project.waveform.sampleRateHz}
                durationSec={project.durationSec}
                zoomPxPerSec={zoomPxPerSec}
                scrollLeft={scrollLeft}
                viewportWidth={viewportWidth}
                audioSourceMode={audioSourceMode}
                effectiveCuts={effective.intervals}
                redZones={project.redZones}
              />
            </div>

            {/* Track 4: Transcript */}
            <TranscriptTrack
              transcript={project.transcript}
              zoomPxPerSec={zoomPxPerSec}
              scrollLeft={scrollLeft}
              viewportWidth={viewportWidth}
              playheadSec={playheadSec}
              onSeek={onPlayheadChange}
            />

            {/* Episode Split Vertical Lines (spanning all tracks) */}
            {project.episodeSplits.map((ep, idx) => {
              const x = ep.time * zoomPxPerSec;
              const selected = selectedEntity?.type === 'episode' && selectedEntity.id === ep.id;
              return (
                <div
                  key={ep.id}
                  style={{ left: x }}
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
                  title={`${ep.title} — ${ep.reason}`}
                  className="absolute top-0 bottom-0 w-0.5 bg-purple-400/90 hover:bg-purple-300 cursor-ew-resize z-20"
                >
                  <div
                    className={`-translate-x-1/2 mt-0.5 px-1.5 py-0.5 rounded text-[9px] font-semibold whitespace-nowrap border shadow ${
                      selected
                        ? 'bg-purple-500 text-white border-purple-200'
                        : 'bg-purple-950/95 text-purple-200 border-purple-400/70'
                    }`}
                  >
                    F{idx + 1}→F{idx + 2}
                  </div>
                </div>
              );
            })}

            {/* Playhead Line */}
            <div
              style={{ left: playheadX }}
              className="absolute top-0 bottom-0 w-0.5 bg-sky-400 pointer-events-none z-30 shadow-[0_0_8px_rgba(56,189,248,0.8)]"
            >
              <div className="w-3 h-3 -ml-[5px] bg-sky-400 rotate-45 -mt-1 rounded-[1px]" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
