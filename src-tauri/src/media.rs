use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, UNIX_EPOCH};

use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::models::{
    AnalysisConfig, AnalysisStageSelection, AudioTrackInfo, ExportConfig, HighlightConfig,
    MediaLoadProgressEvent, ModelSelection, ProjectState, ProxyProgressEvent, WaveformData,
};
use crate::storage::local_cache_root;
use crate::worker::{kill_process_tree, WorkerProcessState};

fn emit_load_progress(
    app: &AppHandle,
    stage: &str,
    percent: u32,
    message: impl Into<String>,
    status: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        "media-load-progress",
        MediaLoadProgressEvent {
            stage: stage.to_string(),
            percent: percent.min(100),
            message: message.into(),
            status: status.to_string(),
            error,
        },
    );
}

fn emit_proxy_progress(
    app: &AppHandle,
    project_id: &str,
    percent: u32,
    speed: Option<String>,
    message: impl Into<String>,
    status: &str,
    proxy_path: Option<String>,
    error: Option<String>,
) {
    let _ = app.emit(
        "proxy-progress",
        ProxyProgressEvent {
            project_id: project_id.to_string(),
            percent: percent.min(100),
            speed,
            message: message.into(),
            status: status.to_string(),
            proxy_path,
            error,
        },
    );
}

fn cache_key_for_video(path: &Path) -> String {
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

fn extract_track_sample_pcm(
    video_path: &str,
    stream_index: u32,
    start_sec: f64,
    sample_sec: f64,
) -> Result<Vec<f32>, String> {
    let mut cmd = crate::hidden_cmd("ffmpeg");
    cmd.args(["-v", "error"]);
    if start_sec > 0.5 {
        cmd.args(["-ss", &format!("{start_sec:.2}")]);
    }
    cmd.args([
        "-i",
        video_path,
        "-t",
        &format!("{sample_sec:.2}"),
        "-map",
        &format!("0:{stream_index}"),
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-f",
        "f32le",
        "pipe:1",
    ]);

    let out = cmd
        .output()
        .map_err(|e| format!("FFmpeg Spur-Check fehlgeschlagen: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!(
            "FFmpeg konnte Stream 0:{stream_index} nicht dekodieren: {stderr}"
        ));
    }

    let sample_count = out.stdout.len() / 4;
    let mut samples = Vec::with_capacity(sample_count);
    for chunk in out.stdout.chunks_exact(4) {
        samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    Ok(samples)
}

/// Returns (avg_db, floor_db, peak_db, silence_percent)
fn analyze_pcm_metrics(samples: &[f32]) -> (f64, f64, f64, f64) {
    if samples.is_empty() {
        return (-70.0, -70.0, -70.0, 100.0);
    }
    let sum_sq: f64 = samples.iter().map(|&s| (s as f64) * (s as f64)).sum();
    let rms = (sum_sq / samples.len() as f64).sqrt();
    let avg_db = 20.0 * rms.max(1e-5).log10();

    let frame_len = 1600; // 100ms at 16kHz
    let mut frame_rms: Vec<f64> = samples
        .chunks_exact(frame_len)
        .map(|chunk| {
            let s: f64 = chunk.iter().map(|&v| (v as f64) * (v as f64)).sum();
            (s / frame_len as f64).sqrt()
        })
        .collect();

    if frame_rms.is_empty() {
        let r = (avg_db * 10.0).round() / 10.0;
        return (r, r, r, if r < -45.0 { 100.0 } else { 0.0 });
    }

    // Silence threshold: -45 dBFS => RMS < 0.005623
    let silent_count = frame_rms.iter().filter(|&&v| v < 0.005623).count();
    let silence_pct = (silent_count as f64 / frame_rms.len() as f64) * 100.0;

    frame_rms.sort_by(|a, b| a.total_cmp(b));
    let p10 = frame_rms[(frame_rms.len() / 10).min(frame_rms.len() - 1)];
    let p99 = frame_rms[((frame_rms.len() * 99) / 100).min(frame_rms.len() - 1)];
    let floor_db = 20.0 * p10.max(1e-5).log10();
    let peak_db = 20.0 * p99.max(1e-5).log10();

    (
        (avg_db * 10.0).round() / 10.0,
        (floor_db * 10.0).round() / 10.0,
        (peak_db * 10.0).round() / 10.0,
        (silence_pct * 10.0).round() / 10.0,
    )
}

fn pcm_correlation(a: &[f32], b: &[f32]) -> (f64, f64, f64, f64) {
    let n = a.len().min(b.len());
    if n < 16000 {
        return (0.0, 0.0, 0.0, 1.0);
    }
    let mut diff_sq = 0.0_f64;
    let mut a_sq = 0.0_f64;
    let mut b_sq = 0.0_f64;
    let mut dot = 0.0_f64;

    for i in 0..n {
        let av = a[i] as f64;
        let bv = b[i] as f64;
        let d = av - bv;
        diff_sq += d * d;
        a_sq += av * av;
        b_sq += bv * bv;
        dot += av * bv;
    }

    let rms_a = (a_sq / n as f64).sqrt();
    let rms_b = (b_sq / n as f64).sqrt();
    let diff_rms = (diff_sq / n as f64).sqrt();
    let denom = (a_sq * b_sq).sqrt();
    let corr = if denom > 1e-9 { dot / denom } else { 0.0 };
    (corr, rms_a, rms_b, diff_rms)
}

fn is_pcm_duplicate(a: &[f32], b: &[f32]) -> bool {
    let (corr, rms_a, rms_b, diff_rms) = pcm_correlation(a, b);
    // Never classify two near-silent tracks (<-48 dBFS) as duplicates of each other
    if rms_a < 0.004 && rms_b < 0.004 {
        return false;
    }
    let max_rms = rms_a.max(rms_b).max(1e-6);
    let rms_ratio = (rms_a - rms_b).abs() / max_rms;
    let rel_diff = diff_rms / max_rms;
    corr > 0.990 && rms_ratio < 0.03 && rel_diff < 0.08
}

fn detect_mix_sum_tracks(pcms: &[Vec<f32>], is_dup: &[bool]) -> Vec<bool> {
    let n = pcms.len();
    let mut is_mix = vec![false; n];
    if n < 3 {
        return is_mix;
    }
    for i in 0..n {
        if is_dup[i] {
            continue;
        }
        let mut correlated_others = 0usize;
        for j in 0..n {
            if i == j || is_dup[j] {
                continue;
            }
            let (corr, rms_i, rms_j, _) = pcm_correlation(&pcms[i], &pcms[j]);
            if rms_i > 0.004 && rms_j > 0.004 && corr > 0.25 && corr < 0.98 {
                correlated_others += 1;
            }
        }
        if correlated_others >= 2 {
            is_mix[i] = true;
        }
    }
    is_mix
}

fn classify_track_role(
    title: &Option<String>,
    avg_db: f64,
    floor_db: f64,
    peak_db: f64,
    silence_pct: f64,
    is_duplicate: bool,
    is_mix_sum: bool,
) -> String {
    if is_duplicate {
        return "duplicate".to_string();
    }
    if is_mix_sum {
        return "mixed".to_string();
    }
    let lower_title = title.as_deref().unwrap_or("").to_lowercase();
    if lower_title.contains("mic")
        || lower_title.contains("mikro")
        || lower_title.contains("voice")
        || lower_title.contains("stimme")
        || lower_title.contains("discord")
        || lower_title.contains("chat")
    {
        return "mic".to_string();
    }
    if lower_title.contains("game")
        || lower_title.contains("desktop")
        || lower_title.contains("spiel")
    {
        return "game".to_string();
    }
    if avg_db < -58.0 || silence_pct > 97.0 {
        return "unknown".to_string();
    }
    let dynamic_range = peak_db - floor_db;
    if floor_db <= -46.0 && dynamic_range >= 14.0 && silence_pct >= 12.0 {
        "mic".to_string()
    } else {
        "mixed".to_string()
    }
}

fn build_human_summary(
    role: &str,
    avg_db: f64,
    silence_pct: f64,
    is_duplicate: bool,
    duplicate_of: Option<u32>,
    is_mix_sum: bool,
) -> String {
    if is_duplicate {
        return format!("Identisch mit Spur {}", duplicate_of.unwrap_or(0) + 1);
    }
    if is_mix_sum {
        return "Summenspur (kombiniert mehrere Spuren)".to_string();
    }
    if avg_db < -58.0 || silence_pct > 97.0 {
        return "Fast durchgehend still".to_string();
    }
    match role {
        "mic" => format!("Vermutlich Stimme ({:.0}% Pausen)", silence_pct),
        "game" => "Vermutlich Spielsound / Desktop".to_string(),
        _ => format!("Gemischte Spur ({:.0}% ruhig)", silence_pct),
    }
}

fn extract_real_waveform_peaks(
    video_path: &str,
    stream_index: u32,
    duration_sec: f64,
) -> Result<(f64, Vec<f64>), String> {
    let target_hz: f64 = if duration_sec <= 3600.0 {
        50.0
    } else {
        (180_000.0 / duration_sec.max(1.0)).clamp(10.0, 50.0)
    };
    let sample_rate: u32 = 1000;
    let step = ((sample_rate as f64) / target_hz).round().max(1.0) as usize;
    let actual_hz = (sample_rate as f64) / (step as f64);

    let out = crate::hidden_cmd("ffmpeg")
        .args([
            "-v",
            "error",
            "-i",
            video_path,
            "-map",
            &format!("0:{stream_index}"),
            "-vn",
            "-sn",
            "-dn",
            "-ac",
            "1",
            "-ar",
            &sample_rate.to_string(),
            "-f",
            "f32le",
            "pipe:1",
        ])
        .output()
        .map_err(|e| format!("Wellenform-Extraktion fehlgeschlagen: {e}"))?;

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(format!("FFmpeg Wellenform-Fehler: {stderr}"));
    }

    let total_samples = out.stdout.len() / 4;
    let n_bins = total_samples / step;
    let mut peaks = Vec::with_capacity(n_bins);

    for bin_idx in 0..n_bins {
        let base = bin_idx * step * 4;
        let mut max_abs = 0.0_f32;
        for s in 0..step {
            let off = base + s * 4;
            let v = f32::from_le_bytes([
                out.stdout[off],
                out.stdout[off + 1],
                out.stdout[off + 2],
                out.stdout[off + 3],
            ])
            .abs();
            if v > max_abs {
                max_abs = v;
            }
        }
        let rounded = ((max_abs.min(1.0) as f64) * 1000.0).round() / 1000.0;
        peaks.push(rounded);
    }

    Ok((actual_hz, peaks))
}

/// Fast non-blocking video import: runs ONLY ffprobe, 60s track check, and waveform extraction.
/// Returns immediately so the editor opens within seconds; proxy rendering happens asynchronously.
#[tauri::command]
pub async fn create_project_from_video(
    app: AppHandle,
    _state: State<'_, WorkerProcessState>,
    video_path: String,
) -> Result<ProjectState, String> {
    let app_for_err = app.clone();

    let result = tokio::task::spawn_blocking(move || -> Result<ProjectState, String> {
        let path = Path::new(&video_path);
        if !path.exists() {
            return Err(format!("Videodatei nicht gefunden: {video_path}"));
        }

        emit_load_progress(
            &app,
            "probe",
            10,
            "1/3: Lese Video- & Audiospur-Metadaten (ffprobe)...",
            "running",
            None,
        );

        let probe_out = crate::hidden_cmd("ffprobe")
            .args([
                "-v",
                "error",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                &video_path,
            ])
            .output()
            .map_err(|e| format!("ffprobe konnte nicht gestartet werden (FFmpeg installiert?): {e}"))?;

        if !probe_out.status.success() {
            let err = String::from_utf8_lossy(&probe_out.stderr).trim().to_string();
            return Err(format!("ffprobe konnte die Datei nicht lesen: {err}"));
        }

        let json: serde_json::Value = serde_json::from_slice(&probe_out.stdout)
            .map_err(|e| format!("Ungültige ffprobe JSON-Antwort: {e}"))?;

        let mut duration_sec = 0.0_f64;
        let mut fps = 60.0_f64;
        let mut width = 1920_u32;
        let mut height = 1080_u32;
        let mut video_bitrate_kbps = 18000_u64;
        let mut raw_audio_streams: Vec<(u32, u32, String, u32, u32, Option<String>, Option<String>)> =
            Vec::new();

        if let Some(fmt) = json.get("format") {
            duration_sec = fmt
                .get("duration")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<f64>().ok())
                .unwrap_or(0.0);
            if let Some(br) = fmt
                .get("bit_rate")
                .and_then(|v| v.as_str())
                .and_then(|s| s.parse::<u64>().ok())
            {
                video_bitrate_kbps = br / 1000;
            }
        }

        let mut found_video = false;
        if let Some(streams) = json.get("streams").and_then(|v| v.as_array()) {
            let mut audio_idx = 0_u32;
            for st in streams {
                let codec_type = st.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
                if codec_type == "video" && !found_video {
                    found_video = true;
                    width = st.get("width").and_then(|v| v.as_u64()).unwrap_or(1920) as u32;
                    height = st.get("height").and_then(|v| v.as_u64()).unwrap_or(1080) as u32;
                    if let Some(rate_str) = st.get("r_frame_rate").and_then(|v| v.as_str()) {
                        let parts: Vec<&str> = rate_str.split('/').collect();
                        if parts.len() == 2 {
                            let num = parts[0].parse::<f64>().unwrap_or(60.0);
                            let den = parts[1].parse::<f64>().unwrap_or(1.0);
                            if den > 0.0 {
                                fps = (num / den * 100.0).round() / 100.0;
                            }
                        }
                    }
                    if duration_sec <= 0.1 {
                        duration_sec = st
                            .get("duration")
                            .and_then(|v| v.as_str())
                            .and_then(|s| s.parse::<f64>().ok())
                            .unwrap_or(1.0);
                    }
                } else if codec_type == "audio" {
                    let stream_index =
                        st.get("index").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
                    let codec = st
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .unwrap_or("aac")
                        .to_string();
                    let channels = st.get("channels").and_then(|v| v.as_u64()).unwrap_or(2) as u32;
                    let sample_rate = st
                        .get("sample_rate")
                        .and_then(|v| v.as_str())
                        .and_then(|s| s.parse::<u32>().ok())
                        .unwrap_or(48000);
                    let tags = st.get("tags");
                    let title = tags
                        .and_then(|t| t.get("title"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .or_else(|| Some(format!("Audiospur {}", audio_idx + 1)));
                    let language = tags
                        .and_then(|t| t.get("language"))
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());

                    raw_audio_streams.push((
                        audio_idx,
                        stream_index,
                        codec,
                        channels,
                        sample_rate,
                        language,
                        title,
                    ));
                    audio_idx += 1;
                }
            }
        }

        if !found_video {
            return Err("Keine gültige Videospur in der Datei gefunden.".to_string());
        }

        // Step 2: Real representative 75s Audio Track Check (explicit stream index 0:<stream_index>)
        let sample_start = if duration_sec > 180.0 {
            (duration_sec * 0.12).min(60.0)
        } else {
            0.0
        };
        let sample_len = duration_sec.clamp(5.0, 75.0);

        emit_load_progress(
            &app,
            "tracks",
            35,
            format!(
                "2/3: Prüfe {} Audiospur(en) (Pegel, Stille & Duplikate)...",
                raw_audio_streams.len()
            ),
            "running",
            None,
        );

        let mut pcms: Vec<Vec<f32>> = Vec::with_capacity(raw_audio_streams.len());
        let mut metrics: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(raw_audio_streams.len());
        let mut dup_flags: Vec<bool> = vec![false; raw_audio_streams.len()];
        let mut dup_of: Vec<Option<u32>> = vec![None; raw_audio_streams.len()];

        for (pos, (_audio_idx, stream_index, _, _, _, _, _)) in
            raw_audio_streams.iter().enumerate()
        {
            let pcm = extract_track_sample_pcm(&video_path, *stream_index, sample_start, sample_len)?;
            metrics.push(analyze_pcm_metrics(&pcm));

            for prev_pos in 0..pos {
                if !dup_flags[prev_pos] && is_pcm_duplicate(&pcm, &pcms[prev_pos]) {
                    dup_flags[pos] = true;
                    dup_of[pos] = Some(raw_audio_streams[prev_pos].0);
                    break;
                }
            }
            pcms.push(pcm);
        }

        let mix_flags = detect_mix_sum_tracks(&pcms, &dup_flags);

        let mut audio_tracks: Vec<AudioTrackInfo> = Vec::with_capacity(raw_audio_streams.len());
        for (pos, (audio_idx, stream_index, codec, channels, sample_rate, language, title)) in
            raw_audio_streams.into_iter().enumerate()
        {
            let (avg_db, floor_db, peak_db, silence_pct) = metrics[pos];
            let is_dup = dup_flags[pos];
            let d_of = dup_of[pos];
            let is_mix = mix_flags[pos];
            let role = classify_track_role(&title, avg_db, floor_db, peak_db, silence_pct, is_dup, is_mix);
            let human_summary = build_human_summary(&role, avg_db, silence_pct, is_dup, d_of, is_mix);

            audio_tracks.push(AudioTrackInfo {
                index: audio_idx,
                stream_index,
                codec,
                channels,
                sample_rate,
                language,
                title,
                average_db: avg_db,
                peak_db,
                noise_floor_db: floor_db,
                silence_percent: silence_pct,
                speech_ratio: None,
                is_duplicate: is_dup,
                duplicate_of: d_of,
                is_mix_sum: is_mix,
                role,
                human_summary,
                speaker_name: None,
            });
        }

        let mut selected_voice_track_indices: Vec<u32> = audio_tracks
            .iter()
            .filter(|t| !t.is_duplicate && !t.is_mix_sum && t.role == "mic")
            .map(|t| t.index)
            .collect();
        if selected_voice_track_indices.is_empty() {
            if let Some(first_non_dup) = audio_tracks.iter().find(|t| !t.is_duplicate) {
                selected_voice_track_indices.push(first_non_dup.index);
            } else if let Some(first) = audio_tracks.first() {
                selected_voice_track_indices.push(first.index);
            }
        }
        let selected_track_idx = selected_voice_track_indices.first().copied();
        let selected_stream_idx = selected_track_idx
            .and_then(|idx| audio_tracks.iter().find(|t| t.index == idx))
            .map(|t| t.stream_index);

        let cache_key = cache_key_for_video(path);
        let cache_dir = local_cache_root()?.join(&cache_key);
        fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("Lokaler Cache-Ordner konnte nicht angelegt werden: {e}"))?;

        // Step 3: Real Audio Waveform Extraction (cached on disk)
        let waveform_cache_file = cache_dir.join("waveform_original.json");
        let waveform = if let Some(stream_idx) = selected_stream_idx {
            if waveform_cache_file.exists() {
                emit_load_progress(
                    &app,
                    "waveform",
                    80,
                    "3/3: Lade zwischengespeicherte Audio-Wellenform...",
                    "running",
                    None,
                );
                fs::read_to_string(&waveform_cache_file)
                    .ok()
                    .and_then(|raw| serde_json::from_str::<WaveformData>(&raw).ok())
                    .unwrap_or_else(|| WaveformData {
                        sample_rate_hz: 50.0,
                        duration_sec: duration_sec.max(1.0),
                        original_peaks: Vec::new(),
                        isolated_vocals_peaks: Vec::new(),
                    })
            } else {
                emit_load_progress(
                    &app,
                    "waveform",
                    68,
                    "3/3: Extrahiere echte Audio-Wellenform (50 Peaks/s)...",
                    "running",
                    None,
                );
                let (actual_hz, peaks) =
                    extract_real_waveform_peaks(&video_path, stream_idx, duration_sec.max(1.0))?;
                let wf = WaveformData {
                    sample_rate_hz: actual_hz,
                    duration_sec: duration_sec.max(1.0),
                    original_peaks: peaks,
                    isolated_vocals_peaks: Vec::new(),
                };
                if let Ok(json_str) = serde_json::to_string(&wf) {
                    let _ = fs::write(&waveform_cache_file, json_str);
                }
                wf
            }
        } else {
            WaveformData {
                sample_rate_hz: 50.0,
                duration_sec: duration_sec.max(1.0),
                original_peaks: Vec::new(),
                isolated_vocals_peaks: Vec::new(),
            }
        };

        // Reuse an already-cached 720p proxy if available, otherwise return immediately without blocking!
        let cached_proxy_path = cache_dir.join("proxy_720p.mp4");
        let existing_proxy = if cached_proxy_path.exists()
            && fs::metadata(&cached_proxy_path)
                .map(|m| m.len() > 8192)
                .unwrap_or(false)
        {
            Some(cached_proxy_path.to_string_lossy().to_string())
        } else {
            None
        };

        let name = path
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Neues Let's Play".to_string());
        let now = chrono::Utc::now().to_rfc3339();
        let default_out = dirs::video_dir()
            .unwrap_or_else(|| PathBuf::from("C:\\Videos"))
            .join("Tafelcut_Exports")
            .to_string_lossy()
            .to_string();

        emit_load_progress(
            &app,
            "done",
            100,
            "Editor bereit! Audiospuren & Wellenform geladen.",
            "completed",
            None,
        );

        Ok(ProjectState {
            version: "0.9.2".to_string(),
            id: Uuid::new_v4().to_string(),
            name,
            is_demo: false,
            source_video_path: video_path,
            proxy_video_path: existing_proxy,
            isolated_vocals_path: None,
            project_file_path: None,
            duration_sec: duration_sec.max(1.0),
            fps: fps.max(1.0),
            width,
            height,
            video_bitrate_kbps,
            created_at: now.clone(),
            updated_at: now,
            audio_tracks,
            analysis_config: AnalysisConfig {
                min_pause_sec: 3.5,
                visual_pause_trigger_sec: 8.0,
                pre_padding_ms: 300,
                post_padding_ms: 400,
                cut_preset: "balanced".to_string(),
                game_context: String::new(),
                remove_pauses: true,
                remove_off_topic: true,
                min_off_topic_sec: 12.0,
                remove_private_talk: true,
                detect_menu_afk: true,
                remove_tech_issues: true,
                remove_repetitions: true,
                protect_tutorials: true,
                protect_ingame_activities: true,
                protect_short_banter: true,
                auto_vocal_separation: true,
                vocal_isolation_mode: "mdx_fast".to_string(),
                audio_energy_safeguard_enabled: true,
                audio_energy_sensitivity: "auto".to_string(),
                audio_energy_threshold_db: -32.0,
                visual_confidence_threshold: 80.0,
                selected_audio_track_index: selected_track_idx,
                selected_voice_track_indices,
                track_speaker_names: std::collections::HashMap::new(),
                track_needs_vocal_isolation: std::collections::HashMap::new(),
                enabled_stages: AnalysisStageSelection::default(),
                custom_prompt: String::new(),
                models: ModelSelection {
                    profile: "turbo".to_string(),
                    whisper_model: "small".to_string(),
                    text_model: "qwen3.5:4b".to_string(),
                    vision_model: "qwen3.5:4b".to_string(),
                },
            },
            cuts: Vec::new(),
            red_zones: Vec::new(),
            episode_splits: Vec::new(),
            highlights: Vec::new(),
            highlight_config: HighlightConfig::default(),
            transcript: Vec::new(),
            waveform,
            export_config: ExportConfig {
                mode: "episodes".to_string(),
                episode_split_mode: "by_count".to_string(),
                desired_episode_count: 2,
                target_episode_min: 30,
                episode_tolerance_min: 5,
                preset: "hevc_max_quality".to_string(),
                video_codec: "hevc_nvenc".to_string(),
                container: "mp4".to_string(),
                rate_control: "cqp".to_string(),
                cqp_value: 23,
                target_bitrate_mbps: 18,
                max_bitrate_mbps: 26,
                audio_handling: "keep_all".to_string(),
                export_audio_track_index: None,
                output_dir: default_out,
                filename_template: "{Projekt}_Folge_{01}".to_string(),
                also_export_fcpxml: false,
                also_export_edl: false,
                export_highlight_landscape: false,
                export_highlight_vertical: false,
            },
        })
    })
    .await
    .map_err(|e| format!("Interner Lade-Fehler: {e}"))?;

    if let Err(ref err_msg) = result {
        emit_load_progress(
            &app_for_err,
            "error",
            0,
            err_msg.clone(),
            "error",
            Some(err_msg.clone()),
        );
    }

    result
}

fn run_bg_proxy_ffmpeg(
    app: &AppHandle,
    active_pid: &Arc<Mutex<Option<u32>>>,
    cancel_flag: &Arc<AtomicBool>,
    job_id: u64,
    current_job_id: &Arc<AtomicU64>,
    project_id: &str,
    video_path: &str,
    proxy_path: &Path,
    duration_sec: f64,
    full_cuda_scale: bool,
) -> Result<(), String> {
    if cancel_flag.load(Ordering::SeqCst) || current_job_id.load(Ordering::SeqCst) != job_id {
        return Err("__CANCELLED__".to_string());
    }

    let tmp_path = proxy_path.with_extension("tmp.mp4");
    let _ = fs::remove_file(&tmp_path);

    let args: Vec<String> = if full_cuda_scale {
        vec![
            "-y".to_string(),
            "-hwaccel".to_string(),
            "cuda".to_string(),
            "-hwaccel_output_format".to_string(),
            "cuda".to_string(),
            "-i".to_string(),
            video_path.to_string(),
            "-vf".to_string(),
            "scale_cuda=1280:-2".to_string(),
            "-r".to_string(),
            "30".to_string(),
            "-c:v".to_string(),
            "h264_nvenc".to_string(),
            "-preset".to_string(),
            "p1".to_string(),
            "-cq".to_string(),
            "30".to_string(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "96k".to_string(),
            "-movflags".to_string(),
            "+faststart".to_string(),
            "-progress".to_string(),
            "pipe:1".to_string(),
            "-nostats".to_string(),
            tmp_path.to_string_lossy().to_string(),
        ]
    } else {
        vec![
            "-y".to_string(),
            "-i".to_string(),
            video_path.to_string(),
            "-vf".to_string(),
            "scale=1280:-2,fps=30".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-c:v".to_string(),
            "h264_nvenc".to_string(),
            "-preset".to_string(),
            "p1".to_string(),
            "-cq".to_string(),
            "30".to_string(),
            "-c:a".to_string(),
            "aac".to_string(),
            "-b:a".to_string(),
            "96k".to_string(),
            "-movflags".to_string(),
            "+faststart".to_string(),
            "-progress".to_string(),
            "pipe:1".to_string(),
            "-nostats".to_string(),
            tmp_path.to_string_lossy().to_string(),
        ]
    };

    let mut child = crate::hidden_cmd("ffmpeg")
        .args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("FFmpeg Proxy-Start fehlgeschlagen: {e}"))?;

    let child_pid = child.id();
    {
        let mut guard = active_pid.lock().unwrap();
        *guard = Some(child_pid);
    }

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

    // Drain stdout in a background thread so we can poll cancellation via child.try_wait() every 100ms
    let app_out = app.clone();
    let proj_out = project_id.to_string();
    let cancel_out = cancel_flag.clone();
    let job_out = current_job_id.clone();
    let stdout_handle = child.stdout.take().map(|stdout| {
        std::thread::spawn(move || {
            let reader = BufReader::new(stdout);
            let mut last_pct: u32 = 0;
            let mut speed: Option<String> = None;
            for line in reader.lines().map_while(Result::ok) {
                if cancel_out.load(Ordering::SeqCst) || job_out.load(Ordering::SeqCst) != job_id {
                    break;
                }
                if let Some(s) = line.strip_prefix("speed=") {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() && trimmed != "N/A" {
                        speed = Some(trimmed.to_string());
                    }
                } else if let Some(us_str) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = us_str.trim().parse::<f64>() {
                        let pct = ((us / 1_000_000.0 / duration_sec.max(1.0)).clamp(0.0, 0.99)
                            * 100.0)
                            .round() as u32;
                        if pct > last_pct {
                            last_pct = pct;
                            if !cancel_out.load(Ordering::SeqCst)
                                && job_out.load(Ordering::SeqCst) == job_id
                            {
                                emit_proxy_progress(
                                    &app_out,
                                    &proj_out,
                                    pct,
                                    speed.clone(),
                                    format!("720p Proxy ({pct}%)"),
                                    "running",
                                    None,
                                    None,
                                );
                            }
                        }
                    }
                }
            }
        })
    });

    let mut cancelled = false;
    let status = loop {
        if cancel_flag.load(Ordering::SeqCst) || current_job_id.load(Ordering::SeqCst) != job_id {
            cancelled = true;
            let _ = child.kill();
            kill_process_tree(child_pid);
            let _ = child.wait();
            break None;
        }
        match child.try_wait() {
            Ok(Some(st)) => break Some(st),
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => {
                let _ = child.kill();
                let _ = fs::remove_file(&tmp_path);
                let mut guard = active_pid.lock().unwrap();
                if *guard == Some(child_pid) {
                    *guard = None;
                }
                return Err(format!("FFmpeg Proxy Wait-Fehler: {e}"));
            }
        }
    };

    {
        let mut guard = active_pid.lock().unwrap();
        if *guard == Some(child_pid) {
            *guard = None;
        }
    }

    let _ = stdout_handle.map(|h| h.join());
    let stderr_text = stderr_handle.and_then(|h| h.join().ok()).unwrap_or_default();

    if cancelled || cancel_flag.load(Ordering::SeqCst) || current_job_id.load(Ordering::SeqCst) != job_id {
        let _ = fs::remove_file(&tmp_path);
        return Err("__CANCELLED__".to_string());
    }

    let final_status = status.unwrap();
    if !final_status.success() {
        let _ = fs::remove_file(&tmp_path);
        let tail: String = stderr_text
            .lines()
            .rev()
            .take(5)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join(" | ");
        return Err(if tail.is_empty() {
            format!("Proxy-Rendering beendet (Code {:?})", final_status.code())
        } else {
            tail
        });
    }

    fs::rename(&tmp_path, proxy_path)
        .map_err(|e| format!("Proxy-Datei konnte nicht gespeichert werden: {e}"))?;
    Ok(())
}

/// Starts 720p NVENC proxy rendering asynchronously in the background without blocking the UI.
#[tauri::command]
pub async fn start_background_proxy(
    app: AppHandle,
    state: State<'_, WorkerProcessState>,
    project_id: String,
    video_path: String,
    duration_sec: f64,
) -> Result<(), String> {
    let path = PathBuf::from(&video_path);
    if !path.exists() {
        return Err(format!("Quelldatei nicht gefunden: {video_path}"));
    }

    // Cancel any previously running background proxy and issue a fresh job ID
    let job_id = state.proxy_job_id.fetch_add(1, Ordering::SeqCst) + 1;
    state.proxy_cancelled.store(false, Ordering::SeqCst);
    {
        let mut guard = state.active_proxy_pid.lock().unwrap();
        if let Some(pid) = guard.take() {
            kill_process_tree(pid);
        }
    }

    let cache_dir = local_cache_root()?.join(cache_key_for_video(&path));
    fs::create_dir_all(&cache_dir)
        .map_err(|e| format!("Cache-Ordner konnte nicht erstellt werden: {e}"))?;
    let proxy_path = cache_dir.join("proxy_720p.mp4");

    if proxy_path.exists() && fs::metadata(&proxy_path).map(|m| m.len() > 8192).unwrap_or(false) {
        emit_proxy_progress(
            &app,
            &project_id,
            100,
            None,
            "720p-Proxy aus Cache geladen",
            "completed",
            Some(proxy_path.to_string_lossy().to_string()),
            None,
        );
        return Ok(());
    }

    let active_pid = state.active_proxy_pid.clone();
    let cancel_flag = state.proxy_cancelled.clone();
    let current_job_id = state.proxy_job_id.clone();

    tokio::spawn(async move {
        emit_proxy_progress(
            &app,
            &project_id,
            1,
            None,
            "Starte 720p CUDA-Proxy im Hintergrund...",
            "running",
            None,
            None,
        );

        let app_bg = app.clone();
        let pid_bg = active_pid.clone();
        let cancel_bg = cancel_flag.clone();
        let job_bg = current_job_id.clone();
        let proj_bg = project_id.clone();
        let vid_bg = video_path.clone();
        let proxy_bg = proxy_path.clone();

        let res = tokio::task::spawn_blocking(move || -> Result<PathBuf, String> {
            let _sleep_guard = crate::SleepInhibitor::acquire();
            // 1. Full CUDA pipeline (scale_cuda=1280:-2, 30fps, h264_nvenc p1 cq 30)
            match run_bg_proxy_ffmpeg(
                &app_bg,
                &pid_bg,
                &cancel_bg,
                job_id,
                &job_bg,
                &proj_bg,
                &vid_bg,
                &proxy_bg,
                duration_sec,
                true,
            ) {
                Ok(()) => return Ok(proxy_bg),
                Err(e) if e == "__CANCELLED__" => return Err(e),
                Err(cuda_err) => {
                    if cancel_bg.load(Ordering::SeqCst) || job_bg.load(Ordering::SeqCst) != job_id {
                        return Err("__CANCELLED__".to_string());
                    }
                    emit_proxy_progress(
                        &app_bg,
                        &proj_bg,
                        2,
                        None,
                        "Fallback auf CPU-Scale + NVENC...",
                        "running",
                        None,
                        None,
                    );
                    run_bg_proxy_ffmpeg(
                        &app_bg,
                        &pid_bg,
                        &cancel_bg,
                        job_id,
                        &job_bg,
                        &proj_bg,
                        &vid_bg,
                        &proxy_bg,
                        duration_sec,
                        false,
                    )
                    .or_else(|fb_err| {
                        if fb_err == "__CANCELLED__"
                            || cancel_bg.load(Ordering::SeqCst)
                            || job_bg.load(Ordering::SeqCst) != job_id
                        {
                            return Err("__CANCELLED__".to_string());
                        }
                        let tmp_path = proxy_bg.with_extension("tmp.mp4");
                        let _ = fs::remove_file(&tmp_path);
                        let out = crate::hidden_cmd("ffmpeg")
                            .args([
                                "-y",
                                "-v",
                                "error",
                                "-i",
                                &vid_bg,
                                "-vf",
                                "scale=1280:-2,fps=30",
                                "-pix_fmt",
                                "yuv420p",
                                "-c:v",
                                "libx264",
                                "-preset",
                                "ultrafast",
                                "-crf",
                                "28",
                                "-c:a",
                                "aac",
                                "-b:a",
                                "96k",
                                "-movflags",
                                "+faststart",
                            ])
                            .arg(&tmp_path)
                            .output()
                            .map_err(|err| format!("CPU-Proxy Fehler: {err}"))?;
                        if !out.status.success() {
                            let _ = fs::remove_file(&tmp_path);
                            return Err(format!(
                                "CUDA: {cuda_err} | Fallback: {fb_err} | CPU: {}",
                                String::from_utf8_lossy(&out.stderr).trim()
                            ));
                        }
                        fs::rename(&tmp_path, &proxy_bg)
                            .map_err(|err| format!("Proxy umbenennen fehlgeschlagen: {err}"))
                    })?;
                    return Ok(proxy_bg);
                }
            }
        })
        .await;

        // Ignore stale jobs replaced by a newer video import
        if current_job_id.load(Ordering::SeqCst) != job_id {
            return;
        }

        match res {
            Ok(Ok(done_path)) => {
                if !cancel_flag.load(Ordering::SeqCst) {
                    emit_proxy_progress(
                        &app,
                        &project_id,
                        100,
                        None,
                        "720p NVENC-Proxy bereit",
                        "completed",
                        Some(done_path.to_string_lossy().to_string()),
                        None,
                    );
                }
            }
            Ok(Err(ref e)) if e == "__CANCELLED__" => {
                let _ = fs::remove_file(proxy_path.with_extension("tmp.mp4"));
                emit_proxy_progress(
                    &app,
                    &project_id,
                    0,
                    None,
                    "Proxy-Erstellung abgebrochen",
                    "cancelled",
                    None,
                    None,
                );
            }
            Ok(Err(err_msg)) => {
                emit_proxy_progress(
                    &app,
                    &project_id,
                    0,
                    None,
                    "Hintergrund-Proxy fehlgeschlagen",
                    "error",
                    None,
                    Some(err_msg),
                );
            }
            Err(join_err) => {
                emit_proxy_progress(
                    &app,
                    &project_id,
                    0,
                    None,
                    "Hintergrund-Proxy abgebrochen",
                    "cancelled",
                    None,
                    Some(join_err.to_string()),
                );
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn cancel_background_proxy(
    app: AppHandle,
    state: State<'_, WorkerProcessState>,
) -> Result<(), String> {
    state.proxy_cancelled.store(true, Ordering::SeqCst);
    state.proxy_job_id.fetch_add(1, Ordering::SeqCst);
    let mut guard = state.active_proxy_pid.lock().unwrap();
    if let Some(pid) = guard.take() {
        kill_process_tree(pid);
    }
    emit_proxy_progress(
        &app,
        "",
        0,
        None,
        "Proxy-Erstellung abgebrochen",
        "cancelled",
        None,
        None,
    );
    Ok(())
}

/// Renders an 8-second audio preview snippet for a single stream (`0:<stream_index>`)
/// so the user can listen to each track inside the Track Confirmation modal.
#[tauri::command]
pub async fn render_track_preview(
    video_path: String,
    stream_index: u32,
    start_sec: f64,
) -> Result<String, String> {
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let path = Path::new(&video_path);
        if !path.exists() {
            return Err(format!("Videodatei nicht gefunden: {video_path}"));
        }
        let cache_dir = local_cache_root()?.join(cache_key_for_video(path));
        fs::create_dir_all(&cache_dir)
            .map_err(|e| format!("Cache-Ordner fehlgeschlagen: {e}"))?;

        let preview_path = cache_dir.join(format!("preview_s{stream_index}.m4a"));

        // Pick an active 8-second window automatically when start_sec < 0
        let chosen_start = if start_sec >= 0.0 {
            start_sec
        } else {
            let scan_start = 15.0_f64;
            if let Ok(pcm) = extract_track_sample_pcm(&video_path, stream_index, scan_start, 75.0) {
                let win = 16000 * 8;
                let step = 16000 * 2;
                let mut best_off = 0usize;
                let mut best_rms = 0.0_f64;
                let mut off = 0usize;
                while off + win <= pcm.len() {
                    let s: f64 = pcm[off..off + win]
                        .iter()
                        .map(|&v| (v as f64) * (v as f64))
                        .sum();
                    let rms = (s / win as f64).sqrt();
                    if rms > best_rms {
                        best_rms = rms;
                        best_off = off;
                    }
                    off += step;
                }
                scan_start + (best_off as f64 / 16000.0)
            } else {
                0.0
            }
        };

        let out = crate::hidden_cmd("ffmpeg")
            .args([
                "-y",
                "-v",
                "error",
                "-ss",
                &format!("{chosen_start:.2}"),
                "-i",
                &video_path,
                "-t",
                "8",
                "-map",
                &format!("0:{stream_index}"),
                "-vn",
                "-sn",
                "-dn",
                "-c:a",
                "aac",
                "-b:a",
                "128k",
                "-movflags",
                "+faststart",
            ])
            .arg(&preview_path)
            .output()
            .map_err(|e| format!("Audio-Vorschau konnte nicht erstellt werden: {e}"))?;

        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(format!("FFmpeg Audio-Vorschau Fehler: {err}"));
        }

        Ok(preview_path.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cancel_media_load(state: State<'_, WorkerProcessState>) -> Result<(), String> {
    let mut guard = state.active_media_pid.lock().unwrap();
    if let Some(pid) = guard.take() {
        kill_process_tree(pid);
    }
    Ok(())
}
