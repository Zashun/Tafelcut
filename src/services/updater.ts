import { isTauriRuntime } from './tauriBridge';

export interface UpdateDownloadProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
}

export interface PendingAppUpdate {
  version: string;
  date?: string;
  body?: string;
  downloadAndInstall: (onProgress?: (p: UpdateDownloadProgress) => void) => Promise<void>;
}

export interface UpdateCheckOutcome {
  update: PendingAppUpdate | null;
  error?: string;
}

/**
 * Checks GitHub Releases (`latest.json`) via Tauri's signed updater plugin and returns
 * either the available update or an error message (for manual checks in the System tab).
 */
export async function checkForAppUpdateDetailed(): Promise<UpdateCheckOutcome> {
  if (!isTauriRuntime()) {
    return { update: null, error: 'Update-Prüfung nur in der Desktop-App verfügbar.' };
  }
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check();
    if (!update) return { update: null };
    return {
      update: {
        version: update.version,
        date: update.date,
        body: update.body,
        downloadAndInstall: async (onProgress) => {
          let downloaded = 0;
          let total: number | null = null;
          await update.downloadAndInstall((event) => {
            if (event.event === 'Started') {
              total = event.data.contentLength ?? null;
              downloaded = 0;
              onProgress?.({ downloadedBytes: 0, totalBytes: total, percent: total ? 0 : null });
            } else if (event.event === 'Progress') {
              downloaded += event.data.chunkLength;
              const pct =
                total && total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
              onProgress?.({ downloadedBytes: downloaded, totalBytes: total, percent: pct });
            } else if (event.event === 'Finished') {
              onProgress?.({ downloadedBytes: downloaded, totalBytes: total, percent: 100 });
            }
          });
        },
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { update: null, error: msg };
  }
}

/**
 * Silent wrapper for background startup/interval checks.
 */
export async function checkForAppUpdate(): Promise<PendingAppUpdate | null> {
  const res = await checkForAppUpdateDetailed();
  return res.update;
}

export async function relaunchApp(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { relaunch } = await import('@tauri-apps/plugin-process');
  await relaunch();
}
