import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  Film,
  Flag,
  Gamepad2,
  Lock,
  MessageSquareText,
  RotateCcw,
  Scissors,
  Shield,
  Sliders,
  Trash2,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import type {
  ActivityLogItem,
  AnalysisConfig,
  AudioSafeguardSensitivity,
  CutCategory,
  CutPresetId,
  CutSegment,
  EpisodeSplit,
  ProjectState,
  RedZone,
  SelectedEntity,
  VocalIsolationMode,
} from '../types/project';
import {
  CATEGORY_LABELS,
  computeEffectiveCuts,
  formatDurationHuman,
  formatTimecode,
  parseTimecode,
} from '../utils/timelineMath';
import { CUT_PRESET_META, CUT_PRESET_ORDER } from '../utils/cutPresets';

interface InspectorPanelProps {
  project: ProjectState;
  playheadSec: number;
  activityLog: ActivityLogItem[];
  selectedEntity: SelectedEntity;
  onSelectEntity: (entity: SelectedEntity) => void;
  onSeek: (sec: number) => void;
  onUpdateCut: (id: string, patch: Partial<CutSegment>) => void;
  onDeleteCut: (id: string) => void;
  onProtectCutWithRedZone: (cut: CutSegment) => void;
  onUpdateRedZone: (id: string, patch: Partial<RedZone>) => void;
  onDeleteRedZone: (id: string) => void;
  onUpdateEpisodeSplit: (id: string, patch: Partial<EpisodeSplit>) => void;
  onDeleteEpisodeSplit: (id: string) => void;
  onUpdateAnalysisConfig: (patch: Partial<AnalysisConfig>) => void;
  onResetCutOverrides: () => void;
  onApplyCutPresetScoped: (preset: CutPresetId, scope: 'from_playhead' | 'all') => void;
  onApplyPausePadding: (
    preSec: number,
    postSec: number,
    scope: 'from_playhead' | 'all',
    recordHistory: boolean
  ) => void;
  onLockBeforePlayhead: () => void;
}

export function InspectorPanel({
  project,
  playheadSec,
  activityLog,
  selectedEntity,
  onSelectEntity,
  onSeek,
  onUpdateCut,
  onDeleteCut,
  onProtectCutWithRedZone,
  onUpdateRedZone,
  onDeleteRedZone,
  onUpdateEpisodeSplit,
  onDeleteEpisodeSplit,
  onUpdateAnalysisConfig,
  onResetCutOverrides,
  onApplyCutPresetScoped,
  onApplyPausePadding,
  onLockBeforePlayhead,
}: InspectorPanelProps) {
  const [activeTab, setActiveTab] = useState<'details' | 'rules'>('details');

  const selectedCut =
    selectedEntity?.type === 'cut'
      ? project.cuts.find((c) => c.id === selectedEntity.id) ?? null
      : null;
  const selectedRedZone =
    selectedEntity?.type === 'redzone'
      ? project.redZones.find((rz) => rz.id === selectedEntity.id) ?? null
      : null;
  const selectedEpisode =
    selectedEntity?.type === 'episode'
      ? project.episodeSplits.find((ep) => ep.id === selectedEntity.id) ?? null
      : null;

  const { protectedCutIds, fullyProtectedCutIds } = computeEffectiveCuts(
    project.cuts,
    project.redZones
  );

  // Switch automatically to details tab when user selects a timeline item
  useEffect(() => {
    if (selectedEntity) {
      setActiveTab('details');
    }
  }, [selectedEntity]);

  return (
    <aside data-tour="inspector-rules" className="h-full flex flex-col bg-[#13161e] min-w-0">
      {/* Tab Header */}
      <div className="h-8 px-2 bg-[#13161e] border-b border-[#272e3f] flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setActiveTab('details')}
          className={`h-6 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
            activeTab === 'details'
              ? 'bg-[#252b3b] text-sky-300 border border-[#364059]'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Scissors className="w-3.5 h-3.5" />
          <span>Schnitt-Details</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('rules')}
          className={`h-6 px-2.5 rounded text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
            activeTab === 'rules'
              ? 'bg-[#252b3b] text-sky-300 border border-[#364059]'
              : 'text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sliders className="w-3.5 h-3.5" />
          <span>KI-Regeln &amp; Schwellenwerte</span>
        </button>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-3 space-y-3 text-xs">
        {activeTab === 'details' ? (
          selectedCut || selectedRedZone || selectedEpisode ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#272e3f]">
                <button
                  type="button"
                  onClick={() => onSelectEntity(null)}
                  className="h-6 px-2 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-[11px] text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  title="Auswahl aufheben und wieder alle Schnitte in der Übersicht anzeigen"
                >
                  <ArrowLeft className="w-3 h-3 text-sky-400" />
                  <span>Alle Schnitte ({project.cuts.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => onSelectEntity(null)}
                  className="h-6 px-2 rounded hover:bg-[#252b3b] text-[10px] text-slate-400 hover:text-slate-200 flex items-center gap-1 cursor-pointer"
                  title="Auswahl aufheben (Esc)"
                >
                  <X className="w-3 h-3" />
                  <span>Abwählen (Esc)</span>
                </button>
              </div>
              {selectedCut ? (
                <CutDetailsView
                  cut={selectedCut}
                  fps={project.fps}
                  isProtected={protectedCutIds.has(selectedCut.id)}
                  isFullyProtected={fullyProtectedCutIds.has(selectedCut.id)}
                  onSeek={onSeek}
                  onUpdateCut={onUpdateCut}
                  onDeleteCut={onDeleteCut}
                  onProtect={() => onProtectCutWithRedZone(selectedCut)}
                />
              ) : selectedRedZone ? (
                <RedZoneDetailsView
                  redZone={selectedRedZone}
                  onSeek={onSeek}
                  onUpdate={onUpdateRedZone}
                  onDelete={onDeleteRedZone}
                />
              ) : (
                selectedEpisode && (
                  <EpisodeSplitDetailsView
                    split={selectedEpisode}
                    onSeek={onSeek}
                    onUpdate={onUpdateEpisodeSplit}
                    onDelete={onDeleteEpisodeSplit}
                  />
                )
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="p-2.5 rounded-lg bg-[#1a1f2b] border border-[#272e3f] text-slate-300">
                <div className="font-semibold text-slate-100 mb-0.5">Schnitt-Übersicht</div>
                <p className="text-[11px] text-slate-400 leading-snug">
                  Klicke auf einen Schnitt für KI-Begründung &amp; Details, oder schalte ihn direkt
                  per Haken an/aus.
                </p>
              </div>

              {(() => {
                const visibleCuts = project.cuts.filter((c) => !c.collapsedByPadding);
                const activeCuts = visibleCuts.filter((c) => c.enabled);
                const inactiveCuts = visibleCuts.filter((c) => !c.enabled);

                const renderCutRow = (c: CutSegment) => (
                  <div
                    key={c.id}
                    className={`w-full px-2 py-1.5 rounded border flex items-center justify-between gap-2 transition-colors ${
                      c.enabled
                        ? 'bg-[#1a1f2b]/80 hover:bg-[#252b3b] border-[#272e3f]'
                        : 'bg-[#141720]/70 hover:bg-[#1e2330] border-[#222838] opacity-85'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSelectEntity({ type: 'cut', id: c.id });
                        onSeek(Math.max(0, c.start - 2));
                      }}
                      className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          !c.enabled
                            ? 'bg-slate-500'
                            : c.source === 'manual'
                              ? 'bg-orange-400'
                              : 'bg-rose-500'
                        }`}
                      />
                      <span className="font-mono text-[11px] text-slate-300 shrink-0">
                        {formatTimecode(c.start)}
                      </span>
                      <span className="truncate text-slate-200">{CATEGORY_LABELS[c.category]}</span>
                      {c.reviewed && (
                        <CheckCircle2
                          className="w-3 h-3 text-emerald-400 shrink-0"
                          aria-label="Geprüft"
                        />
                      )}
                    </button>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`font-mono text-[11px] ${
                          c.enabled ? 'text-rose-300' : 'text-slate-400'
                        }`}
                      >
                        -{(c.end - c.start).toFixed(1)}s
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onUpdateCut(c.id, { enabled: !c.enabled, reviewed: true });
                        }}
                        title={
                          c.enabled
                            ? 'Schnitt deaktivieren (Stelle behalten)'
                            : 'Vorgemerkten Schnitt aktivieren (rausschneiden)'
                        }
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                          c.enabled
                            ? 'bg-rose-500/15 hover:bg-rose-500/30 border-rose-500/40 text-rose-200'
                            : 'bg-slate-700/40 hover:bg-emerald-600/30 border-slate-600 hover:border-emerald-400/60 text-slate-300 hover:text-emerald-200'
                        }`}
                      >
                        {c.enabled ? 'Aus' : 'An'}
                      </button>
                    </div>
                  </div>
                );

                return (
                  <div className="space-y-3">
                    {/* Section 1: Active Cuts */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider">
                        <span className="text-rose-300 flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-rose-500" />
                          Aktiviert ({activeCuts.length})
                        </span>
                        <span className="text-[10px] font-normal normal-case text-slate-500">
                          wird geschnitten
                        </span>
                      </div>
                      {activeCuts.length === 0 ? (
                        <div className="text-[11px] text-slate-500 px-2 py-1.5 rounded bg-[#141720] border border-[#222838]">
                          Keine aktiven Schnitte.
                        </div>
                      ) : (
                        <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                          {activeCuts.map(renderCutRow)}
                        </div>
                      )}
                    </div>

                    {/* Section 2: Inactive / Suggested Cuts */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider">
                        <span className="text-slate-400 flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-slate-500" />
                          Deaktiviert / Vorgemerkt ({inactiveCuts.length})
                        </span>
                        <span className="text-[10px] font-normal normal-case text-slate-500">
                          bleibt drin
                        </span>
                      </div>
                      {inactiveCuts.length === 0 ? (
                        <div className="text-[11px] text-slate-500 px-2 py-1.5 rounded bg-[#141720] border border-[#222838]">
                          Keine vorgemerkten / deaktivierten Schnitte.
                        </div>
                      ) : (
                        <div className="space-y-1 max-h-56 overflow-y-auto pr-1">
                          {inactiveCuts.map(renderCutRow)}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
            </div>
          )
        ) : (
          <AiRulesView
            project={project}
            playheadSec={playheadSec}
            activityLog={activityLog}
            onUpdateAnalysisConfig={onUpdateAnalysisConfig}
            onResetCutOverrides={onResetCutOverrides}
            onApplyCutPresetScoped={onApplyCutPresetScoped}
            onApplyPausePadding={onApplyPausePadding}
            onLockBeforePlayhead={onLockBeforePlayhead}
          />
        )}
      </div>
    </aside>
  );
}

function CutDetailsView({
  cut,
  fps,
  isProtected,
  isFullyProtected,
  onSeek,
  onUpdateCut,
  onDeleteCut,
  onProtect,
}: {
  cut: CutSegment;
  fps: number;
  isProtected: boolean;
  isFullyProtected: boolean;
  onSeek: (sec: number) => void;
  onUpdateCut: (id: string, patch: Partial<CutSegment>) => void;
  onDeleteCut: (id: string) => void;
  onProtect: () => void;
}) {
  const [startText, setStartText] = useState(formatTimecode(cut.start));
  const [endText, setEndText] = useState(formatTimecode(cut.end));

  useEffect(() => {
    setStartText(formatTimecode(cut.start));
    setEndText(formatTimecode(cut.end));
  }, [cut.id, cut.start, cut.end]);

  const cutDuration = Math.max(0, cut.end - cut.start);
  const confidencePct = Math.round((cut.confidence || 0) * 100);

  const commitTimes = () => {
    const s = parseTimecode(startText);
    const e = parseTimecode(endText);
    if (s !== null && e !== null && e > s + 0.2) {
      onUpdateCut(cut.id, { start: s, end: e });
    } else {
      setStartText(formatTimecode(cut.start));
      setEndText(formatTimecode(cut.end));
    }
  };

  return (
    <div className="space-y-3">
      {/* Status & Category Header */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <span
            className={`px-2 py-0.5 rounded text-[11px] font-semibold border ${
              cut.source === 'manual'
                ? 'bg-orange-500/20 text-orange-300 border-orange-500/40'
                : cut.enabled
                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                  : 'bg-slate-700/40 text-slate-300 border-slate-600'
            }`}
          >
            {CATEGORY_LABELS[cut.category]}
          </span>

          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-slate-400">Konfidenz:</span>
            <span
              className={`font-mono font-semibold ${
                confidencePct >= 80
                  ? 'text-emerald-400'
                  : confidencePct >= 60
                    ? 'text-amber-400'
                    : 'text-rose-400'
              }`}
            >
              {confidencePct}%
            </span>
          </div>
        </div>

        {/* Exact cut duration */}
        <div className="flex items-baseline justify-between bg-[#0d0f14] rounded-md px-3 py-2 border border-[#272e3f]">
          <span className="text-slate-400">Ausgeschnittene Dauer:</span>
          <div className="text-right">
            <span className="font-mono text-sm font-bold text-rose-400">
              {cutDuration.toFixed(1)}s
            </span>
            <span className="ml-2 text-[11px] text-slate-400">
              ({formatDurationHuman(cutDuration)})
            </span>
          </div>
        </div>

        {/* Timestamp inputs */}
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] text-slate-400 mb-1">Startzeit</label>
            <input
              type="text"
              value={startText}
              onChange={(e) => setStartText(e.target.value)}
              onBlur={commitTimes}
              onKeyDown={(e) => e.key === 'Enter' && commitTimes()}
              className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400 mb-1">Endzeit</label>
            <input
              type="text"
              value={endText}
              onChange={(e) => setEndText(e.target.value)}
              onBlur={commitTimes}
              onKeyDown={(e) => e.key === 'Enter' && commitTimes()}
              className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-xs text-slate-100 focus:border-sky-500 focus:outline-none"
            />
          </div>
        </div>

        {/* Category selector */}
        <div>
          <label className="block text-[10px] text-slate-400 mb-1">Kategorie</label>
          <select
            value={cut.category}
            onChange={(e) => onUpdateCut(cut.id, { category: e.target.value as CutCategory })}
            className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
          >
            {Object.entries(CATEGORY_LABELS).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </div>

        {isProtected && (
          <div className="p-2 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 flex items-start gap-2">
            <Shield className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              {isFullyProtected
                ? 'Vollständig durch eine Red Zone geschützt – wird beim Export nicht geschnitten.'
                : 'Teilweise durch eine Red Zone geschützt – nur der ungeschützte Teil wird geschnitten.'}
            </div>
          </div>
        )}
      </div>

      {/* KI Rationale */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-1.5">
        <div className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
          <MessageSquareText className="w-3.5 h-3.5 text-sky-400" />
          <span>KI-Begründung</span>
        </div>
        <p className="text-slate-200 leading-relaxed">{cut.reason}</p>

        {cut.transcriptExcerpt && (
          <div className="mt-2 p-2 rounded bg-[#0d0f14] border border-[#272e3f] text-slate-400 italic">
            „{cut.transcriptExcerpt}“
          </div>
        )}
      </div>

      {/* Visual Keyframe Check */}
      {(cut.keyframeDataUrl || cut.keyframePath || cut.visualCheckMethod !== 'none') && (
        <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-300 flex items-center gap-1.5">
              <Eye className="w-3.5 h-3.5 text-purple-400" />
              <span>Bild-Kontext-Prüfung</span>
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-300 border border-purple-500/30">
              {cut.visualCheckMethod === 'opencv_static'
                ? 'OpenCV Statisch (0 VRAM)'
                : cut.visualCheckMethod === 'vision_llm'
                  ? 'Ollama Vision-LLM'
                  : 'Geprüft'}
            </span>
          </div>
          {cut.keyframeDataUrl ? (
            <img
              src={cut.keyframeDataUrl}
              alt="Geprüftes Keyframe"
              className="w-full rounded border border-[#2c3448] object-cover"
            />
          ) : (
            <div className="h-24 rounded bg-[#0d0f14] border border-[#2c3448] flex items-center justify-center text-slate-500">
              <Film className="w-5 h-5 mr-2" /> Keyframe: {cut.keyframePath || 'gespeichert'}
            </div>
          )}
        </div>
      )}

      {/* Action Buttons */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => onUpdateCut(cut.id, { enabled: !cut.enabled })}
          className={`h-8 px-2.5 rounded font-medium flex items-center justify-center gap-1.5 border transition-colors cursor-pointer ${
            cut.enabled
              ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-600'
              : 'bg-rose-600 hover:bg-rose-500 text-white border-rose-500'
          }`}
        >
          {cut.enabled ? (
            <>
              <XCircle className="w-3.5 h-3.5 text-slate-400" />
              <span>Verwerfen</span>
            </>
          ) : (
            <>
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Schnitt aktivieren</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => onSeek(cut.start)}
          className="h-8 px-2.5 rounded bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 font-medium cursor-pointer"
        >
          Zu {formatTimecode(cut.start, fps)}
        </button>

        <button
          type="button"
          onClick={onProtect}
          className="h-8 px-2.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Shield className="w-3.5 h-3.5" />
          <span>Red Zone</span>
        </button>

        <button
          type="button"
          onClick={() => onDeleteCut(cut.id)}
          className="h-8 px-2.5 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-300 font-medium flex items-center justify-center gap-1.5 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>Löschen</span>
        </button>
      </div>
    </div>
  );
}

function RedZoneDetailsView({
  redZone,
  onSeek,
  onUpdate,
  onDelete,
}: {
  redZone: RedZone;
  onSeek: (sec: number) => void;
  onUpdate: (id: string, patch: Partial<RedZone>) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="p-3 rounded-lg bg-[#1a1f2b] border border-emerald-500/40 space-y-3">
      <div className="flex items-center gap-2 text-emerald-300 font-semibold">
        <Shield className="w-4 h-4" />
        <span>Red Zone (Sperrzone)</span>
      </div>
      <div>
        <label className="block text-[10px] text-slate-400 mb-1">Bezeichnung</label>
        <input
          type="text"
          value={redZone.label}
          onChange={(e) => onUpdate(redZone.id, { label: e.target.value })}
          className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100 focus:border-emerald-400 focus:outline-none"
        />
      </div>
      <div className="flex justify-between font-mono text-slate-300 bg-[#0d0f14] p-2 rounded border border-[#272e3f]">
        <span>{formatTimecode(redZone.start)}</span>
        <span>→</span>
        <span>{formatTimecode(redZone.end)}</span>
        <span className="text-emerald-400">({(redZone.end - redZone.start).toFixed(1)}s)</span>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onSeek(redZone.start)}
          className="flex-1 h-8 rounded bg-[#252b3b] hover:bg-[#2f374b] text-slate-200 cursor-pointer"
        >
          Zur Zone springen
        </button>
        <button
          type="button"
          onClick={() => onDelete(redZone.id)}
          className="h-8 px-3 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 flex items-center gap-1 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" /> Entfernen
        </button>
      </div>
    </div>
  );
}

function EpisodeSplitDetailsView({
  split,
  onSeek,
  onUpdate,
  onDelete,
}: {
  split: EpisodeSplit;
  onSeek: (sec: number) => void;
  onUpdate: (id: string, patch: Partial<EpisodeSplit>) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <div className="p-3 rounded-lg bg-[#1a1f2b] border border-purple-500/40 space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-purple-300 font-semibold">
          <Flag className="w-4 h-4" />
          <span>Folgen-Trennlinie</span>
        </div>
        <span className="font-mono text-purple-300">{formatTimecode(split.time)}</span>
      </div>
      <div>
        <label className="block text-[10px] text-slate-400 mb-1">Folgen-Titel</label>
        <input
          type="text"
          value={split.title}
          onChange={(e) => onUpdate(split.id, { title: e.target.value })}
          className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100 focus:border-purple-400 focus:outline-none"
        />
      </div>
      <div>
        <label className="block text-[10px] text-slate-400 mb-1">KI-Begründung</label>
        <textarea
          rows={3}
          value={split.reason}
          onChange={(e) => onUpdate(split.id, { reason: e.target.value })}
          className="w-full p-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-200 focus:border-purple-400 focus:outline-none resize-none"
        />
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => onSeek(split.time)}
          className="flex-1 h-8 rounded bg-[#252b3b] hover:bg-[#2f374b] text-slate-200 cursor-pointer"
        >
          Zur Marke springen
        </button>
        <button
          type="button"
          onClick={() => onDelete(split.id)}
          className="h-8 px-3 rounded bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 flex items-center gap-1 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" /> Löschen
        </button>
      </div>
    </div>
  );
}

function AiRulesView({
  project,
  playheadSec,
  activityLog,
  onUpdateAnalysisConfig,
  onResetCutOverrides,
  onApplyCutPresetScoped,
  onApplyPausePadding,
  onLockBeforePlayhead,
}: {
  project: ProjectState;
  playheadSec: number;
  activityLog: ActivityLogItem[];
  onUpdateAnalysisConfig: (patch: Partial<AnalysisConfig>) => void;
  onResetCutOverrides: () => void;
  onApplyCutPresetScoped: (preset: CutPresetId, scope: 'from_playhead' | 'all') => void;
  onApplyPausePadding: (
    preSec: number,
    postSec: number,
    scope: 'from_playhead' | 'all',
    recordHistory: boolean
  ) => void;
  onLockBeforePlayhead: () => void;
}) {
  const cfg = project.analysisConfig;
  const activePreset: CutPresetId = cfg.cutPreset ?? 'balanced';
  const aiCuts = project.cuts.filter((c) => c.source === 'ai');
  const pauseCuts = project.cuts.filter((c) => c.source === 'ai' && c.category === 'pause');
  const pauseCutsFromPlayhead = pauseCuts.filter((c) => c.start >= playheadSec - 0.1).length;
  const activeAiCutsCount = aiCuts.filter((c) => c.enabled).length;
  const userOverrideCount = aiCuts.filter((c) => c.userOverride).length;
  const presetMeta = CUT_PRESET_META[activePreset];

  const [presetScope, setPresetScope] = useState<'from_playhead' | 'all'>(
    playheadSec >= 10 ? 'from_playhead' : 'all'
  );
  const [splitPadSliders, setSplitPadSliders] = useState<boolean>(false);
  const [padPreSec, setPadPreSec] = useState<number>(
    Math.min(5, Math.max(0, Number(((cfg.prePaddingMs ?? 300) / 1000).toFixed(1))))
  );
  const [padPostSec, setPadPostSec] = useState<number>(
    Math.min(5, Math.max(0, Number(((cfg.postPaddingMs ?? 400) / 1000).toFixed(1))))
  );

  useEffect(() => {
    setPadPreSec(Math.min(5, Math.max(0, Number(((cfg.prePaddingMs ?? 300) / 1000).toFixed(1)))));
    setPadPostSec(Math.min(5, Math.max(0, Number(((cfg.postPaddingMs ?? 400) / 1000).toFixed(1)))));
  }, [project.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="space-y-3">
      {/* Live-umschaltbare Schnitt-Presets (Ganzes Video oder nur ab Playhead) */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-sky-500/35 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-200">
            Schnitt-Stil (Preset)
          </div>
          {aiCuts.length > 0 && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-mono">
              Live · {activeAiCutsCount}/{aiCuts.length} aktiv
            </span>
          )}
        </div>

        {/* Scope Toggle: ab Playhead vs. ganzes Video */}
        <div className="flex rounded-md bg-[#0d0f14] border border-[#2c3448] p-0.5 text-[10px]">
          <button
            type="button"
            onClick={() => setPresetScope('from_playhead')}
            className={`flex-1 py-1 px-1.5 rounded cursor-pointer transition-colors ${
              presetScope === 'from_playhead'
                ? 'bg-sky-600/30 text-sky-200 font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Ab {formatTimecode(playheadSec)}
          </button>
          <button
            type="button"
            onClick={() => setPresetScope('all')}
            className={`flex-1 py-1 px-1.5 rounded cursor-pointer transition-colors ${
              presetScope === 'all'
                ? 'bg-sky-600/30 text-sky-200 font-semibold'
                : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            Ganzes Video
          </button>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          {CUT_PRESET_ORDER.map((presetId) => {
            const meta = CUT_PRESET_META[presetId];
            const selected = activePreset === presetId;
            return (
              <button
                key={presetId}
                type="button"
                onClick={() => onApplyCutPresetScoped(presetId, presetScope)}
                className={`px-2 py-2 rounded-md border text-left transition-colors cursor-pointer ${
                  selected
                    ? 'bg-sky-500/20 border-sky-400 text-sky-100'
                    : 'bg-[#0d0f14] border-[#2c3448] text-slate-300 hover:border-slate-500'
                }`}
              >
                <div className="text-[11px] font-semibold leading-tight">{meta.label}</div>
                <div className="text-[9px] text-slate-400 mt-0.5 truncate">{meta.shortDesc}</div>
              </button>
            );
          })}
        </div>
        <p className="text-[10px] text-slate-400 leading-snug">
          {presetMeta.detailDesc}
          {presetScope === 'from_playhead' && (
            <span className="text-sky-300"> Alles vor {formatTimecode(playheadSec)} bleibt unberührt.</span>
          )}
        </p>

        <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#272e3f] text-[10px] flex-wrap">
          <button
            type="button"
            onClick={onLockBeforePlayhead}
            disabled={aiCuts.length === 0}
            className="flex items-center gap-1 px-2 py-1 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/35 text-emerald-200 disabled:opacity-40 cursor-pointer"
            title="Alle KI-Schnitte vor dem Playhead als fertig schützen (Hotkey: M)"
          >
            <Lock className="w-3 h-3" />
            <span>Bis {formatTimecode(playheadSec)} schützen (M)</span>
          </button>

          {userOverrideCount > 0 && (
            <button
              type="button"
              onClick={onResetCutOverrides}
              className="flex items-center gap-1 text-sky-300 hover:text-sky-200 cursor-pointer shrink-0"
              title={`${userOverrideCount} geschützte Schnitte zurücksetzen`}
            >
              <RotateCcw className="w-3 h-3" />
              Reset ({userOverrideCount})
            </button>
          )}
        </div>
      </div>

      {/* Live Pausen-Spiel-Regler (0.0 – 5.0 s, sofort ab Playhead oder auf alle!) */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-amber-500/35 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-200">
            Spiel bei Sprechpausen (Live)
          </div>
          <span className="font-mono text-[11px] text-amber-300">
            {splitPadSliders
              ? `${padPreSec.toFixed(1)}s / ${padPostSec.toFixed(1)}s`
              : `${padPreSec.toFixed(1)} s`}
          </span>
        </div>

        {!splitPadSliders ? (
          <div>
            <input
              type="range"
              min={0}
              max={5}
              step={0.1}
              value={padPreSec}
              onChange={(e) => {
                const v = Number(e.target.value);
                setPadPreSec(v);
                setPadPostSec(v);
                onApplyPausePadding(v, v, 'from_playhead', false);
              }}
              onMouseUp={() => onApplyPausePadding(padPreSec, padPostSec, 'from_playhead', true)}
              onTouchEnd={() => onApplyPausePadding(padPreSec, padPostSec, 'from_playhead', true)}
              className="w-full accent-amber-400 cursor-pointer"
            />
            <div className="flex justify-between text-[9px] font-mono text-slate-500 mt-0.5">
              <span>0.0 s (eng)</span>
              <span>2.5 s</span>
              <span>5.0 s (viel Luft)</span>
            </div>
          </div>
        ) : (
          <div className="space-y-2">
            <div>
              <div className="flex justify-between text-[10px] mb-0.5">
                <span className="text-slate-300">Luft nach letztem Wort (Vorlauf)</span>
                <span className="font-mono text-amber-300">{padPreSec.toFixed(1)} s</span>
              </div>
              <input
                type="range"
                min={0}
                max={5}
                step={0.1}
                value={padPreSec}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setPadPreSec(v);
                  onApplyPausePadding(v, padPostSec, 'from_playhead', false);
                }}
                onMouseUp={() => onApplyPausePadding(padPreSec, padPostSec, 'from_playhead', true)}
                onTouchEnd={() => onApplyPausePadding(padPreSec, padPostSec, 'from_playhead', true)}
                className="w-full accent-amber-400 cursor-pointer"
              />
            </div>
            <div>
              <div className="flex justify-between text-[10px] mb-0.5">
                <span className="text-slate-300">Luft vor nächstem Wort (Nachlauf)</span>
                <span className="font-mono text-amber-300">{padPostSec.toFixed(1)} s</span>
              </div>
              <input
                type="range"
                min={0}
                max={5}
                step={0.1}
                value={padPostSec}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setPadPostSec(v);
                  onApplyPausePadding(padPreSec, v, 'from_playhead', false);
                }}
                onMouseUp={() => onApplyPausePadding(padPreSec, padPostSec, 'from_playhead', true)}
                onTouchEnd={() => onApplyPausePadding(padPreSec, padPostSec, 'from_playhead', true)}
                className="w-full accent-amber-400 cursor-pointer"
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-2 text-[10px]">
          <label className="flex items-center gap-1.5 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={splitPadSliders}
              onChange={(e) => setSplitPadSliders(e.target.checked)}
              className="accent-amber-400 cursor-pointer"
            />
            <span>Vor- &amp; Nachlauf getrennt</span>
          </label>
          <span className="text-amber-200/80 font-mono">
            Ab {formatTimecode(playheadSec)}: {pauseCutsFromPlayhead} Pausen
          </span>
        </div>

        <button
          type="button"
          disabled={pauseCuts.length === 0}
          onClick={() => onApplyPausePadding(padPreSec, padPostSec, 'all', true)}
          className="w-full h-7 rounded bg-amber-500/20 hover:bg-amber-500/35 disabled:opacity-40 border border-amber-400/50 text-[11px] font-medium text-amber-100 cursor-pointer transition-colors"
        >
          Auf ALLE {pauseCuts.length} Pausen anwenden (Strg+Z möglich)
        </button>
        <p className="text-[10px] text-slate-400 leading-snug">
          Schieben wirkt sofort live <strong>ab Playhead</strong> – verlustfrei an den echten
          Whisper-Wortgrenzen. Alles davor bleibt unberührt.
        </p>
      </div>

      {/* Spiel / Setting & Eigene Kontext-Hinweise */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2.5">
        <div className="space-y-1">
          <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <Gamepad2 className="w-3.5 h-3.5 text-sky-400" />
            <span>Spiel / Setting (gegen RL-Verwechslung)</span>
          </label>
          <input
            type="text"
            placeholder="z. B. Cozy Farming-Sim: Kaffee trinken & Pflanzen gießen gehört zum Spiel"
            value={cfg.gameContext ?? ''}
            onChange={(e) => onUpdateAnalysisConfig({ gameContext: e.target.value })}
            className="w-full h-8 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
          />
        </div>

        <div className="space-y-1">
          <label className="block text-[11px] font-semibold text-slate-200">
            Eigene Kontext-Hinweise (höchste Priorität)
          </label>
          <textarea
            rows={3}
            placeholder="z. B. Gespräche über Kinder oder private Termine rausschneiden; Tutorials & Kochen im Spiel immer behalten"
            value={cfg.customPrompt}
            onChange={(e) => onUpdateAnalysisConfig({ customPrompt: e.target.value })}
            className="w-full p-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-200 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none resize-none"
          />
        </div>

        {project.transcript.length > 0 && (
          <p className="text-[10px] text-sky-300/90 leading-snug">
            Tipp: Änderungen an Spiel-Setting oder eigenen Hinweisen mit{' '}
            <strong>„Neu schneiden“</strong> in der oberen Leiste blitzschnell übernehmen (ohne
            Whisper neu auszuführen).
          </p>
        )}
      </div>

      {/* 2-Spalten-Regelsystem */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-2.5">
        {/* Darf geschnitten werden */}
        <div className="p-3 rounded-lg bg-[#1a1f2b] border border-rose-500/30 space-y-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-rose-300">
            Darf geschnitten werden
          </div>
          {[
            { key: 'removePauses', label: 'Sprechpausen / Stille', fallback: true },
            { key: 'removePrivateTalk', label: 'RL-Privatgespräche & Telefon', fallback: true },
            { key: 'removeOffTopic', label: 'Off-Topic ohne Spielbezug', fallback: true },
            { key: 'detectMenuAfk', label: 'AFK, Ladescreens & stumme Menüs', fallback: true },
            { key: 'removeTechIssues', label: 'Technik-Pannen (OBS, Mikro, Crash)', fallback: true },
            { key: 'removeRepetitions', label: 'Wiederholungen / Versprecher', fallback: true },
          ].map((item) => {
            const raw = cfg[item.key as keyof AnalysisConfig];
            const checked = raw === undefined ? item.fallback : Boolean(raw);
            return (
              <label key={item.key} className="flex items-start gap-2 text-[11px] text-slate-200 cursor-pointer leading-snug">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) =>
                    onUpdateAnalysisConfig({ [item.key]: e.target.checked } as Partial<AnalysisConfig>)
                  }
                  className="accent-rose-400 rounded cursor-pointer mt-0.5 shrink-0"
                />
                <span>{item.label}</span>
              </label>
            );
          })}

          {(cfg.removeOffTopic ?? true) && (
            <div className="pt-1.5 border-t border-[#272e3f]">
              <div className="flex justify-between text-[10px] mb-1">
                <span className="text-slate-400">Off-Topic erst ab</span>
                <span className="font-mono text-rose-300">{cfg.minOffTopicSec ?? 12} s</span>
              </div>
              <input
                type="range"
                min={5}
                max={30}
                step={1}
                value={cfg.minOffTopicSec ?? 12}
                onChange={(e) =>
                  onUpdateAnalysisConfig({ minOffTopicSec: Number(e.target.value) })
                }
                className="w-full accent-rose-400 cursor-pointer"
              />
            </div>
          )}
        </div>

        {/* Niemals schneiden (Schutz) */}
        <div className="p-3 rounded-lg bg-[#1a1f2b] border border-emerald-500/35 space-y-2">
          <div className="text-[10px] font-semibold uppercase tracking-wider text-emerald-300 flex items-center gap-1">
            <Shield className="w-3 h-3" />
            <span>Niemals schneiden</span>
          </div>
          {[
            { key: 'protectTutorials', label: 'Tutorials, Erklärungen & Story/NPCs', fallback: true },
            {
              key: 'protectIngameActivities',
              label: 'InGame-Alltag (Kaffee, Pflanzen, Bauen)',
              fallback: true,
            },
            { key: 'protectShortBanter', label: 'Kurze Witze, Reaktionen & Banter', fallback: true },
          ].map((item) => {
            const raw = cfg[item.key as keyof AnalysisConfig];
            const checked = raw === undefined ? item.fallback : Boolean(raw);
            return (
              <label key={item.key} className="flex items-start gap-2 text-[11px] text-slate-200 cursor-pointer leading-snug">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) =>
                    onUpdateAnalysisConfig({ [item.key]: e.target.checked } as Partial<AnalysisConfig>)
                  }
                  className="accent-emerald-400 rounded cursor-pointer mt-0.5 shrink-0"
                />
                <span>{item.label}</span>
              </label>
            );
          })}
          <p className="text-[10px] text-emerald-200/75 pt-1.5 border-t border-[#272e3f] leading-snug">
            Im Zweifel behält die KI eine Stelle lieber drin (oder prüft im Bild, ob aktives
            Gameplay läuft).
          </p>
        </div>
      </div>

      {/* Threshold Sliders */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-3">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300">
          Schwellenwerte &amp; Padding
        </div>

        <div>
          <div className="flex justify-between mb-1">
            <span className="text-slate-300">Minimale Pausenlänge</span>
            <span className="font-mono text-sky-300">{cfg.minPauseSec.toFixed(1)} s</span>
          </div>
          <input
            type="range"
            min={1.0}
            max={15.0}
            step={0.5}
            value={cfg.minPauseSec}
            onChange={(e) => onUpdateAnalysisConfig({ minPauseSec: Number(e.target.value) })}
            className="w-full accent-sky-400 cursor-pointer"
          />
        </div>

        <div>
          <div className="flex justify-between mb-1">
            <span className="text-slate-300">Bild-Trigger ab Sprechpause</span>
            <span className="font-mono text-sky-300">{cfg.visualPauseTriggerSec} s</span>
          </div>
          <input
            type="range"
            min={3}
            max={25}
            step={1}
            value={cfg.visualPauseTriggerSec}
            onChange={(e) =>
              onUpdateAnalysisConfig({ visualPauseTriggerSec: Number(e.target.value) })
            }
            className="w-full accent-sky-400 cursor-pointer"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] text-slate-400 mb-1">
              Pre-Padding (nach Wort, ms)
            </label>
            <input
              type="number"
              min={300}
              max={1500}
              step={50}
              value={cfg.prePaddingMs}
              onChange={(e) =>
                onUpdateAnalysisConfig({ prePaddingMs: Math.max(300, Number(e.target.value)) })
              }
              className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[10px] text-slate-400 mb-1">
              Post-Padding (vor Satz, ms)
            </label>
            <input
              type="number"
              min={400}
              max={1500}
              step={50}
              value={cfg.postPaddingMs}
              onChange={(e) =>
                onUpdateAnalysisConfig({ postPaddingMs: Math.max(400, Number(e.target.value)) })
              }
              className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] font-mono text-slate-100"
            />
          </div>
        </div>

        <div className="pt-2 border-t border-[#272e3f] space-y-2">
          <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.audioEnergySafeguardEnabled ?? true}
              onChange={(e) =>
                onUpdateAnalysisConfig({ audioEnergySafeguardEnabled: e.target.checked })
              }
              className="accent-emerald-500 rounded cursor-pointer"
            />
            <span>Automatischer Sprach- &amp; Lacher-Schutz (KI-kalibriert)</span>
          </label>
          <div className={(cfg.audioEnergySafeguardEnabled ?? true) ? '' : 'opacity-45 pointer-events-none'}>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'sensitive', label: 'Empfindlich', sub: 'Nuscheln' },
                  { id: 'auto', label: 'Normal', sub: 'Auto' },
                  { id: 'relaxed', label: 'Locker', sub: 'Nur laute' },
                ] as Array<{ id: AudioSafeguardSensitivity; label: string; sub: string }>
              ).map((opt) => {
                const selected = (cfg.audioEnergySensitivity ?? 'auto') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdateAnalysisConfig({ audioEnergySensitivity: opt.id })}
                    className={`px-2 py-1.5 rounded border text-center cursor-pointer transition-colors ${
                      selected
                        ? 'bg-emerald-500/20 border-emerald-400 text-emerald-100'
                        : 'bg-[#0d0f14] border-[#2c3448] text-slate-300 hover:border-slate-500'
                    }`}
                  >
                    <div className="text-[11px] font-medium leading-tight">{opt.label}</div>
                    <div className="text-[9px] text-slate-400">{opt.sub}</div>
                  </button>
                );
              })}
            </div>
            <p className="text-[10px] text-slate-400 mt-1.5 leading-snug">
              Die KI misst Rauschen &amp; Sprechlautstärke selbstständig (im Sprachband 300–3400 Hz)
              und schützt auch leise, genuschelte Sätze oder Lacher automatisch vor dem Wegschneiden.
            </p>
          </div>
        </div>
      </div>

      {/* Audio Isolation Options */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 mb-1">
          Audio-Vorbereitung
        </div>
        <label className="flex items-center gap-2 text-slate-200 cursor-pointer">
          <input
            type="checkbox"
            checked={Boolean(cfg.autoVocalSeparation)}
            onChange={(e) => onUpdateAnalysisConfig({ autoVocalSeparation: e.target.checked })}
            className="accent-sky-500 rounded cursor-pointer"
          />
          <span>Automatische Vocal-Isolation (MDX-Net bei Mischspur)</span>
        </label>

        <div className="pt-2 border-t border-[#272e3f] space-y-1">
          <label className="block text-[10px] text-slate-400">
            Vocal-Isolation Modus (für Spuren mit Game-Audio)
          </label>
          <select
            value={cfg.vocalIsolationMode ?? 'mdx_fast'}
            onChange={(e) =>
              onUpdateAnalysisConfig({ vocalIsolationMode: e.target.value as VocalIsolationMode })
            }
            className="w-full h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-xs text-slate-200 focus:border-sky-500 focus:outline-none cursor-pointer"
          >
            <option value="mdx_fast">Schnell (MDX-Net Light · GPU-optimiert für Whisper)</option>
            <option value="mdx_hq">Max. Trennung (MDX-Net HQ · bei sehr lauter Musik)</option>
            <option value="turbo_filter">Turbo-Sprachfilter (DeepFilterNet / FFmpeg · Sekunden)</option>
          </select>
        </div>
      </div>

      {/* Audio Track Inspector */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
          <Volume2 className="w-3.5 h-3.5 text-sky-400" />
          <span>Audiospuren &amp; Check ({project.audioTracks.length})</span>
        </div>
        {project.audioTracks.length === 0 ? (
          <div className="text-slate-400">Noch keine Spur-Inspektion durchgeführt.</div>
        ) : (
          <div className="space-y-1.5">
            {project.audioTracks.map((track) => {
              const selected =
                (cfg.selectedVoiceTrackIndices || []).includes(track.index) ||
                cfg.selectedAudioTrackIndex === track.index;
              const spk = cfg.trackSpeakerNames?.[String(track.index)] || track.speakerName;
              return (
                <div
                  key={track.index}
                  className={`p-2 rounded border ${
                    selected
                      ? 'bg-sky-500/15 border-sky-500/50'
                      : 'bg-[#0d0f14] border-[#272e3f]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-200 truncate">
                      {spk ? `${spk} · ` : ''}
                      {track.title || `Spur ${track.index + 1}`}
                    </span>
                    {track.isDuplicate ? (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] flex items-center gap-1 shrink-0">
                        <AlertTriangle className="w-3 h-3" /> Duplikat (Spur {(track.duplicateOf ?? 0) + 1})
                      </span>
                    ) : (
                      <div className="flex items-center gap-1 shrink-0">
                        {selected && cfg.trackNeedsVocalIsolation?.[String(track.index)] === true && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 border border-amber-500/35 text-[10px]">
                            MDX-Net
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] uppercase">
                          {track.role}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-300 mt-1">
                    {track.humanSummary || `${track.silencePercent?.toFixed(0) ?? 0}% ruhig`}
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                    {track.codec.toUpperCase()} · {track.channels}ch · Ø {track.averageDb.toFixed(1)} dB · Spitze{' '}
                    {(track.peakDb ?? track.averageDb).toFixed(1)} dB · Stille{' '}
                    {(track.silencePercent ?? 0).toFixed(0)}%
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Live KI-Tagebuch (Activity Feed) */}
      <div className="p-3 rounded-lg bg-[#1a1f2b] border border-[#272e3f] space-y-2">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-300 flex items-center justify-between">
          <span className="flex items-center gap-1.5">
            <MessageSquareText className="w-3.5 h-3.5 text-emerald-400" />
            KI-Tagebuch
          </span>
          <span className="text-[10px] font-mono text-slate-500">{activityLog.length}</span>
        </div>
        {activityLog.length === 0 ? (
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Sobald die KI-Analyse läuft, schreibe ich dir hier Schritt für Schritt verständlich
            auf, was ich gerade sehe und entscheide.
          </p>
        ) : (
          <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
            {[...activityLog].reverse().map((item) => (
              <div
                key={item.id}
                className={`p-2 rounded border text-[11px] leading-snug ${
                  item.kind === 'cut'
                    ? 'bg-rose-500/10 border-rose-500/30 text-rose-100'
                    : item.kind === 'success'
                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-100'
                      : item.kind === 'warning'
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-100'
                        : 'bg-[#0d0f14] border-[#272e3f] text-slate-200'
                }`}
              >
                <span className="font-mono text-[10px] text-slate-400 mr-2">{item.timestamp}</span>
                <span>{item.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
