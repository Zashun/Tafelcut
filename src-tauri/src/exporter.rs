use std::fs;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

static EXPORT_CANCELLED: AtomicBool = AtomicBool::new(false);
static HIGHLIGHT_CANCELLED: AtomicBool = AtomicBool::new(false);

pub fn mark_export_cancelled() {
    EXPORT_CANCELLED.store(true, Ordering::SeqCst);
}

pub fn mark_highlight_cancelled() {
    HIGHLIGHT_CANCELLED.store(true, Ordering::SeqCst);
}

use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::models::{
    CutSegment, EpisodeSizeEstimate, ExportConfig, ExportProgressEvent, HighlightClip,
    HighlightConfig, HighlightPreviewState, ProjectState, RedZone, SizeEstimateResult,
};
use crate::storage::project_cache_dir;
use crate::worker::{kill_process_tree, WorkerProcessState};

#[derive(Debug, Clone)]
struct Interval {
    start: f64,
    end: f64,
}

/// FFmpeg 8/9+ removed `-filter_complex_script` in favor of `-/filter_complex` (introduced in FFmpeg 7.0).
/// Detect once per process so both bundled FFmpeg 9.1 and older system FFmpeg 5/6 work seamlessly.
fn filter_complex_file_flag() -> &'static str {
    static FLAG: OnceLock<&'static str> = OnceLock::new();
    *FLAG.get_or_init(|| {
        if let Ok(out) = crate::hidden_cmd("ffmpeg").arg("-version").output() {
            let first_line = String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .unwrap_or("")
                .to_string();
            if let Some(rest) = first_line.strip_prefix("ffmpeg version ") {
                let ver_token = rest.split_whitespace().next().unwrap_or("");
                if ver_token.starts_with('N') || ver_token.starts_with("git") {
                    return "-/filter_complex";
                }
                if let Some(major_str) = ver_token.split('.').next() {
                    if let Ok(major) = major_str.parse::<u32>() {
                        return if major >= 7 {
                            "-/filter_complex"
                        } else {
                            "-filter_complex_script"
                        };
                    }
                }
            }
        }
        "-/filter_complex"
    })
}

fn merge_intervals(mut items: Vec<Interval>) -> Vec<Interval> {
    items.retain(|i| i.end > i.start + 0.01);
    items.sort_by(|a, b| a.start.total_cmp(&b.start));
    let mut merged: Vec<Interval> = Vec::new();
    for item in items {
        if let Some(last) = merged.last_mut() {
            if item.start <= last.end + 0.001 {
                last.end = last.end.max(item.end);
                continue;
            }
        }
        merged.push(item);
    }
    merged
}

fn subtract_zones(interval: Interval, zones: &[Interval]) -> Vec<Interval> {
    let mut pieces = vec![interval];
    for z in zones {
        let mut next = Vec::new();
        for p in pieces {
            if z.end <= p.start || z.start >= p.end {
                next.push(p);
            } else {
                if z.start > p.start + 0.01 {
                    next.push(Interval {
                        start: p.start,
                        end: z.start,
                    });
                }
                if z.end < p.end - 0.01 {
                    next.push(Interval {
                        start: z.end,
                        end: p.end,
                    });
                }
            }
        }
        pieces = next;
    }
    pieces
}

fn compute_keep_intervals(
    duration_sec: f64,
    cuts: &[CutSegment],
    red_zones: &[RedZone],
    range_start: f64,
    range_end: f64,
) -> Vec<Interval> {
    let clamped_start = range_start.max(0.0);
    let clamped_end = range_end.min(duration_sec);
    if clamped_end <= clamped_start {
        return Vec::new();
    }

    let merged_zones = merge_intervals(
        red_zones
            .iter()
            .map(|rz| Interval {
                start: rz.start.min(rz.end),
                end: rz.start.max(rz.end),
            })
            .collect(),
    );

    let mut effective_cuts = Vec::new();
    for cut in cuts {
        if !cut.enabled {
            continue;
        }
        let s = cut.start.min(cut.end);
        let e = cut.start.max(cut.end);
        if e - s <= 0.01 {
            continue;
        }
        for rem in subtract_zones(Interval { start: s, end: e }, &merged_zones) {
            if rem.end > clamped_start && rem.start < clamped_end {
                effective_cuts.push(Interval {
                    start: rem.start.max(clamped_start),
                    end: rem.end.min(clamped_end),
                });
            }
        }
    }

    let merged_cuts = merge_intervals(effective_cuts);
    let mut keeps = Vec::new();
    let mut cursor = clamped_start;
    for c in merged_cuts {
        if c.start > cursor + 0.01 {
            keeps.push(Interval {
                start: cursor,
                end: c.start,
            });
        }
        cursor = cursor.max(c.end);
    }
    if clamped_end > cursor + 0.01 {
        keeps.push(Interval {
            start: cursor,
            end: clamped_end,
        });
    }
    keeps
}

struct PlannedEpisode {
    index: u32,
    title: String,
    filename: String,
    keeps: Vec<Interval>,
    net_duration_sec: f64,
}

fn sanitize_name(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| match c {
            '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '_',
            c if c.is_whitespace() => '_',
            c => c,
        })
        .collect();
    let trimmed = s.trim_matches('_').to_string();
    if trimmed.is_empty() {
        "Tafelcut_Projekt".to_string()
    } else {
        trimmed
    }
}

fn format_episode_filename(
    template: &str,
    project_name: &str,
    ep_idx: u32,
    container: &str,
    single_mode: bool,
) -> String {
    let safe = sanitize_name(project_name);
    if single_mode {
        return format!("{safe}_Vorschnitt.{container}");
    }
    let num2 = format!("{ep_idx:02}");
    let mut base = if template.trim().is_empty() {
        "{Projekt}_Folge_{01}".to_string()
    } else {
        template.trim().to_string()
    };
    base = base
        .replace("{Projekt}", &safe)
        .replace("{projekt}", &safe)
        .replace("{01}", &num2)
        .replace("{1}", &ep_idx.to_string());
    if !base.to_lowercase().ends_with(&format!(".{container}")) {
        base = format!("{base}.{container}");
    }
    base
}

fn plan_episodes(project: &ProjectState, cfg: &ExportConfig) -> Vec<PlannedEpisode> {
    if cfg.mode == "single" {
        let keeps = compute_keep_intervals(
            project.duration_sec,
            &project.cuts,
            &project.red_zones,
            0.0,
            project.duration_sec,
        );
        let net: f64 = keeps.iter().map(|k| k.end - k.start).sum();
        return vec![PlannedEpisode {
            index: 1,
            title: format!("{} (Gesamtvideo)", project.name),
            filename: format_episode_filename(
                &cfg.filename_template,
                &project.name,
                1,
                &cfg.container,
                true,
            ),
            keeps,
            net_duration_sec: net,
        }];
    }

    let mut splits = project.episode_splits.clone();
    splits.retain(|s| s.time > 5.0 && s.time < project.duration_sec - 5.0);
    splits.sort_by(|a, b| a.time.total_cmp(&b.time));

    let mut boundaries: Vec<(f64, Option<String>)> = splits
        .into_iter()
        .map(|s| (s.time, Some(s.title)))
        .collect();
    boundaries.push((project.duration_sec, None));

    let mut planned = Vec::new();
    let mut prev = 0.0;
    for (idx, (end_t, title_opt)) in boundaries.into_iter().enumerate() {
        let ep_idx = (idx + 1) as u32;
        let keeps = compute_keep_intervals(
            project.duration_sec,
            &project.cuts,
            &project.red_zones,
            prev,
            end_t,
        );
        let net: f64 = keeps.iter().map(|k| k.end - k.start).sum();
        let title = title_opt.unwrap_or_else(|| format!("Folge {ep_idx}"));
        let filename = format_episode_filename(
            &cfg.filename_template,
            &project.name,
            ep_idx,
            &cfg.container,
            false,
        );
        planned.push(PlannedEpisode {
            index: ep_idx,
            title,
            filename,
            keeps,
            net_duration_sec: net,
        });
        prev = end_t;
    }
    planned
}

fn is_nvenc_codec(codec: &str) -> bool {
    matches!(codec, "hevc_nvenc" | "h264_nvenc" | "av1_nvenc")
}

fn codec_args(cfg: &ExportConfig) -> Vec<String> {
    if cfg.video_codec == "copy" {
        return vec!["-c:v".to_string(), "copy".to_string()];
    }
    let mut args = codec_args_for_segment(cfg, false);

    if cfg.video_codec == "hevc_nvenc" && (cfg.container == "mp4" || cfg.container == "mov") {
        args.extend(["-tag:v".to_string(), "hvc1".to_string()]);
    }
    if cfg.container == "mp4" || cfg.container == "mov" {
        args.extend(["-movflags".to_string(), "+faststart".to_string()]);
    }

    args
}

/// Encoder args for intermediate MKV segments.
/// When `cuda_zero_copy` is true, frames stay in GPU VRAM (`-hwaccel_output_format cuda`),
/// so we omit `-pix_fmt yuv420p` (which would force a GPU->CPU download) and instead constrain
/// NVENC directly to 8-bit Main/High output.
fn codec_args_for_segment(cfg: &ExportConfig, cuda_zero_copy: bool) -> Vec<String> {
    let mut args = vec!["-c:v".to_string(), cfg.video_codec.clone()];

    if !cuda_zero_copy {
        // Enforce 8-bit yuv420p for 100% CapCut Desktop, Windows, and QuickTime compatibility
        args.extend(["-pix_fmt".to_string(), "yuv420p".to_string()]);
    } else if cfg.video_codec == "hevc_nvenc" {
        args.extend(["-profile:v".to_string(), "main".to_string()]);
    } else if cfg.video_codec == "h264_nvenc" {
        args.extend(["-profile:v".to_string(), "high".to_string()]);
    }

    // Fast, high-quality NVENC preset (p4 instead of p5/p6/p7, no multipass for CQP)
    args.extend(["-preset".to_string(), "p4".to_string()]);

    match cfg.rate_control.as_str() {
        "cbr" => {
            let br = format!("{}M", cfg.target_bitrate_mbps.max(1));
            args.extend([
                "-rc".to_string(),
                "cbr".to_string(),
                "-b:v".to_string(),
                br.clone(),
                "-minrate".to_string(),
                br.clone(),
                "-maxrate".to_string(),
                br,
            ]);
        }
        "vbr" => {
            let br = format!("{}M", cfg.target_bitrate_mbps.max(1));
            let max_br = format!("{}M", cfg.max_bitrate_mbps.max(cfg.target_bitrate_mbps));
            args.extend([
                "-rc".to_string(),
                "vbr".to_string(),
                "-b:v".to_string(),
                br,
                "-maxrate".to_string(),
                max_br,
            ]);
        }
        _ => {
            // CQP default (23 for H.265 HEVC NVENC) — no multipass so NVENC runs at full speed
            let qp = cfg.cqp_value.clamp(14, 34).to_string();
            args.extend([
                "-rc".to_string(),
                "constqp".to_string(),
                "-qp".to_string(),
                qp,
            ]);
        }
    }

    args
}

fn non_duplicate_audio_indices(project: &ProjectState, export_config: &ExportConfig) -> Vec<u32> {
    if let Some(preferred_idx) = export_config.export_audio_track_index {
        if project.audio_tracks.iter().any(|t| t.index == preferred_idx) {
            return vec![preferred_idx];
        }
    }
    let mut indices: Vec<u32> = project
        .audio_tracks
        .iter()
        .filter(|t| !t.is_duplicate)
        .map(|t| t.index)
        .collect();
    if indices.is_empty() && !project.audio_tracks.is_empty() {
        indices.push(project.audio_tracks[0].index);
    }
    indices
}

#[tauri::command]
pub async fn estimate_export_size(
    project: ProjectState,
    export_config: ExportConfig,
    run_cqp_probe: bool,
) -> Result<SizeEstimateResult, String> {
    let episodes = plan_episodes(&project, &export_config);

    let video_kbps: u64;
    let mut method = "heuristic".to_string();
    let mut sample_details: Option<String> = None;

    if export_config.video_codec == "copy" {
        video_kbps = project.video_bitrate_kbps.max(2000);
        method = "exact_bitrate".to_string();
    } else if export_config.rate_control == "cbr" || export_config.rate_control == "vbr" {
        video_kbps = (export_config.target_bitrate_mbps as u64).max(1) * 1000;
        method = "exact_bitrate".to_string();
    } else if run_cqp_probe && Path::new(&project.source_video_path).exists() {
        let src = project.source_video_path.clone();
        let dur = project.duration_sec.max(10.0);
        let cfg_clone = export_config.clone();
        let cache = project_cache_dir(&project.id)?;

        let probed = tokio::task::spawn_blocking(move || -> Result<u64, String> {
            let mut total_bytes: u64 = 0;
            let mut valid_samples: u64 = 0;
            let mut last_err = String::new();
            for (idx, frac) in [0.20, 0.50, 0.80].iter().enumerate() {
                let ss = (dur * frac).max(0.0);
                let out_file = cache.join(format!("cqp_probe_{idx}.{}", cfg_clone.container));
                let mut cmd = crate::hidden_cmd("ffmpeg");
                cmd.args([
                    "-y",
                    "-ss",
                    &format!("{ss:.2}"),
                    "-t",
                    "2.0",
                    "-i",
                    &src,
                    "-an",
                ]);
                cmd.args(codec_args(&cfg_clone));
                cmd.arg(&out_file);

                match cmd.output() {
                    Ok(o) if o.status.success() => {
                        if let Ok(meta) = fs::metadata(&out_file) {
                            total_bytes += meta.len();
                            valid_samples += 1;
                        }
                    }
                    Ok(o) => {
                        last_err = String::from_utf8_lossy(&o.stderr).trim().to_string();
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
                let _ = fs::remove_file(&out_file);
            }
            if valid_samples > 0 {
                Ok(((total_bytes * 8) as f64 / (valid_samples as f64 * 2.0 * 1000.0)) as u64)
            } else {
                Err(format!("CQP-Stichprobe fehlgeschlagen: {last_err}"))
            }
        })
        .await
        .map_err(|e| e.to_string())??;

        video_kbps = probed.max(800);
        method = "cqp_probe_samples".to_string();
        sample_details = Some(format!(
            "3×2s FFmpeg-Stichproben gemessen: Ø {video_kbps} kbps Video ({}, CQP {})",
            export_config.video_codec, export_config.cqp_value
        ));
    } else {
        let base: f64 = match export_config.video_codec.as_str() {
            "hevc_nvenc" => 8600.0,
            "av1_nvenc" => 7400.0,
            _ => 13200.0,
        };
        let qp_delta = 23.0 - export_config.cqp_value as f64;
        video_kbps = (base * 1.13_f64.powf(qp_delta)).max(1200.0) as u64;
    }

    let track_count = non_duplicate_audio_indices(&project, &export_config).len().max(1) as u64;
    let audio_kbps: u64 = match export_config.audio_handling.as_str() {
        "keep_all" => track_count * 256,
        "separate_wavs" => 320 + track_count * 1536,
        _ => 320,
    };

    let total_kbps = video_kbps + audio_kbps;
    let mut ep_estimates = Vec::new();
    let mut total_bytes: u64 = 0;

    for ep in episodes {
        let bytes = ((ep.net_duration_sec * total_kbps as f64 * 1000.0) / 8.0) as u64;
        total_bytes += bytes;
        ep_estimates.push(EpisodeSizeEstimate {
            episode_index: ep.index,
            title: ep.title,
            filename: ep.filename,
            net_duration_sec: ep.net_duration_sec,
            estimated_bytes: bytes,
        });
    }

    Ok(SizeEstimateResult {
        method,
        estimated_video_kbps: video_kbps,
        estimated_audio_kbps: audio_kbps,
        episodes: ep_estimates,
        total_bytes,
        sample_details,
    })
}

#[tauri::command]
pub async fn start_export(
    app: AppHandle,
    state: State<'_, WorkerProcessState>,
    project: ProjectState,
    export_config: ExportConfig,
) -> Result<Vec<String>, String> {
    if project.source_video_path.trim().is_empty() || !Path::new(&project.source_video_path).exists()
    {
        let err = format!(
            "Original-Videodatei nicht gefunden: {}",
            project.source_video_path
        );
        let _ = app.emit(
            "export-progress",
            ExportProgressEvent {
                current_episode: 1,
                total_episodes: 1,
                episode_name: "Fehler".to_string(),
                percent: 0,
                speed: None,
                message: err.clone(),
                status: "error".to_string(),
                output_files: None,
            },
        );
        return Err(err);
    }

    EXPORT_CANCELLED.store(false, Ordering::SeqCst);

    let out_dir = PathBuf::from(&export_config.output_dir);
    fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Zielordner konnte nicht erstellt werden: {e}"))?;

    let episodes = plan_episodes(&project, &export_config);
    let has_selected_hl = project.highlights.iter().any(|h| h.selected);
    let want_hl_land = export_config.export_highlight_landscape && has_selected_hl;
    let want_hl_vert = export_config.export_highlight_vertical && has_selected_hl;
    let total_episodes =
        (episodes.len() + usize::from(want_hl_land) + usize::from(want_hl_vert)).max(1) as u32;
    let active_pid_arc = state.active_export_pid.clone();
    let app_for_err = app.clone();

    let result = tokio::task::spawn_blocking(move || -> Result<Vec<String>, String> {
        let _sleep_guard = crate::SleepInhibitor::acquire();
        let mut produced_files = Vec::new();
        let cache = project_cache_dir(&project.id)?;
        let audio_indices = non_duplicate_audio_indices(&project, &export_config);

        for ep in &episodes {
            if ep.keeps.is_empty() {
                continue;
            }
            let target_path = out_dir.join(&ep.filename);
            let _ = app.emit(
                "export-progress",
                ExportProgressEvent {
                    current_episode: ep.index,
                    total_episodes,
                    episode_name: ep.filename.clone(),
                    percent: (((ep.index - 1) as f64 / total_episodes as f64) * 100.0) as u32,
                    speed: None,
                    message: format!(
                        "Rendere Folge {}/{}: {} (Originalquelle)...",
                        ep.index, total_episodes, ep.filename
                    ),
                    status: "running".to_string(),
                    output_files: None,
                },
            );

            if export_config.video_codec == "copy" {
                let concat_list = cache.join(format!("concat_ep_{}.txt", ep.index));
                let mut seg_files = Vec::new();
                let mut list_content = String::new();

                for (s_idx, seg) in ep.keeps.iter().enumerate() {
                    let seg_path = cache.join(format!(
                        "seg_{}_{}.{}",
                        ep.index, s_idx, export_config.container
                    ));
                    let out = crate::hidden_cmd("ffmpeg")
                        .args([
                            "-y",
                            "-ss",
                            &format!("{:.3}", seg.start),
                            "-to",
                            &format!("{:.3}", seg.end),
                            "-i",
                            &project.source_video_path,
                            "-map",
                            "0",
                            "-c",
                            "copy",
                            "-avoid_negative_ts",
                            "make_zero",
                        ])
                        .arg(&seg_path)
                        .output()
                        .map_err(|e| format!("FFmpeg Stream-Copy Start fehlgeschlagen: {e}"))?;
                    if !out.status.success() {
                        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                        return Err(format!("FFmpeg Stream-Copy Segment-Fehler: {err}"));
                    }
                    let norm = seg_path.to_string_lossy().replace('\'', "\\'");
                    list_content.push_str(&format!("file '{norm}'\n"));
                    seg_files.push(seg_path);
                }

                fs::write(&concat_list, list_content).map_err(|e| e.to_string())?;
                let out = crate::hidden_cmd("ffmpeg")
                    .args(["-y", "-f", "concat", "-safe", "0", "-i"])
                    .arg(&concat_list)
                    .args(["-c", "copy"])
                    .arg(&target_path)
                    .output()
                    .map_err(|e| format!("FFmpeg Concat fehlgeschlagen: {e}"))?;

                for sf in seg_files {
                    let _ = fs::remove_file(sf);
                }
                let _ = fs::remove_file(concat_list);

                if !out.status.success() {
                    let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    return Err(format!("FFmpeg Stream-Copy Concat-Fehler: {err}"));
                }
            } else {
                // High-speed per-segment GPU fast-seek encoding + lossless concat demuxer:
                // 1. Each keep segment seeks directly via `-ss <start> -i <src> -t <dur>` so cut-out footage
                //    and earlier episodes are NEVER decoded.
                // 2. Video stays in GPU VRAM (`-hwaccel cuda -hwaccel_output_format cuda`) -> NVENC `-preset p4`
                //    with automatic fallback to `-hwaccel cuda` / CPU decode if an input stream isn't CUDA-decodable.
                // 3. Intermediate MKV segments use lossless PCM (`pcm_s16le`) so there is ZERO AAC priming drift
                //    across 100+ cuts; final concat mux does `-c:v copy` (instant) + single-pass AAC 320k.
                let concat_list = cache.join(format!("concat_gpu_ep_{}.txt", ep.index));
                let mut seg_files: Vec<PathBuf> = Vec::new();
                let mut list_content = String::new();
                let mut done_dur = 0.0_f64;
                // Decode mode: 2 = CUDA zero-copy, 1 = CUDA decode -> CPU yuv420p -> NVENC, 0 = CPU decode -> NVENC
                let mut decode_mode: u8 = if is_nvenc_codec(&export_config.video_codec) { 2 } else { 0 };
                let seg_total = ep.keeps.len();

                let cleanup_segs = |files: &[PathBuf], list: &Path| {
                    for sf in files {
                        let _ = fs::remove_file(sf);
                    }
                    let _ = fs::remove_file(list);
                };

                for (s_idx, seg) in ep.keeps.iter().enumerate() {
                    if EXPORT_CANCELLED.load(Ordering::SeqCst) {
                        cleanup_segs(&seg_files, &concat_list);
                        return Err("Export vom Nutzer abgebrochen.".to_string());
                    }

                    let seg_dur = (seg.end - seg.start).max(0.05);
                    let seg_path = cache.join(format!("gpuseg_{}_{}.mkv", ep.index, s_idx));

                    let mut seg_ok = false;
                    let mut last_tail = String::new();

                    loop {
                        let mut cmd = crate::hidden_cmd("ffmpeg");
                        cmd.arg("-y");
                        if decode_mode == 2 {
                            cmd.args(["-hwaccel", "cuda", "-hwaccel_output_format", "cuda"]);
                        } else if decode_mode == 1 {
                            cmd.args(["-hwaccel", "cuda"]);
                        }
                        cmd.args([
                            "-ss",
                            &format!("{:.3}", seg.start),
                            "-i",
                            &project.source_video_path,
                            "-t",
                            &format!("{:.3}", seg_dur),
                            "-fflags",
                            "+genpts",
                            "-avoid_negative_ts",
                            "make_zero",
                        ]);

                        // Micro 15 ms fade-in / fade-out per segment removes cut clicks/pops at zero cost
                        let fade_filter = if seg_dur >= 0.08 {
                            let fd = 0.015_f64.min(seg_dur * 0.25);
                            let out_st = (seg_dur - fd).max(0.0);
                            Some(format!(
                                "afade=t=in:st=0:d={fd:.4},afade=t=out:st={out_st:.4}:d={fd:.4}"
                            ))
                        } else {
                            None
                        };

                        if !audio_indices.is_empty()
                            && export_config.audio_handling != "keep_all"
                            && audio_indices.len() > 1
                        {
                            // Audio-only amix filter (video never leaves GPU!)
                            let mix_in: String = audio_indices
                                .iter()
                                .map(|a_idx| format!("[0:a:{a_idx}]"))
                                .collect();
                            let fade_suffix = fade_filter
                                .as_deref()
                                .map(|f| format!(",{f}"))
                                .unwrap_or_default();
                            let af = format!(
                                "{mix_in}amix=inputs={}:duration=longest:normalize=0{fade_suffix}[outa_mix]",
                                audio_indices.len()
                            );
                            cmd.args(["-filter_complex", &af, "-map", "0:v:0", "-map", "[outa_mix]"]);
                        } else {
                            cmd.args(["-map", "0:v:0"]);
                            if !audio_indices.is_empty() {
                                if export_config.audio_handling == "keep_all" {
                                    for a_idx in &audio_indices {
                                        cmd.args(["-map", &format!("0:a:{a_idx}")]);
                                    }
                                } else {
                                    cmd.args(["-map", &format!("0:a:{}", audio_indices[0])]);
                                }
                                if let Some(ref ff) = fade_filter {
                                    cmd.args(["-af", ff]);
                                }
                            }
                        }

                        cmd.args(codec_args_for_segment(&export_config, decode_mode == 2));

                        if !audio_indices.is_empty() {
                            // Lossless PCM in intermediate MKV -> sample-accurate concat with 0 ms A/V drift
                            cmd.args(["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2"]);
                        } else {
                            cmd.arg("-an");
                        }

                        cmd.args(["-progress", "pipe:1", "-nostats"]);
                        cmd.arg(&seg_path);

                        let mut child = cmd
                            .stdout(Stdio::piped())
                            .stderr(Stdio::piped())
                            .spawn()
                            .map_err(|e| format!("FFmpeg Export-Start fehlgeschlagen: {e}"))?;

                        {
                            let mut guard = active_pid_arc.lock().unwrap();
                            *guard = Some(child.id());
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

                        if let Some(stdout) = child.stdout.take() {
                            let reader = BufReader::new(stdout);
                            let mut speed = None;
                            for line in reader.lines().map_while(Result::ok) {
                                if let Some(val) = line.strip_prefix("speed=") {
                                    speed = Some(val.trim().to_string());
                                } else if let Some(us_str) = line.strip_prefix("out_time_us=") {
                                    if let Ok(us) = us_str.trim().parse::<f64>() {
                                        let cur_sec = (us / 1_000_000.0).clamp(0.0, seg_dur);
                                        // Reserve 95% for segment GPU encoding, 5% for final concat mux
                                        let ep_pct = (((done_dur + cur_sec)
                                            / ep.net_duration_sec.max(1.0))
                                            .clamp(0.0, 1.0))
                                            * 0.95;
                                        let total_pct = (((ep.index - 1) as f64 + ep_pct)
                                            / total_episodes as f64
                                            * 100.0)
                                            .min(99.0) as u32;
                                        let _ = app.emit(
                                            "export-progress",
                                            ExportProgressEvent {
                                                current_episode: ep.index,
                                                total_episodes,
                                                episode_name: ep.filename.clone(),
                                                percent: total_pct,
                                                speed: speed.clone(),
                                                message: format!(
                                                    "Folge {}/{}: {} · Clip {}/{} ({:.0}%)",
                                                    ep.index,
                                                    total_episodes,
                                                    ep.filename,
                                                    s_idx + 1,
                                                    seg_total,
                                                    ep_pct * 100.0
                                                ),
                                                status: "running".to_string(),
                                                output_files: None,
                                            },
                                        );
                                    }
                                }
                            }
                        }

                        let status = child.wait().map_err(|e| e.to_string())?;
                        {
                            let mut guard = active_pid_arc.lock().unwrap();
                            *guard = None;
                        }
                        let stderr_text =
                            stderr_handle.and_then(|h| h.join().ok()).unwrap_or_default();

                        if EXPORT_CANCELLED.load(Ordering::SeqCst) {
                            let _ = fs::remove_file(&seg_path);
                            cleanup_segs(&seg_files, &concat_list);
                            return Err("Export vom Nutzer abgebrochen.".to_string());
                        }

                        if status.success() {
                            seg_ok = true;
                            break;
                        }

                        last_tail = stderr_text
                            .lines()
                            .rev()
                            .take(6)
                            .collect::<Vec<_>>()
                            .into_iter()
                            .rev()
                            .collect::<Vec<_>>()
                            .join(" | ");

                        // Fallback from CUDA zero-copy -> CUDA decode -> CPU decode if input stream is incompatible
                        if decode_mode > 0 {
                            decode_mode -= 1;
                            let _ = fs::remove_file(&seg_path);
                            continue;
                        }
                        break;
                    }

                    if !seg_ok {
                        let _ = fs::remove_file(&seg_path);
                        cleanup_segs(&seg_files, &concat_list);
                        return Err(format!(
                            "FFmpeg Export für {} (Clip {}/{}) fehlgeschlagen: {}",
                            ep.filename,
                            s_idx + 1,
                            seg_total,
                            last_tail
                        ));
                    }

                    done_dur += seg_dur;
                    let norm = seg_path
                        .to_string_lossy()
                        .replace('\\', "/")
                        .replace('\'', "'\\''");
                    list_content.push_str(&format!("file '{norm}'\n"));
                    seg_files.push(seg_path);
                }

                // Final fast concat mux: `-c:v copy` (instant) + single-pass AAC 320k
                let _ = app.emit(
                    "export-progress",
                    ExportProgressEvent {
                        current_episode: ep.index,
                        total_episodes,
                        episode_name: ep.filename.clone(),
                        percent: ((((ep.index - 1) as f64 + 0.96) / total_episodes as f64)
                            * 100.0)
                            .min(99.0) as u32,
                        speed: None,
                        message: format!(
                            "Folge {}/{}: {} wird zusammengefügt...",
                            ep.index, total_episodes, ep.filename
                        ),
                        status: "running".to_string(),
                        output_files: None,
                    },
                );

                fs::write(&concat_list, &list_content).map_err(|e| e.to_string())?;
                let mut mux_cmd = crate::hidden_cmd("ffmpeg");
                mux_cmd
                    .args(["-y", "-f", "concat", "-safe", "0", "-i"])
                    .arg(&concat_list)
                    .args(["-map", "0", "-c:v", "copy"]);

                if export_config.video_codec == "hevc_nvenc"
                    && (export_config.container == "mp4" || export_config.container == "mov")
                {
                    mux_cmd.args(["-tag:v", "hvc1"]);
                }
                if !audio_indices.is_empty() {
                    mux_cmd.args(["-c:a", "aac", "-b:a", "320k"]);
                }
                if export_config.container == "mp4" || export_config.container == "mov" {
                    mux_cmd.args(["-movflags", "+faststart"]);
                }
                mux_cmd.arg(&target_path);

                let mux_out = mux_cmd
                    .output()
                    .map_err(|e| format!("FFmpeg Concat-Mux fehlgeschlagen: {e}"))?;
                cleanup_segs(&seg_files, &concat_list);

                if !mux_out.status.success() {
                    let err_text = String::from_utf8_lossy(&mux_out.stderr);
                    let tail: String = err_text
                        .lines()
                        .rev()
                        .take(6)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect::<Vec<_>>()
                        .join(" | ");
                    return Err(format!(
                        "FFmpeg Zusammenfügen für {} fehlgeschlagen: {}",
                        ep.filename, tail
                    ));
                }
            }

            // Optional separate synchronized WAVs per non-duplicate audio track (CapCut Desktop mode)
            if export_config.audio_handling == "separate_wavs" && !audio_indices.is_empty() {
                let stem = target_path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| format!("Folge_{}", ep.index));
                for &a_idx in &audio_indices {
                    let wav_path = out_dir.join(format!("{stem}_Spur_{}.wav", a_idx + 1));
                    let wav_list = cache.join(format!("wav_concat_{}_{}.txt", ep.index, a_idx));
                    let mut wav_segs: Vec<PathBuf> = Vec::new();
                    let mut wav_list_content = String::new();
                    for (i, seg) in ep.keeps.iter().enumerate() {
                        let seg_dur = (seg.end - seg.start).max(0.05);
                        let wseg = cache.join(format!("wseg_{}_{}_{}.wav", ep.index, a_idx, i));
                        let mut wcmd = crate::hidden_cmd("ffmpeg");
                        wcmd.args([
                            "-y",
                            "-ss",
                            &format!("{:.3}", seg.start),
                            "-i",
                            &project.source_video_path,
                            "-t",
                            &format!("{:.3}", seg_dur),
                            "-vn",
                            "-map",
                            &format!("0:a:{a_idx}"),
                        ]);
                        if seg_dur >= 0.08 {
                            let fd = 0.015_f64.min(seg_dur * 0.25);
                            let out_st = (seg_dur - fd).max(0.0);
                            wcmd.args([
                                "-af",
                                &format!(
                                    "afade=t=in:st=0:d={fd:.4},afade=t=out:st={out_st:.4}:d={fd:.4}"
                                ),
                            ]);
                        }
                        let ok = wcmd
                            .args(["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2"])
                            .arg(&wseg)
                            .output()
                            .map(|o| o.status.success())
                            .unwrap_or(false);
                        if ok {
                            let norm = wseg
                                .to_string_lossy()
                                .replace('\\', "/")
                                .replace('\'', "'\\''");
                            wav_list_content.push_str(&format!("file '{norm}'\n"));
                            wav_segs.push(wseg);
                        }
                    }
                    if !wav_segs.is_empty() {
                        let _ = fs::write(&wav_list, &wav_list_content);
                        let _ = crate::hidden_cmd("ffmpeg")
                            .args(["-y", "-f", "concat", "-safe", "0", "-i"])
                            .arg(&wav_list)
                            .args(["-c", "copy"])
                            .arg(&wav_path)
                            .output();
                    }
                    for sf in wav_segs {
                        let _ = fs::remove_file(sf);
                    }
                    let _ = fs::remove_file(&wav_list);
                    if wav_path.exists() {
                        produced_files.push(wav_path.to_string_lossy().to_string());
                    }
                }
            }

            produced_files.push(target_path.to_string_lossy().to_string());
        }

        // Optional Highlight Video exports (16:9 landscape & 9:16 vertical)
        let mut next_job_idx = episodes.len() as u32;
        if want_hl_land || want_hl_vert {
            let safe_proj = sanitize_name(&project.name);
            let ext = export_config.container.trim().to_lowercase();
            let mut sel_clips: Vec<HighlightClip> = project
                .highlights
                .iter()
                .filter(|h| h.selected && h.end > h.start + 0.5)
                .cloned()
                .collect();
            sel_clips.sort_by(|a, b| a.start.total_cmp(&b.start));

            if want_hl_land {
                next_job_idx += 1;
                let fname = format!("{safe_proj}_Highlights_16x9.{ext}");
                let target = out_dir.join(&fname);
                let _ = app.emit(
                    "export-progress",
                    ExportProgressEvent {
                        current_episode: next_job_idx,
                        total_episodes,
                        episode_name: fname.clone(),
                        percent: (((next_job_idx - 1) as f64 / total_episodes as f64) * 100.0) as u32,
                        speed: None,
                        message: format!("Rendere Highlight-Video Querformat (16:9): {fname}..."),
                        status: "running".to_string(),
                        output_files: None,
                    },
                );
                render_highlight_video(
                    &project,
                    &sel_clips,
                    &project.highlight_config,
                    "landscape",
                    &target,
                    &cache,
                    false,
                    Some(&export_config),
                    Some(&active_pid_arc),
                    None,
                )?;
                produced_files.push(target.to_string_lossy().to_string());
            }

            if want_hl_vert {
                next_job_idx += 1;
                let fname = format!("{safe_proj}_Highlights_9x16.{ext}");
                let target = out_dir.join(&fname);
                let _ = app.emit(
                    "export-progress",
                    ExportProgressEvent {
                        current_episode: next_job_idx,
                        total_episodes,
                        episode_name: fname.clone(),
                        percent: (((next_job_idx - 1) as f64 / total_episodes as f64) * 100.0) as u32,
                        speed: None,
                        message: format!("Rendere Highlight-Video Hochformat (9:16): {fname}..."),
                        status: "running".to_string(),
                        output_files: None,
                    },
                );
                render_highlight_video(
                    &project,
                    &sel_clips,
                    &project.highlight_config,
                    "vertical",
                    &target,
                    &cache,
                    false,
                    Some(&export_config),
                    Some(&active_pid_arc),
                    None,
                )?;
                produced_files.push(target.to_string_lossy().to_string());
            }
        }

        if export_config.also_export_fcpxml {
            if let Ok(p) = write_nle_file(&project, &out_dir, "fcpxml") {
                produced_files.push(p);
            }
        }
        if export_config.also_export_edl {
            if let Ok(p) = write_nle_file(&project, &out_dir, "edl") {
                produced_files.push(p);
            }
        }

        let _ = app.emit(
            "export-progress",
            ExportProgressEvent {
                current_episode: total_episodes,
                total_episodes,
                episode_name: "Abgeschlossen".to_string(),
                percent: 100,
                speed: None,
                message: format!(
                    "Export erfolgreich abgeschlossen: {} Datei(en) gespeichert.",
                    produced_files.len()
                ),
                status: "completed".to_string(),
                output_files: Some(produced_files.clone()),
            },
        );

        Ok(produced_files)
    })
    .await
    .map_err(|e| format!("Interner Export-Fehler: {e}"))?;

    if let Err(ref err_msg) = result {
        let _ = app_for_err.emit(
            "export-progress",
            ExportProgressEvent {
                current_episode: 1,
                total_episodes,
                episode_name: "Fehler".to_string(),
                percent: 0,
                speed: None,
                message: err_msg.clone(),
                status: "error".to_string(),
                output_files: None,
            },
        );
    }

    result
}

#[tauri::command]
pub fn cancel_export(state: State<'_, WorkerProcessState>) -> Result<(), String> {
    EXPORT_CANCELLED.store(true, Ordering::SeqCst);
    let mut guard = state.active_export_pid.lock().unwrap();
    if let Some(pid) = guard.take() {
        kill_process_tree(pid);
    }
    Ok(())
}

fn write_nle_file(project: &ProjectState, out_dir: &Path, format: &str) -> Result<String, String> {
    fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    let keeps = compute_keep_intervals(
        project.duration_sec,
        &project.cuts,
        &project.red_zones,
        0.0,
        project.duration_sec,
    );
    let safe_name = sanitize_name(&project.name);
    let fps = project.fps.round().max(1.0) as u64;

    if format == "edl" {
        let path = out_dir.join(format!("{safe_name}_Vorschnitt.edl"));
        let mut lines = vec![
            format!("TITLE: {}", project.name.to_uppercase()),
            "FCM: NON-DROP FRAME".to_string(),
            String::new(),
        ];
        let fmt_tc = |sec: f64| {
            let total = sec.max(0.0).floor() as u64;
            let h = total / 3600;
            let m = (total % 3600) / 60;
            let s = total % 60;
            let f = ((sec - total as f64) * fps as f64).floor().max(0.0) as u64 % fps;
            format!("{h:02}:{m:02}:{s:02}:{f:02}")
        };
        let mut rec_cursor = 0.0;
        for (i, k) in keeps.iter().enumerate() {
            let dur = k.end - k.start;
            lines.push(format!(
                "{:03}  AX       AA/V  C        {} {} {} {}",
                i + 1,
                fmt_tc(k.start),
                fmt_tc(k.end),
                fmt_tc(rec_cursor),
                fmt_tc(rec_cursor + dur)
            ));
            lines.push(format!("* FROM CLIP NAME: {}", project.name));
            rec_cursor += dur;
        }
        fs::write(&path, lines.join("\n") + "\n").map_err(|e| e.to_string())?;
        return Ok(path.to_string_lossy().to_string());
    }

    let path = out_dir.join(format!("{safe_name}_Vorschnitt.fcpxml"));
    let total_src_frames = (project.duration_sec * fps as f64).round().max(1.0) as u64;
    let mut total_net_frames = 0_u64;
    let mut clips = String::new();
    for (i, k) in keeps.iter().enumerate() {
        let start_f = (k.start * fps as f64).round() as u64;
        let dur_f = ((k.end - k.start) * fps as f64).round().max(1.0) as u64;
        clips.push_str(&format!(
            "            <asset-clip ref=\"r2\" offset=\"{total_net_frames}/{fps}s\" name=\"{safe_name}_Part_{}\" start=\"{start_f}/{fps}s\" duration=\"{dur_f}/{fps}s\" format=\"r1\" tcFormat=\"NDF\"/>\n",
            i + 1
        ));
        total_net_frames += dur_f;
    }

    let src_url = format!(
        "file:///{}",
        project.source_video_path.replace('\\', "/").trim_start_matches('/')
    );
    let xml = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<!DOCTYPE fcpxml>\n<fcpxml version=\"1.10\">\n  <resources>\n    <format id=\"r1\" name=\"FFVideoFormat{}p{fps}\" frameDuration=\"1/{fps}s\" width=\"{}\" height=\"{}\"/>\n    <asset id=\"r2\" name=\"{safe_name}\" start=\"0/{fps}s\" duration=\"{total_src_frames}/{fps}s\" hasVideo=\"1\" hasAudio=\"1\" format=\"r1\">\n      <media-rep kind=\"original-media\" src=\"{src_url}\"/>\n    </asset>\n  </resources>\n  <library>\n    <event name=\"{safe_name}\">\n      <project name=\"{safe_name}_Vorschnitt\">\n        <sequence format=\"r1\" duration=\"{total_net_frames}/{fps}s\" tcStart=\"0/{fps}s\" tcFormat=\"NDF\">\n          <spine>\n{clips}          </spine>\n        </sequence>\n      </project>\n    </event>\n  </library>\n</fcpxml>\n",
        project.height, project.width, project.height
    );
    fs::write(&path, xml).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn export_nle_project(
    project: ProjectState,
    output_dir: String,
    format: String,
) -> Result<String, String> {
    write_nle_file(&project, Path::new(&output_dir), &format)
}

fn escape_ffmpeg_filter_path(path: &Path) -> String {
    path.to_string_lossy()
        .replace('\\', "/")
        .replace(':', "\\:")
        .replace('\'', "\\'")
}

fn resolve_windows_bold_font() -> Option<PathBuf> {
    let candidates = [
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\arialbd.ttf",
        r"C:\Windows\Fonts\calibrib.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\arial.ttf",
    ];
    for c in candidates {
        let p = PathBuf::from(c);
        if p.exists() {
            return Some(p);
        }
    }
    None
}

fn probe_audio_stream_count(video_path: &str) -> Option<u32> {
    let out = crate::hidden_cmd("ffprobe")
        .args([
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index",
            "-of",
            "csv=p=0",
            video_path,
        ])
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let count = String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count();
    Some(count as u32)
}

#[allow(clippy::too_many_arguments)]
fn render_highlight_video(
    project: &ProjectState,
    clips: &[HighlightClip],
    hl_cfg: &HighlightConfig,
    format: &str,
    target_path: &Path,
    cache_dir: &Path,
    is_preview: bool,
    export_cfg_opt: Option<&ExportConfig>,
    active_pid_arc: Option<&std::sync::Arc<std::sync::Mutex<Option<u32>>>>,
    app_opt: Option<&AppHandle>,
) -> Result<(), String> {
    if clips.is_empty() {
        return Err("Keine Highlight-Clips ausgewählt.".to_string());
    }

    // Use 720p proxy for fast preview when available; always use original source for final export
    let (input_video, using_proxy) = if is_preview {
        if let Some(proxy) = project
            .proxy_video_path
            .as_deref()
            .filter(|p| !p.trim().is_empty() && Path::new(p).exists())
        {
            (proxy, true)
        } else {
            (project.source_video_path.as_str(), false)
        }
    } else {
        (project.source_video_path.as_str(), false)
    };

    if input_video.trim().is_empty() || !Path::new(input_video).exists() {
        return Err(format!("Quellvideo nicht gefunden: {input_video}"));
    }

    let is_vertical = format.eq_ignore_ascii_case("vertical");
    let fps = if is_preview {
        30
    } else {
        project.fps.round().clamp(24.0, 60.0) as u32
    };
    let (base_w, base_h) = if is_preview {
        (1280_u32, 720_u32)
    } else {
        (1920_u32, 1080_u32)
    };
    let (vert_w, vert_h) = if is_preview {
        (720_u32, 1280_u32)
    } else {
        (1080_u32, 1920_u32)
    };

    // Probe actual audio stream count of `input_video` so we NEVER reference `:a:1+` on a 1-track
    // 720p proxy (or a mismatched source file), which would fail FFmpeg filtergraph binding.
    let actual_audio_count = probe_audio_stream_count(input_video);

    let mut audio_indices: Vec<u32> = if using_proxy {
        // The 720p proxy always contains at most 1 mixed stereo audio stream (`0:a:0`)
        if actual_audio_count.unwrap_or(1) > 0 {
            vec![0]
        } else {
            Vec::new()
        }
    } else {
        match export_cfg_opt {
            Some(ec) => non_duplicate_audio_indices(project, ec),
            None => {
                // If OBS recorded a dedicated mix-sum track (Game + all Mics), use that single
                // track instead of double-mixing the sum track together with its sub-tracks.
                if let Some(mix_track) = project
                    .audio_tracks
                    .iter()
                    .find(|t| !t.is_duplicate && t.is_mix_sum)
                {
                    vec![mix_track.index]
                } else {
                    let mut idx: Vec<u32> = project
                        .audio_tracks
                        .iter()
                        .filter(|t| !t.is_duplicate)
                        .map(|t| t.index)
                        .collect();
                    if idx.is_empty() && !project.audio_tracks.is_empty() {
                        idx.push(project.audio_tracks[0].index);
                    }
                    idx
                }
            }
        }
    };

    if let Some(max_streams) = actual_audio_count {
        audio_indices.retain(|&idx| idx < max_streams);
        if audio_indices.is_empty() && max_streams > 0 {
            audio_indices.push(0);
        }
    }

    let n = clips.len();
    let clip_durs: Vec<f64> = clips
        .iter()
        .map(|c| (c.end - c.start).max(0.5))
        .collect();
    let min_dur = clip_durs.iter().copied().fold(f64::INFINITY, f64::min);
    let use_xfade = hl_cfg.smooth_transitions && n >= 2;
    let xf = if use_xfade {
        (min_dur * 0.25).clamp(0.08, 0.25)
    } else {
        0.0
    };

    let mut filter = String::new();
    for (i, clip) in clips.iter().enumerate() {
        let dur = clip_durs[i];
        // Each clip i is passed as its own fast-seek input (`-ss start -t dur -i input_video`),
        // so FFmpeg NEVER decodes the full 4h source video — only the ~60s of highlights!
        let mut vchain = format!(
            "[{i}:v:0]setpts=PTS-STARTPTS,fps={fps},scale={base_w}:{base_h}:force_original_aspect_ratio=decrease,pad={base_w}:{base_h}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,format=yuv420p,settb=AVTB"
        );

        // Optional subtle shake on loud peaks (4% overscan -> zero black borders)
        if hl_cfg.shake_on_peaks && (clip.peak_db.unwrap_or(-30.0) >= -18.0 || clip.score >= 78.0) {
            let mut ov_w = ((base_w as f64) * 1.04).round() as u32;
            let mut ov_h = ((base_h as f64) * 1.04).round() as u32;
            if ov_w % 2 != 0 {
                ov_w += 1;
            }
            if ov_h % 2 != 0 {
                ov_h += 1;
            }
            let pad_x = (ov_w - base_w) / 2;
            let pad_y = (ov_h - base_h) / 2;
            let amp = (pad_x.min(pad_y) as i32 - 3).max(2);
            let lo = (dur * 0.20).max(0.0);
            let hi = (dur * 0.78).min(dur);
            vchain.push_str(&format!(
                ",scale={ov_w}:{ov_h}:flags=bilinear,crop={base_w}:{base_h}:x='{pad_x}+if(between(t,{lo:.2},{hi:.2}),round({amp}*sin(t*36)),0)':y='{pad_y}+if(between(t,{lo:.2},{hi:.2}),round({amp}*cos(t*42)),0)'"
            ));
        }
        vchain.push_str(&format!("[hv{i}];\n"));
        filter.push_str(&vchain);

        if !audio_indices.is_empty() {
            if audio_indices.len() == 1 {
                let a_idx = audio_indices[0];
                filter.push_str(&format!(
                    "[{i}:a:{a_idx}]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[ha{i}];\n"
                ));
            } else {
                let mut mix_labels = String::new();
                for (t_pos, a_idx) in audio_indices.iter().enumerate() {
                    filter.push_str(&format!(
                        "[{i}:a:{a_idx}]asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[ha{i}_{t_pos}];\n"
                    ));
                    mix_labels.push_str(&format!("[ha{i}_{t_pos}]"));
                }
                filter.push_str(&format!(
                    "{mix_labels}amix=inputs={}:duration=longest:normalize=0,alimiter=limit=0.95[ha{i}];\n",
                    audio_indices.len()
                ));
            }
        }
    }

    // Join clips (xfade/acrossfade or clean concat)
    let mut joined_v = "hv0".to_string();
    let mut joined_a = "ha0".to_string();
    let mut total_dur = clip_durs[0];

    if n >= 2 {
        if use_xfade {
            let mut running = clip_durs[0];
            for i in 1..n {
                let offset = (running - xf).max(0.0);
                let out_v = format!("hxv{i}");
                filter.push_str(&format!(
                    "[{joined_v}][hv{i}]xfade=transition=fade:duration={xf:.3}:offset={offset:.3}[{out_v}];\n"
                ));
                joined_v = out_v;
                if !audio_indices.is_empty() {
                    let out_a = format!("hxa{i}");
                    filter.push_str(&format!(
                        "[{joined_a}][ha{i}]acrossfade=d={xf:.3}:c1=tri:c2=tri[{out_a}];\n"
                    ));
                    joined_a = out_a;
                }
                running = offset + clip_durs[i];
            }
            total_dur = running;
        } else {
            let mut cv = String::new();
            for i in 0..n {
                cv.push_str(&format!("[hv{i}]"));
            }
            filter.push_str(&format!("{cv}concat=n={n}:v=1:a=0[hvc];\n"));
            joined_v = "hvc".to_string();

            if !audio_indices.is_empty() {
                let mut ca = String::new();
                for i in 0..n {
                    ca.push_str(&format!("[ha{i}]"));
                }
                filter.push_str(&format!("{ca}concat=n={n}:v=0:a=1[hac];\n"));
                joined_a = "hac".to_string();
            }
            total_dur = clip_durs.iter().sum();
        }
    }

    // Gentle intro/outro fade when smooth transitions are active
    if hl_cfg.smooth_transitions && total_dur > 1.2 {
        let f_out_start = (total_dur - 0.25).max(0.3);
        filter.push_str(&format!(
            "[{joined_v}]fade=t=in:st=0:d=0.18,fade=t=out:st={f_out_start:.3}:d=0.25[hvfaded];\n"
        ));
        joined_v = "hvfaded".to_string();
        if !audio_indices.is_empty() {
            filter.push_str(&format!(
                "[{joined_a}]afade=t=in:st=0:d=0.15,afade=t=out:st={f_out_start:.3}:d=0.25[hafaded];\n"
            ));
            joined_a = "hafaded".to_string();
        }
    }

    // Vertical 9:16 layout: blurred full-height background + uncropped centered original + 2-line drawtext
    let final_v_label = if is_vertical {
        let blur_sigma = if is_preview { 22 } else { 32 };
        filter.push_str(&format!("[{joined_v}]split=2[vbg_in][vfg_in];\n"));
        filter.push_str(&format!(
            "[vbg_in]scale={vert_w}:{vert_h}:force_original_aspect_ratio=increase,crop={vert_w}:{vert_h},gblur=sigma={blur_sigma}:steps=3,eq=brightness=-0.08:saturation=0.9[vbg];\n"
        ));
        filter.push_str(&format!(
            "[vfg_in]scale={vert_w}:-2:flags=lanczos[vfg];\n"
        ));
        filter.push_str("[vbg][vfg]overlay=(W-w)/2:(H-h)/2[vcomp];\n");

        let mut curr = "vcomp".to_string();
        let line1 = hl_cfg.vertical_text_line1.trim();
        let line2 = hl_cfg.vertical_text_line2.trim();
        let font_opt = resolve_windows_bold_font();
        let font_arg = font_opt
            .as_ref()
            .map(|p| format!(":fontfile='{}'", escape_ffmpeg_filter_path(p)))
            .unwrap_or_default();
        let scale_f = vert_h as f64 / 1920.0;

        if !line1.is_empty() {
            let f1 = cache_dir.join("hl_text_line1.txt");
            fs::write(&f1, line1).map_err(|e| format!("Textdatei 1 fehlgeschlagen: {e}"))?;
            let fs1 = (50.0 * scale_f).round().max(22.0) as u32;
            let y1 = (250.0 * scale_f).round() as u32;
            let bw = if is_preview { 2 } else { 3 };
            filter.push_str(&format!(
                "[{curr}]drawtext=textfile='{}':reload=0{font_arg}:fontsize={fs1}:fontcolor=white:borderw={bw}:bordercolor=black@0.85:shadowx=2:shadowy=2:shadowcolor=black@0.75:x=(w-text_w)/2:y={y1}[vtxt1];\n",
                escape_ffmpeg_filter_path(&f1)
            ));
            curr = "vtxt1".to_string();
        }
        if !line2.is_empty() {
            let f2 = cache_dir.join("hl_text_line2.txt");
            fs::write(&f2, line2).map_err(|e| format!("Textdatei 2 fehlgeschlagen: {e}"))?;
            let fs2 = (58.0 * scale_f).round().max(26.0) as u32;
            let y2 = (330.0 * scale_f).round() as u32;
            let bw = if is_preview { 2 } else { 3 };
            filter.push_str(&format!(
                "[{curr}]drawtext=textfile='{}':reload=0{font_arg}:fontsize={fs2}:fontcolor=#38bdf8:borderw={bw}:bordercolor=black@0.85:shadowx=2:shadowy=2:shadowcolor=black@0.75:x=(w-text_w)/2:y={y2}[vtxt2];\n",
                escape_ffmpeg_filter_path(&f2)
            ));
            curr = "vtxt2".to_string();
        }
        curr
    } else {
        joined_v
    };

    let filter_clean = filter.trim_end().trim_end_matches(';').to_string();
    let script_path = cache_dir.join(format!(
        "hl_filter_{}_{}.txt",
        if is_preview { "prev" } else { "exp" },
        if is_vertical { "9x16" } else { "16x9" }
    ));
    fs::write(&script_path, &filter_clean).map_err(|e| e.to_string())?;

    let enc_args: Vec<String> = if is_preview {
        vec![
            "-c:v".to_string(),
            "h264_nvenc".to_string(),
            "-preset".to_string(),
            "p1".to_string(),
            "-rc".to_string(),
            "constqp".to_string(),
            "-qp".to_string(),
            "26".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-movflags".to_string(),
            "+faststart".to_string(),
        ]
    } else if let Some(ec) = export_cfg_opt {
        if ec.video_codec == "copy" {
            // Stream-copy cannot apply filters/concat/overlay -> use efficient NVENC HEVC 8-bit
            vec![
                "-c:v".to_string(),
                "hevc_nvenc".to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-tag:v".to_string(),
                "hvc1".to_string(),
                "-preset".to_string(),
                "p5".to_string(),
                "-rc".to_string(),
                "constqp".to_string(),
                "-qp".to_string(),
                "23".to_string(),
                "-movflags".to_string(),
                "+faststart".to_string(),
            ]
        } else {
            codec_args(ec)
        }
    } else {
        vec![
            "-c:v".to_string(),
            "h264_nvenc".to_string(),
            "-pix_fmt".to_string(),
            "yuv420p".to_string(),
            "-preset".to_string(),
            "p5".to_string(),
            "-rc".to_string(),
            "constqp".to_string(),
            "-qp".to_string(),
            "22".to_string(),
            "-movflags".to_string(),
            "+faststart".to_string(),
        ]
    };

    let run_ffmpeg_hl = |v_args: &[String], use_cuda_decode: bool, label: &str| -> Result<(), String> {
        if is_preview && HIGHLIGHT_CANCELLED.load(Ordering::SeqCst) {
            return Err("Highlight-Vorschau vom Nutzer abgebrochen.".to_string());
        }

        let mut cmd = crate::hidden_cmd("ffmpeg");
        cmd.args(["-y", "-v", "error"]);
        for (i, clip) in clips.iter().enumerate() {
            if use_cuda_decode {
                cmd.args(["-hwaccel", "cuda"]);
            }
            cmd.args([
                "-ss",
                &format!("{:.3}", clip.start),
                "-t",
                &format!("{:.3}", clip_durs[i]),
                "-i",
                input_video,
            ]);
        }
        cmd.arg(filter_complex_file_flag())
            .arg(&script_path)
            .args(["-map", &format!("[{final_v_label}]")]);
        if !audio_indices.is_empty() {
            cmd.args(["-map", &format!("[{joined_a}]"), "-c:a", "aac", "-b:a", "192k"]);
        }
        cmd.args(v_args);
        cmd.args(["-progress", "pipe:1", "-nostats"]);
        cmd.arg(target_path);

        if let Some(app) = app_opt {
            let _ = app.emit(
                "highlight-preview-progress",
                serde_json::json!({
                    "percent": 2,
                    "speed": null,
                    "etaSec": null,
                    "message": format!("Rendere {} Highlight-Clips ({label})…", clips.len()),
                    "status": "running",
                }),
            );
        }

        let mut child = cmd
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("FFmpeg Highlight-Start fehlgeschlagen: {e}"))?;

        if let Some(pid_arc) = active_pid_arc {
            let mut g = pid_arc.lock().unwrap();
            *g = Some(child.id());
        }

        let stderr_out = child.stderr.take().map(|s| {
            std::thread::spawn(move || {
                let mut buf = String::new();
                for line in BufReader::new(s).lines().map_while(Result::ok) {
                    buf.push_str(&line);
                    buf.push('\n');
                }
                buf
            })
        });

        if let Some(stdout) = child.stdout.take() {
            let reader = BufReader::new(stdout);
            let mut speed_str: Option<String> = None;
            let t0 = std::time::Instant::now();
            for line in reader.lines().map_while(Result::ok) {
                if let Some(val) = line.strip_prefix("speed=") {
                    speed_str = Some(val.trim().to_string());
                } else if let Some(us_str) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = us_str.trim().parse::<f64>() {
                        if let Some(app) = app_opt {
                            let frac = ((us / 1_000_000.0) / total_dur.max(1.0)).clamp(0.0, 0.99);
                            let pct = (frac * 100.0).round() as u32;
                            let elapsed = t0.elapsed().as_secs_f64();
                            let eta_sec = if frac > 0.04 && elapsed > 0.5 {
                                Some(((elapsed * (1.0 - frac) / frac).round() as u64).max(1))
                            } else {
                                None
                            };
                            let _ = app.emit(
                                "highlight-preview-progress",
                                serde_json::json!({
                                    "percent": pct,
                                    "speed": speed_str,
                                    "etaSec": eta_sec,
                                    "message": format!("Rendere Vorschau ({label}) · {pct}%"),
                                    "status": "running",
                                }),
                            );
                        }
                    }
                }
            }
        }

        let status = child.wait().map_err(|e| e.to_string())?;
        if let Some(pid_arc) = active_pid_arc {
            let mut g = pid_arc.lock().unwrap();
            *g = None;
        }
        let err_text = stderr_out.and_then(|h| h.join().ok()).unwrap_or_default();

        if is_preview && HIGHLIGHT_CANCELLED.load(Ordering::SeqCst) {
            let _ = fs::remove_file(target_path);
            return Err("Highlight-Vorschau vom Nutzer abgebrochen.".to_string());
        }
        if !status.success() {
            return Err(err_text.trim().to_string());
        }
        Ok(())
    };

    // 1. Try GPU decode + NVENC encode, 2. CPU decode + NVENC encode, 3. CPU libx264 fallback
    let res = run_ffmpeg_hl(&enc_args, true, "GPU NVENC")
        .or_else(|_| {
            if is_preview && HIGHLIGHT_CANCELLED.load(Ordering::SeqCst) {
                return Err("Highlight-Vorschau vom Nutzer abgebrochen.".to_string());
            }
            run_ffmpeg_hl(&enc_args, false, "NVENC")
        })
        .or_else(|nv_err| {
            if is_preview && HIGHLIGHT_CANCELLED.load(Ordering::SeqCst) {
                return Err("Highlight-Vorschau vom Nutzer abgebrochen.".to_string());
            }
            let cpu_args = vec![
                "-c:v".to_string(),
                "libx264".to_string(),
                "-preset".to_string(),
                if is_preview { "veryfast" } else { "medium" }.to_string(),
                "-crf".to_string(),
                if is_preview { "24" } else { "20" }.to_string(),
                "-pix_fmt".to_string(),
                "yuv420p".to_string(),
                "-movflags".to_string(),
                "+faststart".to_string(),
            ];
            run_ffmpeg_hl(&cpu_args, false, "CPU Fallback").map_err(|cpu_err| {
                format!("Highlight-Rendering fehlgeschlagen (NVENC: {nv_err} | CPU: {cpu_err})")
            })
        });

    let _ = fs::remove_file(&script_path);
    if let Some(app) = app_opt {
        let status_str = if res.is_ok() {
            "completed"
        } else if HIGHLIGHT_CANCELLED.load(Ordering::SeqCst) {
            "cancelled"
        } else {
            "error"
        };
        let _ = app.emit(
            "highlight-preview-progress",
            serde_json::json!({
                "percent": if res.is_ok() { 100 } else { 0 },
                "speed": null,
                "etaSec": 0,
                "message": if res.is_ok() { "Vorschau fertig!" } else { "Abgebrochen" },
                "status": status_str,
            }),
        );
    }
    res
}

#[tauri::command]
pub async fn render_highlight_preview(
    app: AppHandle,
    state: State<'_, WorkerProcessState>,
    project: ProjectState,
    format: String,
) -> Result<String, String> {
    HIGHLIGHT_CANCELLED.store(false, Ordering::SeqCst);
    let cache = project_cache_dir(&project.id)?;
    let fmt_clean = if format.eq_ignore_ascii_case("vertical") {
        "vertical"
    } else {
        "landscape"
    };
    let out_path = cache.join(format!("highlight_preview_{fmt_clean}.mp4"));
    let mut clips: Vec<HighlightClip> = project
        .highlights
        .iter()
        .filter(|h| h.selected && h.end > h.start + 0.5)
        .cloned()
        .collect();
    clips.sort_by(|a, b| a.start.total_cmp(&b.start));

    if clips.is_empty() {
        return Err("Bitte wähle zuerst mindestens einen Highlight-Clip aus.".to_string());
    }

    let out_clone = out_path.clone();
    let fmt_owned = fmt_clean.to_string();
    let active_pid_arc = state.active_highlight_pid.clone();
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let _sleep_guard = crate::SleepInhibitor::acquire();
        render_highlight_video(
            &project,
            &clips,
            &project.highlight_config,
            &fmt_owned,
            &out_clone,
            &cache,
            true,
            None,
            Some(&active_pid_arc),
            Some(&app_clone),
        )?;
        Ok(out_clone.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Interner Preview-Fehler: {e}"))?
}

#[tauri::command]
pub async fn export_highlight_standalone(
    app: AppHandle,
    state: State<'_, WorkerProcessState>,
    project: ProjectState,
    format: String,
) -> Result<String, String> {
    HIGHLIGHT_CANCELLED.store(false, Ordering::SeqCst);
    let cache = project_cache_dir(&project.id)?;
    let is_vert = format.eq_ignore_ascii_case("vertical");
    let fmt_clean = if is_vert { "vertical" } else { "landscape" };
    let out_dir = PathBuf::from(&project.export_config.output_dir);
    fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Export-Ordner konnte nicht erstellt werden: {e}"))?;

    let safe_name = sanitize_name(&project.name);
    let suffix = if is_vert { "9x16" } else { "16x9" };
    let out_path = out_dir.join(format!("{safe_name}_Highlight_{suffix}.mp4"));

    let mut clips: Vec<HighlightClip> = project
        .highlights
        .iter()
        .filter(|h| h.selected && h.end > h.start + 0.5)
        .cloned()
        .collect();
    clips.sort_by(|a, b| a.start.total_cmp(&b.start));

    if clips.is_empty() {
        return Err("Bitte wähle zuerst mindestens einen Highlight-Clip aus.".to_string());
    }

    let out_clone = out_path.clone();
    let fmt_owned = fmt_clean.to_string();
    let active_pid_arc = state.active_highlight_pid.clone();
    let app_clone = app.clone();
    tokio::task::spawn_blocking(move || -> Result<String, String> {
        let _sleep_guard = crate::SleepInhibitor::acquire();
        render_highlight_video(
            &project,
            &clips,
            &project.highlight_config,
            &fmt_owned,
            &out_clone,
            &cache,
            false,
            Some(&project.export_config),
            Some(&active_pid_arc),
            Some(&app_clone),
        )?;
        Ok(out_clone.to_string_lossy().to_string())
    })
    .await
    .map_err(|e| format!("Interner Highlight-Export-Fehler: {e}"))?
}

#[tauri::command]
pub fn save_highlight_preview_to_export(
    project: ProjectState,
    format: String,
) -> Result<String, String> {
    let cache = project_cache_dir(&project.id)?;
    let is_vert = format.eq_ignore_ascii_case("vertical");
    let fmt_clean = if is_vert { "vertical" } else { "landscape" };
    let preview_path = cache.join(format!("highlight_preview_{fmt_clean}.mp4"));
    if !preview_path.exists() {
        return Err(
            "Keine gerenderte Vorschau für dieses Format gefunden. Bitte zuerst „Vorschau anschauen“ klicken."
                .to_string(),
        );
    }

    let out_dir = PathBuf::from(&project.export_config.output_dir);
    fs::create_dir_all(&out_dir)
        .map_err(|e| format!("Export-Ordner konnte nicht erstellt werden: {e}"))?;

    let safe_name = sanitize_name(&project.name);
    let suffix = if is_vert { "9x16" } else { "16x9" };
    let target_path = out_dir.join(format!("{safe_name}_Highlight_{suffix}_Vorschau.mp4"));
    fs::copy(&preview_path, &target_path)
        .map_err(|e| format!("Vorschau konnte nicht in Export-Ordner kopiert werden: {e}"))?;

    Ok(target_path.to_string_lossy().to_string())
}

#[tauri::command]
pub fn cancel_highlight_preview(state: State<'_, WorkerProcessState>) -> Result<(), String> {
    HIGHLIGHT_CANCELLED.store(true, Ordering::SeqCst);
    let mut guard = state.active_highlight_pid.lock().unwrap();
    if let Some(pid) = guard.take() {
        kill_process_tree(pid);
    }
    Ok(())
}

#[tauri::command]
pub async fn open_highlight_preview_window(
    app: AppHandle,
    state: State<'_, WorkerProcessState>,
    video_path: String,
    format: String,
    title: String,
) -> Result<(), String> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let payload = HighlightPreviewState {
        video_path,
        format: format.clone(),
        title: title.clone(),
        updated_at_ms: now_ms,
    };

    {
        let mut guard = state.highlight_preview_state.lock().unwrap();
        *guard = Some(payload.clone());
    }

    if let Some(win) = app.get_webview_window("highlight-preview") {
        let _ = win.set_title(&title);
        let _ = app.emit_to("highlight-preview", "highlight-preview-updated", payload);
        let _ = win.show();
        let _ = win.set_focus();
        return Ok(());
    }

    let is_vert = format.eq_ignore_ascii_case("vertical");
    let (w, h) = if is_vert { (500.0, 880.0) } else { (980.0, 620.0) };

    WebviewWindowBuilder::new(
        &app,
        "highlight-preview",
        WebviewUrl::App("index.html?highlightPreview=1".into()),
    )
    .title(title)
    .inner_size(w, h)
    .min_inner_size(380.0, 460.0)
    .resizable(true)
    .build()
    .map_err(|e| format!("Vorschau-Fenster konnte nicht geöffnet werden: {e}"))?;

    Ok(())
}

#[tauri::command]
pub fn get_highlight_preview_state(
    state: State<'_, WorkerProcessState>,
) -> Option<HighlightPreviewState> {
    state.highlight_preview_state.lock().unwrap().clone()
}
