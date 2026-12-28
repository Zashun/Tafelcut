use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::models::{AppSettings, CacheCleanupResult, CacheStats, ModelSelection, ProjectState};

/// Persistent roaming config & managed worker root: `%APPDATA%\Tafelcut`
pub fn app_data_root() -> Result<PathBuf, String> {
    let base = dirs::config_dir()
        .ok_or_else(|| "Konnte %APPDATA% nicht ermitteln.".to_string())?;
    let dir = base.join("Tafelcut");
    fs::create_dir_all(&dir).map_err(|e| format!("Fehler beim Anlegen von {:?}: {e}", dir))?;
    Ok(dir)
}

/// Persistent local cache root for 720p NVENC proxies & temp files: `%LOCALAPPDATA%\Tafelcut\cache`
pub fn local_cache_root() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir()
        .or_else(dirs::cache_dir)
        .ok_or_else(|| "Konnte %LOCALAPPDATA% nicht ermitteln.".to_string())?;
    let dir = base.join("Tafelcut").join("cache");
    fs::create_dir_all(&dir).map_err(|e| format!("Fehler beim Anlegen von {:?}: {e}", dir))?;
    Ok(dir)
}

/// Persistent local projects directory for autosaved `.tafelcut` files: `%LOCALAPPDATA%\Tafelcut\projects`
pub fn local_projects_root() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir()
        .or_else(dirs::cache_dir)
        .ok_or_else(|| "Konnte %LOCALAPPDATA% nicht ermitteln.".to_string())?;
    let dir = base.join("Tafelcut").join("projects");
    fs::create_dir_all(&dir).map_err(|e| format!("Fehler beim Anlegen von {:?}: {e}", dir))?;
    Ok(dir)
}

pub fn project_cache_dir(project_id: &str) -> Result<PathBuf, String> {
    let safe_id: String = project_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    let dir = local_cache_root()?.join(safe_id);
    fs::create_dir_all(&dir).map_err(|e| format!("Fehler beim Anlegen des Cache-Ordners: {e}"))?;
    Ok(dir)
}

pub fn managed_bin_dir() -> Result<PathBuf, String> {
    let dir = app_data_root()?.join("bin");
    fs::create_dir_all(&dir).map_err(|e| format!("Fehler beim Anlegen von {:?}: {e}", dir))?;
    Ok(dir)
}

pub fn managed_worker_dir() -> Result<PathBuf, String> {
    let dir = app_data_root()?.join("python-worker");
    fs::create_dir_all(&dir).map_err(|e| format!("Fehler beim Anlegen von {:?}: {e}", dir))?;
    Ok(dir)
}

pub fn managed_worker_venv_dir() -> Result<PathBuf, String> {
    Ok(managed_worker_dir()?.join(".venv"))
}

pub fn default_settings() -> AppSettings {
    let default_out = dirs::video_dir()
        .unwrap_or_else(|| PathBuf::from("C:\\Videos"))
        .join("Tafelcut_Exports")
        .to_string_lossy()
        .to_string();

    AppSettings {
        first_run_completed: false,
        preferred_models: ModelSelection {
            profile: "turbo".to_string(),
            whisper_model: "small".to_string(),
            text_model: "qwen3.5:4b".to_string(),
            vision_model: "qwen3.5:4b".to_string(),
        },
        default_output_dir: default_out,
        auto_background_proxy_for_mp4: false,
        track_presets: std::collections::HashMap::new(),
    }
}

#[tauri::command]
pub fn load_app_settings() -> Result<AppSettings, String> {
    let path = app_data_root()?.join("settings.json");
    if !path.exists() {
        return Ok(default_settings());
    }
    let raw = fs::read_to_string(&path).map_err(|e| format!("Settings lesen fehlgeschlagen: {e}"))?;
    serde_json::from_str::<AppSettings>(&raw)
        .map_err(|e| format!("Ungültige settings.json: {e}"))
}

#[tauri::command]
pub fn save_app_settings(settings: AppSettings) -> Result<(), String> {
    let path = app_data_root()?.join("settings.json");
    let json = serde_json::to_string_pretty(&settings)
        .map_err(|e| format!("Serialisierung fehlgeschlagen: {e}"))?;
    fs::write(&path, json).map_err(|e| format!("Settings schreiben fehlgeschlagen: {e}"))
}

#[tauri::command]
pub fn load_project(path: String) -> Result<ProjectState, String> {
    let raw = fs::read_to_string(Path::new(&path))
        .map_err(|e| format!("Projektdatei konnte nicht gelesen werden: {e}"))?;
    let mut project: ProjectState = serde_json::from_str(&raw)
        .map_err(|e| format!("Ungültiges .tafelcut-Format: {e}"))?;
    project.project_file_path = Some(path);
    Ok(project)
}

#[tauri::command]
pub fn save_project(path: String, project: ProjectState) -> Result<(), String> {
    let p = Path::new(&path);
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Ordner anlegen fehlgeschlagen: {e}"))?;
    }
    let json = serde_json::to_string_pretty(&project)
        .map_err(|e| format!("Projekt-Serialisierung fehlgeschlagen: {e}"))?;
    let tmp = p.with_extension("tafelcut.tmp");
    fs::write(&tmp, &json).map_err(|e| format!("Projekt speichern fehlgeschlagen: {e}"))?;
    if let Err(_) = fs::rename(&tmp, p) {
        fs::write(p, &json).map_err(|e| format!("Projekt speichern fehlgeschlagen: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn sanitize_project_filename(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').to_string();
    if trimmed.is_empty() {
        "Unbenanntes_Projekt".to_string()
    } else {
        trimmed.chars().take(64).collect()
    }
}

#[tauri::command]
pub fn get_projects_dir() -> Result<String, String> {
    Ok(local_projects_root()?.to_string_lossy().to_string())
}

#[tauri::command]
pub fn autosave_project(mut project: ProjectState) -> Result<String, String> {
    let projects_dir = local_projects_root()?;
    let safe_name = sanitize_project_filename(&project.name);
    let short_id: String = project
        .id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    let expected_name = format!("{safe_name}_{short_id}.tafelcut");
    let target_path = match &project.project_file_path {
        Some(existing) if !existing.trim().is_empty() => {
            let ex_path = PathBuf::from(existing);
            // If file already lives in %LOCALAPPDATA%\Tafelcut\projects, update its filename when renamed
            if ex_path.parent().map(|p| p == projects_dir).unwrap_or(false) {
                let desired = projects_dir.join(&expected_name);
                if ex_path != desired && ex_path.exists() {
                    let _ = fs::remove_file(&ex_path);
                }
                desired
            } else {
                ex_path
            }
        }
        _ => projects_dir.join(&expected_name),
    };

    let target_str = target_path.to_string_lossy().to_string();
    project.project_file_path = Some(target_str.clone());
    project.updated_at = chrono::Utc::now().to_rfc3339();
    save_project(target_str.clone(), project)?;
    Ok(target_str)
}

fn dir_size_bytes(path: &Path) -> u64 {
    let mut total = 0_u64;
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total = total.saturating_add(dir_size_bytes(&p));
            } else if let Ok(meta) = entry.metadata() {
                total = total.saturating_add(meta.len());
            }
        }
    }
    total
}

fn dir_latest_modified(path: &Path) -> SystemTime {
    let mut latest = fs::metadata(path)
        .and_then(|m| m.modified())
        .unwrap_or(UNIX_EPOCH);
    if let Ok(entries) = fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            let t = if p.is_dir() {
                dir_latest_modified(&p)
            } else {
                entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .unwrap_or(UNIX_EPOCH)
            };
            if t > latest {
                latest = t;
            }
        }
    }
    latest
}

fn video_cache_key_for_exclusion(video_path: &str) -> String {
    let path = Path::new(video_path);
    let mut hasher = DefaultHasher::new();
    path.to_string_lossy().to_lowercase().hash(&mut hasher);
    if let Ok(meta) = fs::metadata(path) {
        meta.len().hash(&mut hasher);
        if let Ok(modified) = meta.modified() {
            if let Ok(dur) = modified.duration_since(UNIX_EPOCH) {
                dur.as_secs().hash(&mut hasher);
            }
        }
    }
    format!("v_{:016x}", hasher.finish())
}

fn is_protected_cache_folder(
    folder_name: &str,
    current_project_id: Option<&str>,
    current_video_key: Option<&str>,
) -> bool {
    if folder_name == "_models" {
        return true;
    }
    if let Some(pid) = current_project_id {
        let safe_id: String = pid
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        if !safe_id.is_empty() && folder_name == safe_id {
            return true;
        }
    }
    if let Some(vk) = current_video_key {
        if !vk.is_empty() && folder_name == vk {
            return true;
        }
    }
    false
}

#[tauri::command]
pub fn get_cache_stats(
    current_project_id: Option<String>,
    current_video_path: Option<String>,
) -> Result<CacheStats, String> {
    let root = local_cache_root()?;
    let vid_key = current_video_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(video_cache_key_for_exclusion);

    let mut total_bytes = 0_u64;
    let mut inactive_bytes = 0_u64;
    let mut folder_count = 0_u32;
    let mut inactive_folder_count = 0_u32;

    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let sz = dir_size_bytes(&p);
            total_bytes = total_bytes.saturating_add(sz);
            folder_count += 1;
            if !is_protected_cache_folder(&name, current_project_id.as_deref(), vid_key.as_deref())
            {
                inactive_bytes = inactive_bytes.saturating_add(sz);
                inactive_folder_count += 1;
            }
        }
    }

    Ok(CacheStats {
        total_bytes,
        inactive_bytes,
        folder_count,
        inactive_folder_count,
        cache_path: root.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn cleanup_old_cache(
    current_project_id: Option<String>,
    current_video_path: Option<String>,
    older_than_days: u32,
    remove_all_inactive: bool,
) -> Result<CacheCleanupResult, String> {
    let root = local_cache_root()?;
    let vid_key = current_video_path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(video_cache_key_for_exclusion);
    let now = SystemTime::now();
    let cutoff = now
        .checked_sub(Duration::from_secs(u64::from(older_than_days) * 86_400))
        .unwrap_or(UNIX_EPOCH);

    let mut candidates: Vec<(PathBuf, SystemTime, u64)> = Vec::new();
    let mut total_before = 0_u64;

    if let Ok(entries) = fs::read_dir(&root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if !p.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            let sz = dir_size_bytes(&p);
            total_before = total_before.saturating_add(sz);
            if is_protected_cache_folder(&name, current_project_id.as_deref(), vid_key.as_deref()) {
                continue;
            }
            let mtime = dir_latest_modified(&p);
            if remove_all_inactive || mtime <= cutoff {
                candidates.push((p, mtime, sz));
            }
        }
    }

    // Always delete oldest folders first
    candidates.sort_by_key(|(_, mtime, _)| *mtime);

    let mut removed_folders = 0_u32;
    let mut freed_bytes = 0_u64;
    for (path, _, sz) in candidates {
        if fs::remove_dir_all(&path).is_ok() {
            removed_folders += 1;
            freed_bytes = freed_bytes.saturating_add(sz);
        }
    }

    Ok(CacheCleanupResult {
        removed_folders,
        freed_bytes,
        remaining_bytes: total_before.saturating_sub(freed_bytes),
    })
}
