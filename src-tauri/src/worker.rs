use std::io::{BufRead, BufReader};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Emitter, State};

use crate::models::{
    AnalysisProgressEvent, AudioTrackInfo, EpisodeSplit, HighlightClip, HighlightPreviewState,
    ProjectState,
};
use crate::storage::project_cache_dir;
use crate::system_check::{resolve_python_interpreter, sync_and_resolve_worker_dir};

#[derive(Default)]
pub struct WorkerProcessState {
    pub active_analysis_pid: Arc<Mutex<Option<u32>>>,
    pub active_export_pid: Arc<Mutex<Option<u32>>>,
    pub active_media_pid: Arc<Mutex<Option<u32>>>,
    pub active_proxy_pid: Arc<Mutex<Option<u32>>>,
    pub active_highlight_pid: Arc<Mutex<Option<u32>>>,
    pub proxy_cancelled: Arc<AtomicBool>,
    pub proxy_job_id: Arc<AtomicU64>,
    pub highlight_preview_state: Arc<Mutex<Option<HighlightPreviewState>>>,
}

pub fn kill_process_tree(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let _ = crate::hidden_cmd("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = crate::hidden_cmd("kill")
            .args(["-9", &pid.to_string()])
            .output();
    }
}

fn tail_lines(text: &str, max_lines: usize) -> String {
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .rev()
        .take(max_lines)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect::<Vec<_>>()
        .join("\n")
}

#[tauri::command]
pub async fn start_analysis(
    app: AppHandle,
    state: State<'_, WorkerProcessState>,
    project: ProjectState,
) -> Result<(), String> {
    let worker_dir = sync_and_resolve_worker_dir()
        .ok_or_else(|| "python-worker/main.py wurde nicht gefunden.".to_string())?;
    let (py_opt, py_err) = resolve_python_interpreter();
    let py = py_opt.ok_or_else(|| {
        py_err.unwrap_or_else(|| {
            "Kein Python-Worker eingerichtet. Bitte im System-Check auf „Python-Worker automatisch einrichten“ klicken."
                .to_string()
        })
    })?;

    if !Path::new(&project.source_video_path).exists() {
        return Err(format!(
            "Quellvideo existiert nicht auf Datenträger: {}",
            project.source_video_path
        ));
    }

    let workdir = project_cache_dir(&project.id)?;
    let cfg_path = workdir.join("analysis_input.json");
    let input_json = serde_json::to_string_pretty(&project)
        .map_err(|e| format!("Konfiguration konnte nicht serialisiert werden: {e}"))?;
    std::fs::write(&cfg_path, input_json)
        .map_err(|e| format!("Konfigurationsdatei schreiben fehlgeschlagen: {e}"))?;

    let active_pid_arc = state.active_analysis_pid.clone();

    tokio::task::spawn_blocking(move || -> Result<(), String> {
        let _sleep_guard = crate::SleepInhibitor::acquire();
        let main_script = worker_dir.join("main.py");
        let mut cmd = crate::hidden_cmd(&py);
        cmd.current_dir(&worker_dir)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1")
            .arg(&main_script)
            .arg("--mode")
            .arg("analyze")
            .arg("--project-json")
            .arg(&cfg_path)
            .arg("--workdir")
            .arg(&workdir)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Python-Worker Start fehlgeschlagen ({py}): {e}"))?;

        {
            let mut guard = active_pid_arc.lock().unwrap();
            *guard = Some(child.id());
        }

        // Capture full stderr concurrently in a dedicated thread so pipes never deadlock
        let stderr_handle = child.stderr.take().map(|stderr| {
            std::thread::spawn(move || {
                let mut text = String::new();
                let reader = BufReader::new(stderr);
                for line in reader.lines().map_while(Result::ok) {
                    text.push_str(&line);
                    text.push('\n');
                }
                text
            })
        });

        let mut last_error_event: Option<String> = None;
        let mut raw_stdout_lines: Vec<String> = Vec::new();

        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            for line_res in reader.lines() {
                if let Ok(line) = line_res {
                    let trimmed = line.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if let Ok(ev) = serde_json::from_str::<AnalysisProgressEvent>(trimmed) {
                        if ev.status == "error" && !ev.message.trim().is_empty() {
                            last_error_event = Some(ev.message.clone());
                        }
                        let _ = app.emit("analysis-progress", ev);
                    } else {
                        raw_stdout_lines.push(trimmed.to_string());
                    }
                }
            }
        }

        let status = child.wait().map_err(|e| format!("Worker-Wait-Fehler: {e}"))?;
        {
            let mut guard = active_pid_arc.lock().unwrap();
            *guard = None;
        }

        let stderr_text = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();

        if !status.success() {
            let stderr_tail = tail_lines(&stderr_text, 15);
            let stdout_tail = if raw_stdout_lines.is_empty() {
                String::new()
            } else {
                raw_stdout_lines
                    .iter()
                    .rev()
                    .take(10)
                    .rev()
                    .cloned()
                    .collect::<Vec<_>>()
                    .join("\n")
            };

            let mut parts: Vec<String> = Vec::new();
            parts.push(format!(
                "Python-Analyse-Worker abgebrochen (Exit-Code {:?} | Python: {}):",
                status.code(),
                py
            ));
            if !stderr_tail.is_empty() {
                parts.push(stderr_tail);
            } else if let Some(ev_err) = last_error_event {
                parts.push(ev_err);
            } else if !stdout_tail.is_empty() {
                parts.push(stdout_tail);
            } else {
                parts.push("Keine Fehlerausgabe auf stderr/stdout empfangen.".to_string());
            }

            let msg = parts.join("\n");
            let _ = app.emit(
                "analysis-progress",
                AnalysisProgressEvent {
                    stage: 1,
                    total_stages: 5,
                    stage_name: "Fehler".to_string(),
                    percent: 0,
                    stage_percent: Some(0),
                    eta_sec: Some(0),
                    total_eta_sec: Some(0),
                    message: msg.clone(),
                    diary_entry: Some("Bei der Analyse ist leider ein Fehler aufgetreten.".to_string()),
                    diary_kind: Some("warning".to_string()),
                    status: "error".to_string(),
                    vram_hint_mb: Some(0),
                    result_payload: None,
                },
            );
            return Err(msg);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Task-Join-Fehler: {e}"))?
}

#[tauri::command]
pub fn cancel_analysis(state: State<'_, WorkerProcessState>) -> Result<(), String> {
    let mut guard = state.active_analysis_pid.lock().unwrap();
    if let Some(pid) = guard.take() {
        kill_process_tree(pid);
    }
    Ok(())
}

#[tauri::command]
pub async fn inspect_audio_tracks_vad(project: ProjectState) -> Result<Vec<AudioTrackInfo>, String> {
    let worker_dir = match sync_and_resolve_worker_dir() {
        Some(d) => d,
        None => return Ok(project.audio_tracks),
    };
    let (py_opt, _) = resolve_python_interpreter();
    let py = match py_opt {
        Some(p) => p,
        None => return Ok(project.audio_tracks),
    };

    let workdir = project_cache_dir(&project.id)?;
    let proj_path = workdir.join("track_inspect_input.json");
    let out_path = workdir.join("track_inspect_output.json");
    std::fs::write(
        &proj_path,
        serde_json::to_string_pretty(&project).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    let fallback_tracks = project.audio_tracks.clone();
    tokio::task::spawn_blocking(move || -> Result<Vec<AudioTrackInfo>, String> {
        let main_script = worker_dir.join("main.py");
        let out = crate::hidden_cmd(&py)
            .current_dir(&worker_dir)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1")
            .arg(&main_script)
            .arg("--mode")
            .arg("inspect-tracks")
            .arg("--project-json")
            .arg(&proj_path)
            .arg("--output-json")
            .arg(&out_path)
            .output();

        if let Ok(res) = out {
            if res.status.success() {
                if let Ok(raw) = std::fs::read_to_string(&out_path) {
                    if let Ok(parsed) = serde_json::from_str::<Vec<AudioTrackInfo>>(&raw) {
                        if !parsed.is_empty() {
                            return Ok(parsed);
                        }
                    }
                }
            }
        }
        Ok(fallback_tracks)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn compute_episode_splits(
    project: ProjectState,
    split_mode: Option<String>,
    desired_count: Option<u32>,
    target_min: u32,
    tolerance_min: u32,
) -> Result<Vec<EpisodeSplit>, String> {
    let worker_dir = sync_and_resolve_worker_dir()
        .ok_or_else(|| "python-worker/main.py nicht gefunden.".to_string())?;
    let (py_opt, py_err) = resolve_python_interpreter();
    let py = py_opt.ok_or_else(|| {
        py_err.unwrap_or_else(|| {
            "Kein Python-Worker eingerichtet. Bitte zuerst im System-Check automatisch einrichten."
                .to_string()
        })
    })?;

    let workdir = project_cache_dir(&project.id)?;
    let proj_path = workdir.join("split_input.json");
    let out_path = workdir.join("split_output.json");
    std::fs::write(
        &proj_path,
        serde_json::to_string_pretty(&project).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    let mode_val = split_mode.unwrap_or_else(|| project.export_config.episode_split_mode.clone());
    let count_val = desired_count.unwrap_or(project.export_config.desired_episode_count).max(1);

    tokio::task::spawn_blocking(move || -> Result<Vec<EpisodeSplit>, String> {
        let main_script = worker_dir.join("main.py");
        let out = crate::hidden_cmd(&py)
            .current_dir(&worker_dir)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1")
            .arg(&main_script)
            .arg("--mode")
            .arg("split-episodes")
            .arg("--project-json")
            .arg(&proj_path)
            .arg("--output-json")
            .arg(&out_path)
            .arg("--split-mode")
            .arg(&mode_val)
            .arg("--desired-count")
            .arg(count_val.to_string())
            .arg("--target-min")
            .arg(target_min.to_string())
            .arg("--tolerance-min")
            .arg(tolerance_min.to_string())
            .output()
            .map_err(|e| format!("Episode-Split Worker Fehler: {e}"))?;

        if !out.status.success() {
            let err_tail = tail_lines(&String::from_utf8_lossy(&out.stderr), 15);
            return Err(if err_tail.is_empty() {
                format!("Episode-Split Worker beendet mit Code {:?}", out.status.code())
            } else {
                format!("Episode-Split Worker Fehler:\n{err_tail}")
            });
        }

        let raw = std::fs::read_to_string(&out_path)
            .map_err(|e| format!("Split-Ausgabe nicht lesbar: {e}"))?;
        serde_json::from_str::<Vec<EpisodeSplit>>(&raw).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn find_highlights(project: ProjectState) -> Result<Vec<HighlightClip>, String> {
    let worker_dir = sync_and_resolve_worker_dir()
        .ok_or_else(|| "python-worker/main.py nicht gefunden.".to_string())?;
    let (py_opt, py_err) = resolve_python_interpreter();
    let py = py_opt.ok_or_else(|| {
        py_err.unwrap_or_else(|| {
            "Kein Python-Worker eingerichtet. Bitte zuerst im System-Check auf „Einrichten“ klicken."
                .to_string()
        })
    })?;

    let workdir = project_cache_dir(&project.id)?;
    let proj_path = workdir.join("highlights_input.json");
    let out_path = workdir.join("highlights_output.json");
    let max_dur = project.highlight_config.max_duration_sec.clamp(15, 180);

    std::fs::write(
        &proj_path,
        serde_json::to_string_pretty(&project).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    tokio::task::spawn_blocking(move || -> Result<Vec<HighlightClip>, String> {
        let main_script = worker_dir.join("main.py");
        let out = crate::hidden_cmd(&py)
            .current_dir(&worker_dir)
            .env("PYTHONUTF8", "1")
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONUNBUFFERED", "1")
            .arg(&main_script)
            .arg("--mode")
            .arg("find-highlights")
            .arg("--project-json")
            .arg(&proj_path)
            .arg("--output-json")
            .arg(&out_path)
            .arg("--workdir")
            .arg(&workdir)
            .arg("--max-duration")
            .arg(max_dur.to_string())
            .output()
            .map_err(|e| format!("Highlight-Worker Fehler: {e}"))?;

        if !out.status.success() {
            let err_tail = tail_lines(&String::from_utf8_lossy(&out.stderr), 15);
            return Err(if err_tail.is_empty() {
                format!("Highlight-Worker beendet mit Code {:?}", out.status.code())
            } else {
                format!("Highlight-Worker Fehler:\n{err_tail}")
            });
        }

        let raw = std::fs::read_to_string(&out_path)
            .map_err(|e| format!("Highlight-Ausgabe nicht lesbar: {e}"))?;
        serde_json::from_str::<Vec<HighlightClip>>(&raw).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
