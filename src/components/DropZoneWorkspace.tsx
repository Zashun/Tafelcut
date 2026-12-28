import {
  AlertCircle,
  Cpu,
  Film,
  FolderOpen,
  Loader2,
  Square,
  UploadCloud,
  Wrench,
} from 'lucide-react';
import type { MediaLoadProgressEvent } from '../types/project';

interface DropZoneWorkspaceProps {
  isDraggingOver: boolean;
  mediaLoadProgress: MediaLoadProgressEvent | null;
  errorBanner: string | null;
  onSelectVideo: () => void;
  onOpenProject: () => void;
  onOpenSetup: () => void;
  onCancelLoad: () => void;
  onDismissError: () => void;
}

export function DropZoneWorkspace({
  isDraggingOver,
  mediaLoadProgress,
  errorBanner,
  onSelectVideo,
  onOpenProject,
  onOpenSetup,
  onCancelLoad,
  onDismissError,
}: DropZoneWorkspaceProps) {
  const isLoading = mediaLoadProgress?.status === 'running';

  return (
    <main className="flex-1 min-h-0 flex items-center justify-center p-6 bg-[radial-gradient(ellipse_at_top,_rgba(56,189,248,0.08),_transparent_60%),#0d0f14] select-none overflow-y-auto">
      <div className="w-full max-w-2xl space-y-5">
        {errorBanner && (
          <div className="p-3.5 rounded-xl bg-rose-500/15 border border-rose-500/45 text-rose-200 text-xs flex items-start justify-between gap-3 shadow-lg">
            <div className="flex items-start gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div className="space-y-1 min-w-0">
                <div className="font-semibold text-rose-100">
                  Laden / Proxy-Rendering fehlgeschlagen
                </div>
                <div className="whitespace-pre-wrap break-words text-rose-200/90 leading-relaxed">
                  {errorBanner}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="px-2 py-1 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 shrink-0 cursor-pointer"
            >
              OK
            </button>
          </div>
        )}

        {isLoading && mediaLoadProgress ? (
          <div className="p-8 rounded-2xl bg-[#13161e] border border-sky-500/40 shadow-2xl space-y-5">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-sky-500/20 border border-sky-500/40 flex items-center justify-center">
                  <Loader2 className="w-5 h-5 text-sky-400 animate-spin" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-100">
                    Aufnahme wird vorbereitet...
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">{mediaLoadProgress.message}</p>
                </div>
              </div>
              <span className="font-mono text-sm font-bold text-sky-300">
                {mediaLoadProgress.percent}%
              </span>
            </div>

            <div className="h-2.5 bg-[#0d0f14] rounded-full overflow-hidden border border-[#272e3f]">
              <div
                className="h-full bg-gradient-to-r from-sky-500 to-cyan-400 transition-all duration-200"
                style={{ width: `${Math.max(3, mediaLoadProgress.percent)}%` }}
              />
            </div>

            <div className="grid grid-cols-3 gap-2 text-[11px]">
              {[
                { id: 'probe', label: '1. ffprobe' },
                { id: 'tracks', label: '2. 60s Spur-Check' },
                { id: 'waveform', label: '3. Wellenform' },
              ].map((s) => {
                const active = mediaLoadProgress.stage === s.id;
                return (
                  <div
                    key={s.id}
                    className={`px-2.5 py-1.5 rounded-lg border text-center ${
                      active
                        ? 'bg-sky-500/15 border-sky-400/60 text-sky-200 font-semibold'
                        : 'bg-[#0d0f14] border-[#272e3f] text-slate-400'
                    }`}
                  >
                    {s.label}
                  </div>
                );
              })}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={onCancelLoad}
                className="h-8 px-3.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Abbrechen</span>
              </button>
            </div>
          </div>
        ) : (
          <div
            onClick={onSelectVideo}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') onSelectVideo();
            }}
            className={`group rounded-2xl border-2 border-dashed p-10 text-center transition-all cursor-pointer shadow-2xl ${
              isDraggingOver
                ? 'border-sky-400 bg-sky-500/12 scale-[1.01] shadow-sky-900/40'
                : 'border-[#2f384e] bg-[#13161e]/90 hover:border-sky-500/70 hover:bg-[#161b26]'
            }`}
          >
            <div
              className={`w-16 h-16 mx-auto rounded-2xl flex items-center justify-center border mb-5 transition-transform ${
                isDraggingOver
                  ? 'bg-sky-500/25 border-sky-400 scale-110'
                  : 'bg-[#1a1f2b] border-[#2f384e] group-hover:border-sky-500/50'
              }`}
            >
              <UploadCloud
                className={`w-8 h-8 ${isDraggingOver ? 'text-sky-300' : 'text-sky-400'}`}
              />
            </div>

            <h1 className="text-lg font-bold text-slate-100">
              {isDraggingOver
                ? 'Videodatei jetzt loslassen!'
                : 'Videodatei (.mp4 / .mkv) hier hineinziehen oder auswählen'}
            </h1>
            <p className="text-xs text-slate-400 mt-2 max-w-md mx-auto leading-relaxed">
              Ziehe deine Let’s-Play-Aufnahme (2–4+ Stunden, MP4/MKV/MOV) direkt aus dem Windows
              Explorer in dieses Fenster. Spur-Check &amp; Wellenform sind in wenigen Sekunden
              fertig – der Editor öffnet sofort und ein 720p-Proxy läuft bei Bedarf lautlos im
              Hintergrund.
            </p>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectVideo();
                }}
                className="h-9 px-5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white flex items-center gap-2 shadow-md shadow-sky-950/60 cursor-pointer"
              >
                <Film className="w-4 h-4" />
                <span>Videodatei auswählen</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenProject();
                }}
                className="h-9 px-4 rounded-lg bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2f384e] text-xs font-medium text-slate-200 flex items-center gap-2 cursor-pointer"
              >
                <FolderOpen className="w-4 h-4 text-slate-300" />
                <span>.tafelcut Projekt öffnen</span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenSetup();
                }}
                className="h-9 px-4 rounded-lg bg-[#1a1f2b] hover:bg-[#252b3b] border border-[#2f384e] text-xs font-medium text-slate-200 flex items-center gap-2 cursor-pointer"
              >
                <Wrench className="w-4 h-4 text-emerald-400" />
                <span>System-Check &amp; Python-Setup</span>
              </button>
            </div>

            <div className="mt-7 pt-5 border-t border-[#232939] flex flex-wrap items-center justify-center gap-x-6 gap-y-2 text-[11px] text-slate-400">
              <span className="flex items-center gap-1.5">
                <Cpu className="w-3.5 h-3.5 text-sky-400" />
                NVIDIA NVENC 720p Proxy &amp; H.265 Export
              </span>
              <span>·</span>
              <span>Qwen 3.5 Multimodal (≤ 8 GB VRAM)</span>
              <span>·</span>
              <span>Echte 60s-Spur- &amp; Wellenform-Analyse</span>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
