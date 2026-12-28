pub mod exporter;
pub mod media;
pub mod models;
pub mod storage;
pub mod system_check;
pub mod worker;

use std::sync::atomic::Ordering;
use tauri::{Emitter, Manager};

/// Prevents Windows from entering system standby while a heavy job (AI analysis, export,
/// highlight rendering, or proxy encoding) is running on the current worker thread.
/// Automatically restores normal power management when dropped.
pub struct SleepInhibitor;

impl SleepInhibitor {
    pub fn acquire() -> Self {
        #[cfg(target_os = "windows")]
        {
            const ES_CONTINUOUS: u32 = 0x8000_0000;
            const ES_SYSTEM_REQUIRED: u32 = 0x0000_0001;
            extern "system" {
                fn SetThreadExecutionState(es_flags: u32) -> u32;
            }
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
            }
        }
        Self
    }
}

impl Drop for SleepInhibitor {
    fn drop(&mut self) {
        #[cfg(target_os = "windows")]
        {
            const ES_CONTINUOUS: u32 = 0x8000_0000;
            extern "system" {
                fn SetThreadExecutionState(es_flags: u32) -> u32;
            }
            unsafe {
                SetThreadExecutionState(ES_CONTINUOUS);
            }
        }
    }
}

/// Creates a `std::process::Command` that never flashes a blank console window on Windows.
pub fn hidden_cmd(program: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Prepends portable bundled `bin/` (next to the `.exe`), `%APPDATA%\Tafelcut\bin`,
/// and `%LOCALAPPDATA%\Programs\Ollama` to `PATH` so both Rust and Python subprocesses
/// automatically find bundled `ffmpeg.exe`, `ffprobe.exe`, `uv.exe`, and `ollama.exe`
/// on any fresh Windows PC without system-wide installation.
fn init_portable_path() {
    let mut extra_dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let bin_dir = dir.join("bin");
            if bin_dir.is_dir() {
                extra_dirs.push(bin_dir);
            }
            let res_bin_dir = dir.join("resources").join("bin");
            if res_bin_dir.is_dir() {
                extra_dirs.push(res_bin_dir);
            }
            extra_dirs.push(dir.to_path_buf());
        }
    }
    if let Ok(managed_bin) = storage::managed_bin_dir() {
        extra_dirs.push(managed_bin);
    }
    if let Some(local_app) = dirs::data_local_dir() {
        let ollama_dir = local_app.join("Programs").join("Ollama");
        if ollama_dir.is_dir() {
            extra_dirs.push(ollama_dir);
        }
    }
    if extra_dirs.is_empty() {
        return;
    }
    let current = std::env::var_os("PATH").unwrap_or_default();
    let mut paths: Vec<std::path::PathBuf> = extra_dirs;
    paths.extend(std::env::split_paths(&current));
    if let Ok(joined) = std::env::join_paths(paths) {
        std::env::set_var("PATH", joined);
    }
}

fn kill_all_background_processes(state: &worker::WorkerProcessState) {
    state.proxy_cancelled.store(true, Ordering::SeqCst);
    exporter::mark_export_cancelled();
    exporter::mark_highlight_cancelled();

    for pid_arc in [
        &state.active_analysis_pid,
        &state.active_export_pid,
        &state.active_media_pid,
        &state.active_proxy_pid,
        &state.active_highlight_pid,
    ] {
        if let Ok(mut guard) = pid_arc.lock() {
            if let Some(pid) = guard.take() {
                worker::kill_process_tree(pid);
            }
        }
    }

    system_check::stop_spawned_ollama();
}

#[tauri::command]
fn confirm_app_exit(app: tauri::AppHandle, state: tauri::State<'_, worker::WorkerProcessState>) {
    kill_all_background_processes(&state);
    for (_, win) in app.webview_windows() {
        let _ = win.destroy();
    }
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_portable_path();
    // Move process CWD away from the portable folder so Windows never holds a folder lock
    // on the portable directory (even while running or right after exit).
    let _ = std::env::set_current_dir(std::env::temp_dir());

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_process::init());

    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build());

    builder
        .manage(worker::WorkerProcessState::default())
        .setup(|_app| {
            // Silently start Ollama in the background on app launch (no console window)
            tauri::async_runtime::spawn(async {
                let _ = system_check::ensure_ollama_running().await;
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.emit("app-close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            confirm_app_exit,
            storage::load_app_settings,
            storage::save_app_settings,
            storage::load_project,
            storage::save_project,
            storage::get_projects_dir,
            storage::autosave_project,
            storage::get_cache_stats,
            storage::cleanup_old_cache,
            system_check::check_system,
            system_check::pull_ollama_model,
            system_check::setup_python_worker,
            media::create_project_from_video,
            media::cancel_media_load,
            media::start_background_proxy,
            media::cancel_background_proxy,
            media::render_track_preview,
            worker::inspect_audio_tracks_vad,
            worker::start_analysis,
            worker::cancel_analysis,
            worker::compute_episode_splits,
            worker::find_highlights,
            exporter::estimate_export_size,
            exporter::start_export,
            exporter::cancel_export,
            exporter::export_nle_project,
            exporter::render_highlight_preview,
            exporter::export_highlight_standalone,
            exporter::save_highlight_preview_to_export,
            exporter::cancel_highlight_preview,
            exporter::open_highlight_preview_window,
            exporter::get_highlight_preview_state,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
