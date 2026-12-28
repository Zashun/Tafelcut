import { AlertTriangle, Download, Loader2, Sparkles, X } from 'lucide-react';
import type { PendingAppUpdate, UpdateDownloadProgress } from '../services/updater';

interface UpdateNotificationProps {
  update: PendingAppUpdate;
  isBusy: boolean;
  busyReason?: string;
  installing: boolean;
  progress: UpdateDownloadProgress | null;
  errorMsg: string | null;
  onInstallNow: () => void;
  onInstallLater: () => void;
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UpdateNotification({
  update,
  isBusy,
  busyReason,
  installing,
  progress,
  errorMsg,
  onInstallNow,
  onInstallLater,
}: UpdateNotificationProps) {
  return (
    <div className="fixed bottom-4 right-4 z-50 w-full max-w-sm rounded-xl bg-[#151923] border border-emerald-500/45 shadow-2xl overflow-hidden text-xs">
      <div className="px-4 py-3 bg-emerald-950/35 border-b border-emerald-500/25 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-md bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
            <Sparkles className="w-3.5 h-3.5 text-emerald-300" />
          </div>
          <div>
            <div className="font-semibold text-emerald-100 leading-tight">
              Update verfügbar: v{update.version}
            </div>
            <div className="text-[10px] text-emerald-300/80">
              Neue Tafelcut-Version auf GitHub bereit
            </div>
          </div>
        </div>
        {!installing && (
          <button
            type="button"
            onClick={onInstallLater}
            title="Später installieren"
            className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-slate-200 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      <div className="px-4 py-3 space-y-2.5">
        {update.body && (
          <div className="p-2 rounded bg-[#0d0f14] border border-[#272e3f] text-[11px] text-slate-300 max-h-28 overflow-y-auto whitespace-pre-wrap leading-relaxed">
            {update.body}
          </div>
        )}

        {isBusy && !installing && (
          <div className="px-2.5 py-2 rounded bg-amber-500/10 border border-amber-500/35 text-amber-200 text-[11px] flex items-start gap-2">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
            <span>
              Es läuft gerade <strong>{busyReason || 'ein aktiver Vorgang'}</strong>. Klicke am
              besten auf „Später“, bis der Vorgang fertig ist.
            </span>
          </div>
        )}

        {installing && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-emerald-200">
              <span className="flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>
                  {progress?.percent === 100
                    ? 'Installiere & starte neu…'
                    : 'Lade Update herunter…'}
                </span>
              </span>
              <span className="font-mono text-[10px] text-slate-300">
                {progress?.percent !== null && progress?.percent !== undefined
                  ? `${progress.percent}%`
                  : ''}
                {progress?.downloadedBytes ? ` · ${formatMb(progress.downloadedBytes)}` : ''}
                {progress?.totalBytes ? ` / ${formatMb(progress.totalBytes)}` : ''}
              </span>
            </div>
            <div className="h-1.5 rounded-full bg-[#0d0f14] overflow-hidden">
              <div
                className="h-full bg-emerald-500 transition-all duration-200"
                style={{ width: `${Math.max(4, progress?.percent ?? 15)}%` }}
              />
            </div>
          </div>
        )}

        {errorMsg && (
          <div className="px-2.5 py-1.5 rounded bg-rose-500/15 border border-rose-500/40 text-rose-200 text-[11px]">
            {errorMsg}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={installing}
            onClick={onInstallLater}
            className="h-8 px-3 rounded-lg bg-[#1d2230] hover:bg-[#272e40] border border-[#30374a] text-slate-200 disabled:opacity-40 cursor-pointer"
          >
            Später
          </button>
          <button
            type="button"
            disabled={installing}
            onClick={onInstallNow}
            className="h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            {installing ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Aktualisiere…</span>
              </>
            ) : (
              <>
                <Download className="w-3.5 h-3.5" />
                <span>Jetzt installieren</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
