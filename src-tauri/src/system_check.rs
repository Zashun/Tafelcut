use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;

use futures_util::StreamExt;
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

use crate::models::{OllamaPullProgressEvent, PythonSetupProgressEvent, SystemCheckResult};
use crate::storage::{managed_bin_dir, managed_worker_dir, managed_worker_venv_dir};

use std::sync::Mutex;

const OLLAMA_BASE: &str = "http://localhost:11434";

static SPAWNED_OLLAMA_PID: Mutex<Option<u32>> = Mutex::new(None);

/// Stops the background `ollama serve` instance ONLY if Tafelcut itself spawned it.
pub fn stop_spawned_ollama() {
    if let Ok(mut guard) = SPAWNED_OLLAMA_PID.lock() {
        if let Some(pid) = guard.take() {
            crate::worker::kill_process_tree(pid);
        }
    }
}
const UV_WINDOWS_ZIP_URL: &str =
    "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip";
const OLLAMA_WINDOWS_SETUP_URL: &str = "https://ollama.com/download/OllamaSetup.exe";

#[derive(Deserialize)]
struct OllamaTagsResponse {
    models: Vec<OllamaTag>,
}

#[derive(Deserialize)]
struct OllamaTag {
    name: String,
}

#[derive(Deserialize)]
struct OllamaPullChunk {
    status: Option<String>,
    completed: Option<u64>,
    total: Option<u64>,
    error: Option<String>,
}

fn emit_setup(
    app: &AppHandle,
    step: &str,
    percent: u32,
    message: impl Into<String>,
    log_line: Option<String>,
    status: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        "python-setup-progress",
        PythonSetupProgressEvent {
            step: step.to_string(),
            percent: percent.min(100),
            message: message.into(),
            log_line,
            status: status.to_string(),
            error,
        },
    );
}

pub fn find_source_worker_dir() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("python-worker"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("python-worker"));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("python-worker"));
            candidates.push(dir.join("_up_").join("python-worker"));
            candidates.push(dir.join("resources").join("python-worker"));
        }
    }
    // Compile-time project fallback (especially helpful in `tauri dev`)
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    if let Some(repo_root) = manifest_dir.parent() {
        candidates.push(repo_root.join("python-worker"));
    }
    candidates.into_iter().find(|p| p.join("main.py").exists())
}

fn copy_py_files_recursive(src: &Path, dst: &Path) -> Result<(), String> {
    fs::create_dir_all(dst).map_err(|e| format!("Ordner anlegen fehlgeschlagen ({:?}): {e}", dst))?;
    let entries = fs::read_dir(src)
        .map_err(|e| format!("Quellordner lesen fehlgeschlagen ({:?}): {e}", src))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name_str = name.to_string_lossy();
        // Never overwrite/copy virtualenvs or pycache
        if name_str == ".venv" || name_str == "__pycache__" || name_str == ".pytest_cache" {
            continue;
        }
        let target = dst.join(&name);
        if path.is_dir() {
            copy_py_files_recursive(&path, &target)?;
        } else if path.is_file() {
            fs::copy(&path, &target).map_err(|e| {
                format!(
                    "Kopieren von {:?} nach {:?} fehlgeschlagen: {e}",
                    path, target
                )
            })?;
        }
    }
    Ok(())
}

/// Synchronizes the latest python-worker scripts from project/resources into
/// `%APPDATA%\Tafelcut\python-worker` (preserving `.venv`) and returns that runtime directory.
pub fn sync_and_resolve_worker_dir() -> Option<PathBuf> {
    let managed = managed_worker_dir().ok();
    let source = find_source_worker_dir();

    if let (Some(src), Some(dst)) = (&source, &managed) {
        if src != dst {
            let _ = copy_py_files_recursive(src, dst);
        }
        if dst.join("main.py").exists() {
            return Some(dst.clone());
        }
    }

    if let Some(dst) = managed {
        if dst.join("main.py").exists() {
            return Some(dst);
        }
    }
    source
}

pub fn resolve_worker_dir() -> Option<PathBuf> {
    sync_and_resolve_worker_dir()
}

pub fn resolve_python_interpreter() -> (Option<String>, Option<String>) {
    // 1. Prefer persistent user-level managed venv under %APPDATA%\Tafelcut\python-worker\.venv
    if let Ok(venv_dir) = managed_worker_venv_dir() {
        let managed_py = venv_dir.join("Scripts").join("python.exe");
        if managed_py.exists() {
            return (Some(managed_py.to_string_lossy().to_string()), None);
        }
    }

    // 2. Check project-local .venv
    if let Some(worker_dir) = resolve_worker_dir() {
        let venv_py = worker_dir.join(".venv").join("Scripts").join("python.exe");
        if venv_py.exists() {
            return (Some(venv_py.to_string_lossy().to_string()), None);
        }
    }

    // 3. Probe PATH candidates while rejecting the WindowsApps Microsoft Store alias stub
    for candidate in ["python", "python3", "py"] {
        if let Ok(out) = crate::hidden_cmd(candidate).arg("--version").output() {
            if out.status.success() {
                let stdout = String::from_utf8_lossy(&out.stdout);
                if stdout.contains("Python 3.") {
                    if let Ok(where_out) = crate::hidden_cmd("where.exe").arg(candidate).output() {
                        let first = String::from_utf8_lossy(&where_out.stdout)
                            .lines()
                            .next()
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if !first.is_empty() && !first.contains("WindowsApps") {
                            return (Some(first), None);
                        }
                    }
                    return (Some(candidate.to_string()), None);
                }
            }
        }
    }

    (
        None,
        Some(
            "Kein Python-Worker eingerichtet – klicke auf „Python-Worker automatisch einrichten“."
                .to_string(),
        ),
    )
}

fn check_ffmpeg() -> (bool, Option<String>, bool, Vec<String>) {
    let ver_out = crate::hidden_cmd("ffmpeg").arg("-version").output();
    let (avail, ver) = match ver_out {
        Ok(o) if o.status.success() => {
            let line = String::from_utf8_lossy(&o.stdout)
                .lines()
                .next()
                .map(|s| s.trim().to_string());
            (true, line)
        }
        _ => (false, None),
    };

    let mut nvenc_encoders = Vec::new();
    if avail {
        if let Ok(enc_out) = crate::hidden_cmd("ffmpeg").args(["-hide_banner", "-encoders"]).output() {
            let text = String::from_utf8_lossy(&enc_out.stdout);
            for target in ["h264_nvenc", "hevc_nvenc", "av1_nvenc"] {
                if text.contains(target) {
                    nvenc_encoders.push(target.to_string());
                }
            }
        }
    }
    let nvenc_avail = !nvenc_encoders.is_empty();
    (avail, ver, nvenc_avail, nvenc_encoders)
}

fn check_nvidia_gpu() -> (Option<String>, Option<u64>) {
    let out = crate::hidden_cmd("nvidia-smi")
        .args(["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"])
        .output();

    if let Ok(o) = out {
        if o.status.success() {
            let text = String::from_utf8_lossy(&o.stdout);
            if let Some(first_line) = text.lines().next() {
                let parts: Vec<&str> = first_line.split(',').collect();
                if parts.len() >= 2 {
                    let name = parts[0].trim().to_string();
                    let vram = parts[1].trim().parse::<u64>().ok();
                    return (Some(name), vram);
                }
            }
        }
    }
    (None, None)
}

fn find_ollama_binary() -> Option<PathBuf> {
    if let Some(local_app) = dirs::data_local_dir() {
        let p = local_app.join("Programs").join("Ollama").join("ollama.exe");
        if p.exists() {
            return Some(p);
        }
    }
    let prog_files = PathBuf::from(r"C:\Program Files\Ollama\ollama.exe");
    if prog_files.exists() {
        return Some(prog_files);
    }
    if let Ok(out) = crate::hidden_cmd("where.exe").arg("ollama").output() {
        if out.status.success() {
            if let Some(first) = String::from_utf8_lossy(&out.stdout).lines().next() {
                let trimmed = first.trim();
                if !trimmed.is_empty() {
                    return Some(PathBuf::from(trimmed));
                }
            }
        }
    }
    None
}

/// Silently starts `ollama serve` in the background (no console window on Windows)
/// if http://localhost:11434 is not yet reachable.
pub async fn ensure_ollama_running() -> bool {
    let probe_client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(1400))
        .build()
    {
        Ok(c) => c,
        Err(_) => return false,
    };

    if let Ok(resp) = probe_client.get(format!("{OLLAMA_BASE}/api/tags")).send().await {
        if resp.status().is_success() {
            return true;
        }
    }

    let ollama_bin = find_ollama_binary().unwrap_or_else(|| PathBuf::from("ollama"));
    let mut cmd = crate::hidden_cmd(&ollama_bin);
    // Note: Do NOT combine CREATE_NO_WINDOW with DETACHED_PROCESS on Windows!
    // DETACHED_PROCESS breaks hidden console inheritance and causes every child GPU-probe
    // spawned by `ollama serve` (~15-20 probes on startup) to flash a visible CMD window.
    cmd.arg("serve")
        // Never inherit the portable folder as CWD so Windows never locks the folder
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    match cmd.spawn() {
        Ok(child) => {
            if let Ok(mut guard) = SPAWNED_OLLAMA_PID.lock() {
                *guard = Some(child.id());
            }
        }
        Err(_) => return false,
    }

    for _ in 0..10 {
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        if let Ok(resp) = probe_client.get(format!("{OLLAMA_BASE}/api/tags")).send().await {
            if resp.status().is_success() {
                return true;
            }
        }
    }

    false
}

/// Downloads and silently installs Ollama (user-level, no admin prompt) on fresh PCs if missing.
async fn ensure_ollama_installed_and_running(app: &AppHandle) -> Result<(), String> {
    if ensure_ollama_running().await {
        return Ok(());
    }

    if find_ollama_binary().is_none() {
        emit_setup(
            app,
            "install_ollama",
            4,
            "Lade KI-Dienst (Ollama) für Windows herunter...",
            Some(format!("GET {OLLAMA_WINDOWS_SETUP_URL}")),
            "running",
            None,
        );

        let bin_dir = managed_bin_dir()?;
        let installer_path = bin_dir.join("OllamaSetup.exe");

        let client = reqwest::Client::builder()
            .user_agent("Tafelcut-v2-Installer")
            .build()
            .map_err(|e| format!("HTTP-Client Fehler: {e}"))?;

        let resp = client
            .get(OLLAMA_WINDOWS_SETUP_URL)
            .send()
            .await
            .map_err(|e| format!("Ollama-Download fehlgeschlagen: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("Ollama-Download HTTP-Fehler: {}", resp.status()));
        }

        let total = resp.content_length().unwrap_or(0);
        let mut file = fs::File::create(&installer_path)
            .map_err(|e| format!("Konnte {:?} nicht anlegen: {e}", installer_path))?;

        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        let mut last_pct: u32 = 4;

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("Ollama Download-Stream Fehler: {e}"))?;
            file.write_all(&chunk)
                .map_err(|e| format!("Schreibfehler bei OllamaSetup.exe: {e}"))?;
            downloaded += chunk.len() as u64;
            if total > 0 {
                let pct = 4 + ((downloaded as f64 / total as f64) * 10.0) as u32;
                if pct > last_pct {
                    last_pct = pct;
                    emit_setup(
                        app,
                        "install_ollama",
                        pct,
                        format!(
                            "Lade KI-Dienst (Ollama) herunter ({:.0} / {:.0} MB)...",
                            downloaded as f64 / 1_048_576.0,
                            total as f64 / 1_048_576.0
                        ),
                        None,
                        "running",
                        None,
                    );
                }
            }
        }
        drop(file);

        emit_setup(
            app,
            "install_ollama",
            15,
            "Installiere KI-Dienst (Ollama) lautlos im Hintergrund...",
            Some("OllamaSetup.exe /VERYSILENT /NORESTART".to_string()),
            "running",
            None,
        );

        let inst_clone = installer_path.clone();
        let status = tokio::task::spawn_blocking(move || {
            let mut cmd = crate::hidden_cmd(&inst_clone);
            cmd.args(["/VERYSILENT", "/NORESTART"]);
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            cmd.status()
        })
        .await
        .map_err(|e| format!("Ollama-Installer Task-Fehler: {e}"))?
        .map_err(|e| format!("Ollama-Installer Start fehlgeschlagen: {e}"))?;

        let _ = fs::remove_file(&installer_path);
        if !status.success() {
            return Err(format!("Ollama-Installation fehlgeschlagen (Code {:?})", status.code()));
        }
    }

    emit_setup(
        app,
        "install_ollama",
        18,
        "Starte KI-Dienst (Ollama) im Hintergrund...",
        None,
        "running",
        None,
    );
    let _ = ensure_ollama_running().await;
    Ok(())
}

#[tauri::command]
pub async fn check_system() -> Result<SystemCheckResult, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .map_err(|e| e.to_string())?;

    let mut ollama_reachable = false;
    let mut installed_models = Vec::new();

    if let Ok(resp) = client.get(format!("{OLLAMA_BASE}/api/tags")).send().await {
        if resp.status().is_success() {
            ollama_reachable = true;
            if let Ok(tags) = resp.json::<OllamaTagsResponse>().await {
                installed_models = tags.models.into_iter().map(|m| m.name).collect();
            }
        }
    }

    if !ollama_reachable {
        if ensure_ollama_running().await {
            if let Ok(resp) = client.get(format!("{OLLAMA_BASE}/api/tags")).send().await {
                if resp.status().is_success() {
                    ollama_reachable = true;
                    if let Ok(tags) = resp.json::<OllamaTagsResponse>().await {
                        installed_models = tags.models.into_iter().map(|m| m.name).collect();
                    }
                }
            }
        }
    }

    let (ffmpeg_available, ffmpeg_version, nvenc_available, nvenc_encoders) = check_ffmpeg();
    let (gpu_name, gpu_vram_mb) = check_nvidia_gpu();
    let worker_dir = resolve_worker_dir();
    let worker_script_available = worker_dir.is_some();
    let (python_path, python_error) = resolve_python_interpreter();
    let python_available = python_path.is_some();

    let mut missing_packages = Vec::new();
    let mut worker_packages_ready = false;

    if let (Some(py), Some(wdir)) = (&python_path, &worker_dir) {
        if let Ok(out) = crate::hidden_cmd(py)
            .current_dir(wdir)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .args(["main.py", "--mode", "check-env"])
            .output()
        {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout);
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                    worker_packages_ready = val
                        .get("ready")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    if let Some(arr) = val.get("missing").and_then(|v| v.as_array()) {
                        missing_packages = arr
                            .iter()
                            .filter_map(|v| v.as_str().map(|s| s.to_string()))
                            .collect();
                    }
                }
            }
        }
    }

    Ok(SystemCheckResult {
        ollama_reachable,
        ollama_url: OLLAMA_BASE.to_string(),
        installed_ollama_models: installed_models,
        ffmpeg_available,
        ffmpeg_version,
        nvenc_available,
        nvenc_encoders,
        gpu_name,
        gpu_vram_mb,
        vram_safe_limit_mb: 8192,
        python_available,
        python_path,
        python_error,
        worker_script_available,
        worker_packages_ready,
        missing_python_packages: missing_packages,
    })
}

fn find_uv_exe_recursive(root: &Path) -> Option<PathBuf> {
    let direct = root.join("uv.exe");
    if direct.exists() {
        return Some(direct);
    }
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                let nested = p.join("uv.exe");
                if nested.exists() {
                    return Some(nested);
                }
            }
        }
    }
    None
}

async fn ensure_uv_binary(app: &AppHandle) -> Result<PathBuf, String> {
    let bin_dir = managed_bin_dir()?;
    let target_uv = bin_dir.join("uv.exe");
    if target_uv.exists() {
        return Ok(target_uv);
    }

    // Check if uv is already available in PATH
    if let Ok(out) = crate::hidden_cmd("uv").arg("--version").output() {
        if out.status.success() {
            return Ok(PathBuf::from("uv"));
        }
    }

    emit_setup(
        app,
        "download_uv",
        8,
        "Lade uv (portabler Python-Manager) nach %APPDATA%\\Tafelcut\\bin herunter...",
        Some(format!("GET {UV_WINDOWS_ZIP_URL}")),
        "running",
        None,
    );

    let client = reqwest::Client::builder()
        .user_agent("Tafelcut-v2-Installer")
        .build()
        .map_err(|e| format!("HTTP-Client Fehler: {e}"))?;

    let resp = client
        .get(UV_WINDOWS_ZIP_URL)
        .send()
        .await
        .map_err(|e| format!("uv Download fehlgeschlagen (Internetverbindung prüfen): {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("uv Download HTTP-Fehler: {}", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0);
    let zip_path = bin_dir.join("uv-download.zip");
    let mut file = fs::File::create(&zip_path)
        .map_err(|e| format!("Konnte {:?} nicht anlegen: {e}", zip_path))?;

    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_pct: u32 = 8;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Download-Stream Fehler: {e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Schreibfehler bei uv.zip: {e}"))?;
        downloaded += chunk.len() as u64;
        if total > 0 {
            let pct = 8 + ((downloaded as f64 / total as f64) * 14.0) as u32;
            if pct > last_pct {
                last_pct = pct;
                emit_setup(
                    app,
                    "download_uv",
                    pct,
                    format!(
                        "Lade uv herunter ({:.1} / {:.1} MB)...",
                        downloaded as f64 / 1_048_576.0,
                        total as f64 / 1_048_576.0
                    ),
                    None,
                    "running",
                    None,
                );
            }
        }
    }
    drop(file);

    emit_setup(
        app,
        "extract_uv",
        24,
        "Entpacke uv.exe nach %APPDATA%\\Tafelcut\\bin...",
        Some("tar.exe -xf uv-download.zip".to_string()),
        "running",
        None,
    );

    // Use Windows built-in tar.exe (no PowerShell execution-policy issues)
    let tar_res = crate::hidden_cmd("tar.exe")
        .args(["-xf"])
        .arg(&zip_path)
        .args(["-C"])
        .arg(&bin_dir)
        .output();

    let extracted_ok = tar_res.as_ref().map(|o| o.status.success()).unwrap_or(false);
    if !extracted_ok {
        let ps_res = crate::hidden_cmd("powershell")
            .args([
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-Command",
                &format!(
                    "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                    zip_path.display(),
                    bin_dir.display()
                ),
            ])
            .output()
            .map_err(|e| format!("Entpacken fehlgeschlagen: {e}"))?;
        if !ps_res.status.success() {
            let _ = fs::remove_file(&zip_path);
            return Err(format!(
                "Konnte uv.zip nicht entpacken: {}",
                String::from_utf8_lossy(&ps_res.stderr)
            ));
        }
    }

    let _ = fs::remove_file(&zip_path);
    let found = find_uv_exe_recursive(&bin_dir)
        .ok_or_else(|| "uv.exe wurde nach dem Entpacken nicht gefunden.".to_string())?;
    if found != target_uv {
        fs::copy(&found, &target_uv)
            .map_err(|e| format!("Konnte uv.exe nicht kopieren: {e}"))?;
    }
    Ok(target_uv)
}

fn run_logged_command(
    app: &AppHandle,
    step: &str,
    base_pct: u32,
    max_pct: u32,
    header_msg: &str,
    bin: &Path,
    args: &[String],
) -> Result<(), String> {
    emit_setup(
        app,
        step,
        base_pct,
        header_msg,
        Some(format!("> {} {}", bin.display(), args.join(" "))),
        "running",
        None,
    );

    let mut cmd = crate::hidden_cmd(bin);
    cmd.args(args).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Start von {} fehlgeschlagen: {e}", bin.display()))?;

    let app_err = app.clone();
    let step_err = step.to_string();
    let msg_err = header_msg.to_string();

    let stderr_handle = child.stderr.take().map(|stderr| {
        std::thread::spawn(move || {
            let mut collected = String::new();
            let reader = BufReader::new(stderr);
            let mut tick: u32 = 0;
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim().to_string();
                if trimmed.is_empty() {
                    continue;
                }
                collected.push_str(&trimmed);
                collected.push('\n');
                tick = tick.saturating_add(1);
                let pct = (base_pct + (tick / 3)).min(max_pct);
                emit_setup(&app_err, &step_err, pct, &msg_err, Some(trimmed), "running", None);
            }
            collected
        })
    });

    if let Some(stdout) = child.stdout.take() {
        let reader = BufReader::new(stdout);
        let mut tick: u32 = 0;
        for line in reader.lines().map_while(Result::ok) {
            let trimmed = line.trim().to_string();
            if trimmed.is_empty() {
                continue;
            }
            tick = tick.saturating_add(1);
            let pct = (base_pct + (tick / 3)).min(max_pct);
            emit_setup(app, step, pct, header_msg, Some(trimmed), "running", None);
        }
    }

    let status = child.wait().map_err(|e| format!("Prozess-Fehler: {e}"))?;
    let stderr_text = stderr_handle.and_then(|h| h.join().ok()).unwrap_or_default();

    if !status.success() {
        let tail: String = stderr_text
            .lines()
            .rev()
            .take(8)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(if tail.is_empty() {
            format!("Befehl fehlgeschlagen (Exit-Code {:?})", status.code())
        } else {
            tail
        });
    }
    Ok(())
}

const FFMPEG_ESSENTIALS_ZIP_URL: &str =
    "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";

async fn ensure_ffmpeg_available_for_setup(app: &AppHandle) -> Result<(), String> {
    if check_ffmpeg().0 {
        return Ok(());
    }

    let bin_dir = managed_bin_dir()?;
    let target_ffmpeg = bin_dir.join("ffmpeg.exe");
    let target_ffprobe = bin_dir.join("ffprobe.exe");
    if target_ffmpeg.exists() && target_ffprobe.exists() {
        return Ok(());
    }

    emit_setup(
        app,
        "install_ffmpeg",
        10,
        "Lade Video-Werkzeug (FFmpeg) einmalig nach %APPDATA%\\Tafelcut\\bin herunter...",
        Some(format!("GET {FFMPEG_ESSENTIALS_ZIP_URL}")),
        "running",
        None,
    );

    let client = reqwest::Client::builder()
        .user_agent("Tafelcut-v2-Installer")
        .build()
        .map_err(|e| format!("HTTP-Client Fehler (FFmpeg): {e}"))?;

    let resp = client
        .get(FFMPEG_ESSENTIALS_ZIP_URL)
        .send()
        .await
        .map_err(|e| format!("FFmpeg-Download fehlgeschlagen (Internet prüfen): {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("FFmpeg-Download HTTP-Fehler: {}", resp.status()));
    }

    let total = resp.content_length().unwrap_or(0);
    let zip_path = bin_dir.join("ffmpeg-download.zip");
    let mut file = fs::File::create(&zip_path)
        .map_err(|e| format!("Konnte {:?} nicht anlegen: {e}", zip_path))?;

    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut last_pct: u32 = 10;

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("FFmpeg Download-Stream Fehler: {e}"))?;
        file.write_all(&chunk)
            .map_err(|e| format!("Schreibfehler bei ffmpeg.zip: {e}"))?;
        downloaded += chunk.len() as u64;
        if total > 0 {
            let pct = 10 + ((downloaded as f64 / total as f64) * 12.0) as u32;
            if pct > last_pct {
                last_pct = pct;
                emit_setup(
                    app,
                    "install_ffmpeg",
                    pct,
                    format!(
                        "Lade Video-Werkzeug (FFmpeg) herunter ({:.1} / {:.1} MB)...",
                        downloaded as f64 / 1_048_576.0,
                        total as f64 / 1_048_576.0
                    ),
                    None,
                    "running",
                    None,
                );
            }
        }
    }
    drop(file);

    emit_setup(
        app,
        "install_ffmpeg",
        23,
        "Entpacke ffmpeg.exe & ffprobe.exe nach %APPDATA%\\Tafelcut\\bin...",
        None,
        "running",
        None,
    );

    let zip_clone = zip_path.clone();
    let bin_clone = bin_dir.clone();
    let extract_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let tmp_dir = bin_clone.join("_ffmpeg_extract");
        let _ = fs::remove_dir_all(&tmp_dir);
        fs::create_dir_all(&tmp_dir)
            .map_err(|e| format!("Temporärer Entpack-Ordner fehlgeschlagen: {e}"))?;

        let tar_ok = crate::hidden_cmd("tar.exe")
            .args(["-xf"])
            .arg(&zip_clone)
            .args(["-C"])
            .arg(&tmp_dir)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);

        if !tar_ok {
            let ps_res = crate::hidden_cmd("powershell")
                .args([
                    "-NoProfile",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-Command",
                    &format!(
                        "Expand-Archive -Path '{}' -DestinationPath '{}' -Force",
                        zip_clone.display(),
                        tmp_dir.display()
                    ),
                ])
                .output()
                .map_err(|e| format!("FFmpeg-Entpacken fehlgeschlagen: {e}"))?;
            if !ps_res.status.success() {
                let _ = fs::remove_file(&zip_clone);
                let _ = fs::remove_dir_all(&tmp_dir);
                return Err(format!(
                    "Konnte ffmpeg.zip nicht entpacken: {}",
                    String::from_utf8_lossy(&ps_res.stderr)
                ));
            }
        }

        let mut got_ffmpeg = false;
        if let Ok(entries) = fs::read_dir(&tmp_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                let candidates = [p.join("bin"), p.clone()];
                for cand in candidates {
                    if cand.join("ffmpeg.exe").exists() {
                        fs::copy(cand.join("ffmpeg.exe"), bin_clone.join("ffmpeg.exe"))
                            .map_err(|e| format!("Kopieren von ffmpeg.exe fehlgeschlagen: {e}"))?;
                        got_ffmpeg = true;
                        if cand.join("ffprobe.exe").exists() {
                            let _ =
                                fs::copy(cand.join("ffprobe.exe"), bin_clone.join("ffprobe.exe"));
                        }
                        break;
                    }
                }
                if got_ffmpeg {
                    break;
                }
            }
        }

        let _ = fs::remove_file(&zip_clone);
        let _ = fs::remove_dir_all(&tmp_dir);

        if !got_ffmpeg {
            return Err("ffmpeg.exe wurde im heruntergeladenen Archiv nicht gefunden.".to_string());
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Entpack-Task Fehler: {e}"))?;

    extract_res
}

#[tauri::command]
pub async fn setup_python_worker(app: AppHandle) -> Result<SystemCheckResult, String> {
    emit_setup(
        &app,
        "check",
        2,
        "Prüfe dauerhafte Python-Worker-Umgebung unter %APPDATA%\\Tafelcut\\python-worker\\.venv...",
        None,
        "running",
        None,
    );

    let setup_res: Result<(), String> = async {
        // Ensure Ollama is installed and running (silent user-level install on fresh PCs)
        ensure_ollama_installed_and_running(&app).await?;

        // Ensure FFmpeg & FFprobe are installed once in %APPDATA%\Tafelcut\bin (survives all updates)
        ensure_ffmpeg_available_for_setup(&app).await?;

        let venv_dir = managed_worker_venv_dir()?;
        let venv_python = venv_dir.join("Scripts").join("python.exe");
        let uv_bin = ensure_uv_binary(&app).await?;

        let app_clone = app.clone();
        let venv_dir_clone = venv_dir.clone();
        let venv_py_clone = venv_python.clone();

        tokio::task::spawn_blocking(move || -> Result<(), String> {
            // Create managed Python 3.11 venv if missing
            if !venv_py_clone.exists() {
                run_logged_command(
                    &app_clone,
                    "create_venv",
                    28,
                    46,
                    "Erstelle Python 3.11 .venv (lädt portable Python 3.11 Distribution bei Bedarf)...",
                    &uv_bin,
                    &[
                        "venv".to_string(),
                        "--python".to_string(),
                        "3.11".to_string(),
                        venv_dir_clone.to_string_lossy().to_string(),
                    ],
                )?;
            } else {
                emit_setup(
                    &app_clone,
                    "create_venv",
                    45,
                    "Vorhandene .venv gefunden – prüfe & aktualisiere Pakete...",
                    Some(format!("Python: {}", venv_py_clone.display())),
                    "running",
                    None,
                );
            }

            // 1. Install worker requirements first (faster-whisper, audio-separator, OpenCV, etc.)
            let mut pip_args = vec![
                "pip".to_string(),
                "install".to_string(),
                "--python".to_string(),
                venv_py_clone.to_string_lossy().to_string(),
            ];

            let req_path = resolve_worker_dir().map(|d| d.join("requirements.txt"));
            if let Some(ref rp) = req_path {
                if rp.exists() {
                    pip_args.push("-r".to_string());
                    pip_args.push(rp.to_string_lossy().to_string());
                } else {
                    pip_args.extend([
                        "numpy>=1.26.0".to_string(),
                        "requests>=2.32.0".to_string(),
                        "opencv-python-headless>=4.10.0".to_string(),
                        "faster-whisper>=1.1.0".to_string(),
                        "silero-vad>=5.1.2".to_string(),
                        "audio-separator[gpu]>=0.24.0".to_string(),
                        "onnxruntime-gpu>=1.19.0,<1.24.0".to_string(),
                        "Pillow>=10.4.0".to_string(),
                    ]);
                }
            } else {
                pip_args.extend([
                    "numpy>=1.26.0".to_string(),
                    "requests>=2.32.0".to_string(),
                    "opencv-python-headless>=4.10.0".to_string(),
                    "faster-whisper>=1.1.0".to_string(),
                    "silero-vad>=5.1.2".to_string(),
                    "audio-separator[gpu]>=0.24.0".to_string(),
                    "onnxruntime-gpu>=1.19.0".to_string(),
                    "Pillow>=10.4.0".to_string(),
                ]);
            }

            run_logged_command(
                &app_clone,
                "install_reqs",
                48,
                68,
                "Installiere faster-whisper, audio-separator, onnxruntime-gpu & OpenCV...",
                &uv_bin,
                &pip_args,
            )?;

            // 2. Install CUDA PyTorch (cu124) AFTER requirements.txt so PyPI never overwrites it with torch+cpu
            run_logged_command(
                &app_clone,
                "install_torch",
                70,
                90,
                "Installiere PyTorch mit NVIDIA CUDA-Unterstützung (cu124)...",
                &uv_bin,
                &[
                    "pip".to_string(),
                    "install".to_string(),
                    "--python".to_string(),
                    venv_py_clone.to_string_lossy().to_string(),
                    "--reinstall".to_string(),
                    "--index-url".to_string(),
                    "https://download.pytorch.org/whl/cu124".to_string(),
                    "torch".to_string(),
                    "torchvision".to_string(),
                    "torchaudio".to_string(),
                ],
            )?;

            // 3. faster-whisper & silero-vad pull CPU-only `onnxruntime`, which overwrites
            // `onnxruntime-gpu`'s site-packages/onnxruntime folder and drops CUDAExecutionProvider.
            // Also pin onnxruntime-gpu < 1.24 so it matches PyTorch's bundled CUDA 12.x DLLs (1.24+ needs CUDA 13).
            let _ = run_logged_command(
                &app_clone,
                "fix_onnx_cuda",
                91,
                94,
                "Entferne kollidierendes CPU-onnxruntime für NVIDIA CUDA...",
                &uv_bin,
                &[
                    "pip".to_string(),
                    "uninstall".to_string(),
                    "--python".to_string(),
                    venv_py_clone.to_string_lossy().to_string(),
                    "onnxruntime".to_string(),
                ],
            );

            run_logged_command(
                &app_clone,
                "fix_onnx_cuda",
                94,
                98,
                "Aktiviere onnxruntime-gpu CUDA 12 (CUDAExecutionProvider)...",
                &uv_bin,
                &[
                    "pip".to_string(),
                    "install".to_string(),
                    "--python".to_string(),
                    venv_py_clone.to_string_lossy().to_string(),
                    "--reinstall".to_string(),
                    "--no-deps".to_string(),
                    "onnxruntime-gpu>=1.19.0,<1.24.0".to_string(),
                ],
            )?;

            Ok(())
        })
        .await
        .map_err(|e| format!("Setup-Task Fehler: {e}"))??;

        Ok(())
    }
    .await;

    if let Err(err) = setup_res {
        emit_setup(
            &app,
            "error",
            0,
            "Python-Worker-Einrichtung fehlgeschlagen.",
            Some(err.clone()),
            "error",
            Some(err.clone()),
        );
        return Err(err);
    }

    let check = check_system().await?;
    emit_setup(
        &app,
        "done",
        100,
        "Python-Worker erfolgreich unter %APPDATA%\\Tafelcut\\python-worker\\.venv eingerichtet!",
        None,
        "completed",
        None,
    );
    Ok(check)
}

#[tauri::command]
pub async fn pull_ollama_model(app: AppHandle, model: String) -> Result<(), String> {
    let client = reqwest::Client::new();
    let resp = client
        .post(format!("{OLLAMA_BASE}/api/pull"))
        .json(&serde_json::json!({ "name": model, "stream": true }))
        .send()
        .await
        .map_err(|e| format!("Ollama nicht erreichbar: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("Ollama Pull HTTP-Fehler: {}", resp.status()));
    }

    let mut stream = resp.bytes_stream();
    let mut buffer = String::new();

    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Stream-Fehler: {e}"))?;
        buffer.push_str(&String::from_utf8_lossy(&chunk));

        while let Some(idx) = buffer.find('\n') {
            let line = buffer[..idx].trim().to_string();
            buffer = buffer[idx + 1..].to_string();
            if line.is_empty() {
                continue;
            }
            if let Ok(parsed) = serde_json::from_str::<OllamaPullChunk>(&line) {
                if let Some(err) = parsed.error {
                    let _ = app.emit(
                        "ollama-pull-progress",
                        OllamaPullProgressEvent {
                            model: model.clone(),
                            status: err.clone(),
                            completed_bytes: 0,
                            total_bytes: 1,
                            percent: 0,
                            done: true,
                            error: Some(err.clone()),
                        },
                    );
                    return Err(err);
                }

                let completed = parsed.completed.unwrap_or(0);
                let total = parsed.total.unwrap_or(0);
                let percent = if total > 0 {
                    ((completed as f64 / total as f64) * 100.0).min(100.0) as u32
                } else {
                    0
                };
                let status = parsed.status.unwrap_or_else(|| "Lade...".to_string());
                let done = status.eq_ignore_ascii_case("success");

                let _ = app.emit(
                    "ollama-pull-progress",
                    OllamaPullProgressEvent {
                        model: model.clone(),
                        status,
                        completed_bytes: completed,
                        total_bytes: total,
                        percent: if done { 100 } else { percent },
                        done,
                        error: None,
                    },
                );
            }
        }
    }

    // Always guarantee a final done=true event so the Setup modal never stays locked
    let _ = app.emit(
        "ollama-pull-progress",
        OllamaPullProgressEvent {
            model,
            status: "success".to_string(),
            completed_bytes: 1,
            total_bytes: 1,
            percent: 100,
            done: true,
            error: None,
        },
    );

    Ok(())
}
