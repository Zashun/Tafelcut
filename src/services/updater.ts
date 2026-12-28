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

/**
 * Checks GitHub Releases (`latest.json`) via Tauri's signed updater plugin.
 * Returns `null` if already on the latest version, offline, or running in browser mode.
 */
export async function checkForAppUpdate(): Promise<PendingAppUpdate | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { check } = await import('@tauri-apps/plugin-updater');
    const update = await check();
    if (!update) return null;
    return {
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
    };
  } catch {
    // Silent fail if offline or GitHub unreachable
    return null;
  }
}

export async function relaunchApp(): Promise<void> {
  if (!isTauriRuntime()) return;
  const { relaunch } = await import('@tauri-apps/plugin-process');
  await relaunch();
}
