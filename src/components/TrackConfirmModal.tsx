import { useEffect, useRef, useState } from 'react';
import {
  Check,
  Loader2,
  Mic,
  Play,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { renderTrackPreview, toMediaSrc } from '../services/tauriBridge';
import {
  DEFAULT_ANALYSIS_STAGES,
  type AnalysisStageSelection,
  type AudioTrackInfo,
  type VocalIsolationMode,
} from '../types/project';
import { defaultTrackNeedsIsolation } from '../utils/timelineMath';

interface TrackConfirmModalProps {
  open: boolean;
  videoPath: string;
  tracks: AudioTrackInfo[];
  scanning: boolean;
  initialSelectedIndices: number[];
  initialSpeakerNames: Record<string, string>;
  initialNeedsIsolation: Record<string, boolean>;
  initialVocalIsolationMode: VocalIsolationMode;
  initialEnabledStages: AnalysisStageSelection;
  onCancel: () => void;
  onConfirm: (payload: {
    selectedVoiceTrackIndices: number[];
    speakerNames: Record<string, string>;
    trackNeedsVocalIsolation: Record<string, boolean>;
    vocalIsolationMode: VocalIsolationMode;
    enabledStages: AnalysisStageSelection;
    rememberForTrackCount: boolean;
  }) => void;
}

export function TrackConfirmModal({
  open,
  videoPath,
  tracks,
  scanning,
  initialSelectedIndices,
  initialSpeakerNames,
  initialNeedsIsolation,
  initialVocalIsolationMode,
  initialEnabledStages,
  onCancel,
  onConfirm,
}: TrackConfirmModalProps) {
  const [selected, setSelected] = useState<number[]>(initialSelectedIndices);
  const [speakerNames, setSpeakerNames] = useState<Record<string, string>>(initialSpeakerNames);
  const [needsIsolation, setNeedsIsolation] = useState<Record<string, boolean>>({});
  const [isolationMode, setIsolationMode] = useState<VocalIsolationMode>(initialVocalIsolationMode);
  const [stages, setStages] = useState<AnalysisStageSelection>({
    ...DEFAULT_ANALYSIS_STAGES,
    ...initialEnabledStages,
  });
  const [remember, setRemember] = useState(true);
  const [playingStream, setPlayingStream] = useState<number | null>(null);
  const [loadingPreview, setLoadingPreview] = useState<number | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const touchedIsolationRef = useRef<Set<number>>(new Set());

  useEffect(() => {
    if (open) {
      touchedIsolationRef.current.clear();
      setSelected(initialSelectedIndices);
      setSpeakerNames(initialSpeakerNames);
      setIsolationMode(initialVocalIsolationMode);
      setStages({ ...DEFAULT_ANALYSIS_STAGES, ...initialEnabledStages });
      const nextIso: Record<string, boolean> = {};
      for (const t of tracks) {
        const key = String(t.index);
        nextIso[key] =
          key in initialNeedsIsolation
            ? Boolean(initialNeedsIsolation[key])
            : defaultTrackNeedsIsolation(t, tracks.length);
      }
      setNeedsIsolation(nextIso);
      setPreviewError(null);
      setPlayingStream(null);
    } else {
      audioRef.current?.pause();
      setPlayingStream(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialSelectedIndices, initialSpeakerNames, initialNeedsIsolation]);

  // Refresh untouched defaults when VAD track scan finishes while modal is open
  useEffect(() => {
    if (!open) return;
    setNeedsIsolation((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const t of tracks) {
        const key = String(t.index);
        if (touchedIsolationRef.current.has(t.index) || key in initialNeedsIsolation) {
          continue;
        }
        const computed = defaultTrackNeedsIsolation(t, tracks.length);
        if (next[key] !== computed) {
          next[key] = computed;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [open, tracks, initialNeedsIsolation]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

  if (!open) return null;

  const toggleTrack = (idx: number) => {
    setSelected((prev) =>
      prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx].sort((a, b) => a - b)
    );
  };

  const handlePlayPreview = async (track: AudioTrackInfo) => {
    setPreviewError(null);
    if (playingStream === track.streamIndex) {
      audioRef.current?.pause();
      setPlayingStream(null);
      return;
    }

    audioRef.current?.pause();
    setPlayingStream(null);
    setLoadingPreview(track.streamIndex);
    try {
      const previewFile = await renderTrackPreview(videoPath, track.streamIndex, -1);
      const url = await toMediaSrc(previewFile);
      if (!url) {
        throw new Error('Konnte Vorschau-URL nicht auflösen.');
      }
      if (!audioRef.current) {
        audioRef.current = new Audio();
        audioRef.current.onended = () => setPlayingStream(null);
      }
      audioRef.current.src = url;
      await audioRef.current.play();
      setPlayingStream(track.streamIndex);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingPreview(null);
    }
  };

  const selectedTracks = tracks.filter((t) => selected.includes(t.index));
  const isTrackIsoOn = (track: AudioTrackInfo) => {
    const key = String(track.index);
    return key in needsIsolation
      ? Boolean(needsIsolation[key])
      : defaultTrackNeedsIsolation(track, tracks.length);
  };
  const isoCount = selectedTracks.filter((t) => isTrackIsoOn(t)).length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="track-confirm-title"
    >
      <div className="w-full max-w-2xl bg-[#13161e] border border-[#2c3448] rounded-xl shadow-2xl flex flex-col overflow-hidden text-xs">
        {/* Header */}
        <div className="px-5 py-3.5 bg-[#171b26] border-b border-[#272e3f] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
              <Mic className="w-4 h-4 text-sky-400" />
            </div>
            <div>
              <h2 id="track-confirm-title" className="text-sm font-bold text-slate-100">
                Auf welchen Spuren sind die Stimmen?
              </h2>
              <p className="text-[11px] text-slate-400">
                Wähle alle Spuren mit Sprache aus – hör kurz rein, wenn du dir unsicher bist.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              audioRef.current?.pause();
              onCancel();
            }}
            className="p-1.5 rounded hover:bg-[#252b3b] text-slate-400 hover:text-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-3 max-h-[65vh] overflow-y-auto">
          {scanning && (
            <div className="p-3 rounded-lg bg-sky-500/10 border border-sky-500/30 text-sky-200 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-sky-400 shrink-0" />
              <span>Ich prüfe kurz den Sprach-Anteil jeder Tonspur…</span>
            </div>
          )}

          {previewError && (
            <div className="p-2.5 rounded-lg bg-rose-500/15 border border-rose-500/40 text-rose-200">
              {previewError}
            </div>
          )}

          <div className="space-y-2">
            {tracks.map((track) => {
              const checked = selected.includes(track.index);
              const isPlaying = playingStream === track.streamIndex;
              const isLoading = loadingPreview === track.streamIndex;
              const speakerVal = speakerNames[String(track.index)] ?? track.speakerName ?? '';

              return (
                <div
                  key={track.index}
                  className={`p-3 rounded-lg border transition-colors ${
                    checked
                      ? 'bg-sky-500/12 border-sky-400/70'
                      : 'bg-[#1a1f2b] border-[#272e3f] hover:border-slate-500'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => toggleTrack(track.index)}
                      className="flex items-start gap-2.5 text-left flex-1 min-w-0 cursor-pointer"
                    >
                      <span
                        className={`w-4 h-4 mt-0.5 rounded border flex items-center justify-center shrink-0 ${
                          checked
                            ? 'bg-sky-500 border-sky-400 text-white'
                            : 'bg-[#0d0f14] border-slate-600'
                        }`}
                      >
                        {checked && <Check className="w-3 h-3 stroke-[3]" />}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-slate-100">
                            {track.title || `Spur ${track.index + 1}`}
                          </span>
                          <span className="text-[10px] text-slate-400 font-mono">
                            Spur {track.index + 1} · Ø {track.averageDb.toFixed(1)} dB
                          </span>
                          {track.isDuplicate && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px]">
                              Doppelt (wie Spur {(track.duplicateOf ?? 0) + 1})
                            </span>
                          )}
                          {track.isMixSum && (
                            <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 text-[10px]">
                              Mix-Spur
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-300 mt-0.5 flex items-center gap-1.5">
                          <Volume2 className="w-3 h-3 text-slate-400 shrink-0" />
                          <span>
                            {track.humanSummary ||
                              `${track.silencePercent.toFixed(0)}% ruhig · Spitze ${track.peakDb.toFixed(1)} dB`}
                          </span>
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handlePlayPreview(track)}
                      disabled={isLoading}
                      className={`h-7 px-2.5 rounded border text-[11px] font-medium flex items-center gap-1 shrink-0 cursor-pointer ${
                        isPlaying
                          ? 'bg-emerald-600 border-emerald-400 text-white'
                          : 'bg-[#0d0f14] hover:bg-[#252b3b] border-[#2c3448] text-slate-200'
                      }`}
                    >
                      {isLoading ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : isPlaying ? (
                        <Square className="w-3 h-3 fill-current" />
                      ) : (
                        <Play className="w-3 h-3 fill-current" />
                      )}
                      <span>{isPlaying ? 'Stop' : 'Anhören'}</span>
                    </button>
                  </div>

                  {checked && (
                    <div className="mt-2.5 pl-6 space-y-2">
                      <div className="flex items-center gap-2">
                        <label className="text-[10px] text-slate-400 whitespace-nowrap">
                          Sprecher-Name (optional):
                        </label>
                        <input
                          type="text"
                          placeholder={`z. B. Ich / Mitspieler ${track.index + 1}`}
                          value={speakerVal}
                          onChange={(e) =>
                            setSpeakerNames((prev) => ({
                              ...prev,
                              [String(track.index)]: e.target.value,
                            }))
                          }
                          className="flex-1 h-7 px-2 rounded bg-[#0d0f14] border border-[#2c3448] text-slate-100 placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-[#0d0f14]/80 border border-[#272e3f]">
                        <label className="flex items-center gap-2 text-[11px] text-slate-200 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={isTrackIsoOn(track)}
                            onChange={(e) => {
                              touchedIsolationRef.current.add(track.index);
                              setNeedsIsolation((prev) => ({
                                ...prev,
                                [String(track.index)]: e.target.checked,
                              }));
                            }}
                            className="accent-amber-400 cursor-pointer"
                          />
                          <span>Enthält auch Game-Audio (Stimmen isolieren)</span>
                        </label>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0 ${
                            isTrackIsoOn(track)
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/35'
                              : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          }`}
                        >
                          {isTrackIsoOn(track) ? 'MDX-Net aktiv' : 'Reines Mikrofon'}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Isolation Speed / Quality Mode when at least 1 track needs isolation */}
          {isoCount > 0 && (
            <div className="p-3 rounded-lg bg-[#161b26] border border-[#2c3448] flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-slate-200">Geschwindigkeit der Stimmen-Isolation</div>
                <div className="text-[10px] text-slate-400">
                  Für Whisper genügt das schnelle Light-Modell; Ergebnisse werden im Projekt-Cache gespeichert.
                </div>
              </div>
              <select
                value={isolationMode}
                onChange={(e) => setIsolationMode(e.target.value as VocalIsolationMode)}
                className="h-7 px-2.5 rounded bg-[#0d0f14] border border-[#364059] text-slate-100 focus:border-sky-400 focus:outline-none cursor-pointer"
              >
                <option value="mdx_fast">Schnell (MDX-Net Light · GPU-optimiert)</option>
                <option value="mdx_hq">Max. Trennung (MDX-Net HQ · laute Musik)</option>
                <option value="turbo_filter">Turbo-Sprachfilter (DeepFilterNet / FFmpeg · Sekunden)</option>
              </select>
            </div>
          )}

          {/* Selective Analysis Stages Checklist */}
          <div className="p-3 rounded-lg bg-[#161b26] border border-[#2c3448] space-y-2">
            <div className="font-semibold text-slate-200">
              Welche Schritte sollen ausgeführt werden?
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
              {(
                [
                  { key: 'vocalSeparation', label: '1. Stimmen vorbereiten / isolieren (gecacht)' },
                  { key: 'transcription', label: '2. Whisper-Transkription (gecacht)' },
                  { key: 'textContext', label: '3. Text-Kontext & Schnitte (Qwen 3.5)' },
                  { key: 'visualCheck', label: '4. Bild-Prüfung (OpenCV + Vision-KI)' },
                ] as Array<{ key: keyof AnalysisStageSelection; label: string }>
              ).map(({ key, label }) => (
                <label key={key} className="flex items-center gap-2 text-slate-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(stages[key])}
                    onChange={(e) =>
                      setStages((prev) => ({ ...prev, [key]: e.target.checked }))
                    }
                    className="accent-sky-400 cursor-pointer"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
            <p className="text-[10px] text-slate-400 leading-snug">
              Hinweis: Das Aufteilen in mehrere Folgen erfolgt bei Bedarf direkt im Export-Studio.
            </p>
            {stages.transcription && (
              <label className="flex items-center gap-2 pt-1.5 border-t border-[#272e3f] text-[11px] text-amber-200/90 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(stages.forceReTranscribe)}
                  onChange={(e) =>
                    setStages((prev) => ({ ...prev, forceReTranscribe: e.target.checked }))
                  }
                  className="accent-amber-400 cursor-pointer"
                />
                <span>Whisper-Transkript neu erstellen (vorhandenen Cache überschreiben)</span>
              </label>
            )}
          </div>

          {/* Friendly processing preview */}
          <div className="p-3 rounded-lg bg-[#0d0f14] border border-[#272e3f] text-[11px] text-slate-300 flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>
              {selectedTracks.length === 0
                ? 'Bitte wähle mindestens eine Tonspur aus.'
                : isoCount === 0
                  ? selectedTracks.length >= 2
                    ? `Perfekt: Alle ${selectedTracks.length} Stimmen sind als reines Mikrofon markiert – ich gleiche ihre Lautstärke an und überspringe MDX-Net.`
                    : 'Perfekt: Als reines Mikrofon markiert – ich starte direkt ohne langsame Vocal-Isolation.'
                  : isoCount >= 2
                    ? `Ich fasse die ${isoCount} Game-Audio-Spuren vorab zusammen, damit die Vocal-Isolation nur ein einziges Mal auf der GPU laufen muss.`
                    : isolationMode === 'turbo_filter'
                      ? 'Turbo-Sprachfilter aktiv: Ich filtere den Hintergrund in wenigen Sekunden heraus.'
                      : 'Ich trenne die Stimme auf der GPU vom Spielsound (Ergebnis wird für Folgeläufe gecacht).'}
            </span>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[#171b26] border-t border-[#272e3f] flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="accent-sky-400"
            />
            <span>Für künftige Videos mit {tracks.length} Spuren merken</span>
          </label>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                audioRef.current?.pause();
                onCancel();
              }}
              className="h-8 px-3.5 rounded-lg bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2c3448] text-slate-200 cursor-pointer"
            >
              Abbrechen
            </button>
            <button
              type="button"
              disabled={selected.length === 0}
              onClick={() => {
                audioRef.current?.pause();
                const confirmedIsolation: Record<string, boolean> = {};
                for (const t of tracks) {
                  confirmedIsolation[String(t.index)] = isTrackIsoOn(t);
                }
                onConfirm({
                  selectedVoiceTrackIndices: selected,
                  speakerNames,
                  trackNeedsVocalIsolation: confirmedIsolation,
                  vocalIsolationMode: isolationMode,
                  enabledStages: stages,
                  rememberForTrackCount: remember,
                });
              }}
              className="h-8 px-4 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-45 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>Analyse jetzt starten</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
