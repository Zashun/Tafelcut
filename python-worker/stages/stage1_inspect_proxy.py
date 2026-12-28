from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List

try:
    import numpy as np
except ImportError as exc:
    print(
        f"Fehlendes Python-Paket 'numpy' ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)

from models import configure_utf8_stdio, emit_progress, read_json, write_json_atomic


def probe_video(video_path: str) -> Dict[str, Any]:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            video_path,
        ],
        text=True,
        encoding="utf-8",
    )
    return json.loads(out)


def extract_sample_pcm(video_path: str, stream_index: int, start_sec: float, sample_sec: float) -> np.ndarray:
    cmd = ["ffmpeg", "-v", "error"]
    if start_sec > 0.5:
        cmd.extend(["-ss", f"{start_sec:.2f}"])
    cmd.extend(
        [
            "-i",
            video_path,
            "-t",
            f"{sample_sec:.2f}",
            "-map",
            f"0:{stream_index}",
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
        ]
    )
    raw = subprocess.check_output(cmd)
    return np.frombuffer(raw, dtype=np.float32)


def extract_waveform_peaks(video_path: str, stream_index: int, target_hz: float) -> List[float]:
    sample_rate = 1000
    cmd = [
        "ffmpeg",
        "-v",
        "error",
        "-i",
        video_path,
        "-map",
        f"0:{stream_index}",
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "1",
        "-ar",
        str(sample_rate),
        "-f",
        "f32le",
        "pipe:1",
    ]
    raw = subprocess.check_output(cmd)
    samples = np.frombuffer(raw, dtype=np.float32)
    if samples.size == 0:
        return []
    step = max(1, int(sample_rate / target_hz))
    n_bins = int(len(samples) / step)
    trimmed = np.abs(samples[: n_bins * step]).reshape(n_bins, step)
    peaks = trimmed.max(axis=1)
    return [round(float(min(1.0, p)), 3) for p in peaks]


def run(state_path: Path, workdir: Path) -> None:
    configure_utf8_stdio()
    state = read_json(state_path)
    video_path = state["sourceVideoPath"]
    cfg = state.setdefault("analysisConfig", {})

    emit_progress(1, 6, "Aufnahme prüfen", 6, "Lese Stream-Metadaten…", stage_percent=30)
    meta = probe_video(video_path)

    fmt = meta.get("format", {})
    duration_sec = float(fmt.get("duration") or state.get("durationSec") or 1.0)
    bitrate_kbps = int(int(fmt.get("bit_rate") or 18000000) / 1000)

    audio_streams = [s for s in meta.get("streams", []) if s.get("codec_type") == "audio"]
    video_streams = [s for s in meta.get("streams", []) if s.get("codec_type") == "video"]
    if video_streams:
        vs = video_streams[0]
        state["width"] = int(vs.get("width") or state.get("width") or 1920)
        state["height"] = int(vs.get("height") or state.get("height") or 1080)
        rate_str = vs.get("r_frame_rate", "60/1")
        if "/" in rate_str:
            n, d = rate_str.split("/", 1)
            if float(d) > 0:
                state["fps"] = round(float(n) / float(d), 2)

    state["durationSec"] = duration_sec
    state["videoBitrateKbps"] = bitrate_kbps

    # Preserve already-confirmed user tracks (with speakerName / speechRatio) if counts match
    existing_tracks = state.get("audioTracks", [])
    if len(existing_tracks) == len(audio_streams) and len(existing_tracks) > 0:
        emit_progress(
            1,
            6,
            "Aufnahme prüfen",
            12,
            f"Übernehme {len(existing_tracks)} geprüfte Audiospuren.",
            stage_percent=70,
            diary_entry=f"Ich übernehme deine {len(existing_tracks)} bestätigten Audiospuren.",
            diary_kind="info",
        )
    else:
        sample_start = min(duration_sec * 0.12, 60.0) if duration_sec > 180.0 else 0.0
        sample_len = max(5.0, min(75.0, duration_sec))
        tracks: List[Dict[str, Any]] = []
        pcm_samples: List[np.ndarray] = []

        for idx, st in enumerate(audio_streams):
            stream_idx = int(st.get("index", idx + 1))
            pcm = extract_sample_pcm(video_path, stream_idx, sample_start, sample_len)
            rms = float(np.sqrt(np.mean(pcm**2))) if pcm.size else 1e-5
            avg_db = round(20.0 * np.log10(max(rms, 1e-5)), 1)

            if pcm.size >= 1600:
                frames = pcm[: (len(pcm) // 1600) * 1600].reshape(-1, 1600)
                f_rms = np.sqrt(np.mean(frames**2, axis=1))
                floor_db = round(20.0 * np.log10(max(float(np.percentile(f_rms, 10)), 1e-5)), 1)
                peak_db = round(20.0 * np.log10(max(float(np.percentile(f_rms, 99)), 1e-5)), 1)
                silence_pct = round(float(np.mean(f_rms < 0.005623) * 100.0), 1)
            else:
                floor_db = avg_db
                peak_db = avg_db
                silence_pct = 100.0 if avg_db < -45.0 else 0.0

            is_dup = False
            dup_of = None
            for prev_idx, prev_pcm in enumerate(pcm_samples):
                n = min(len(pcm), len(prev_pcm))
                if n > 16000:
                    aa = pcm[:n].astype(np.float64)
                    bb = prev_pcm[:n].astype(np.float64)
                    ra = float(np.sqrt(np.mean(aa**2)))
                    rb = float(np.sqrt(np.mean(bb**2)))
                    if ra < 0.004 and rb < 0.004:
                        continue
                    diff_rms = float(np.sqrt(np.mean((aa - bb) ** 2)))
                    denom = float(np.linalg.norm(aa) * np.linalg.norm(bb))
                    corr = float(np.dot(aa, bb) / denom) if denom > 1e-9 else 0.0
                    max_r = max(ra, rb, 1e-6)
                    if corr > 0.990 and abs(ra - rb) / max_r < 0.03 and diff_rms / max_r < 0.08:
                        is_dup = True
                        dup_of = prev_idx
                        break

            pcm_samples.append(pcm)
            role = "duplicate" if is_dup else ("mic" if floor_db <= -46.0 and silence_pct >= 12.0 else "mixed")
            tags = st.get("tags") or {}
            tracks.append(
                {
                    "index": idx,
                    "streamIndex": stream_idx,
                    "codec": st.get("codec_name", "aac"),
                    "channels": int(st.get("channels", 2)),
                    "sampleRate": int(st.get("sample_rate") or 48000),
                    "language": tags.get("language"),
                    "title": tags.get("title") or f"Audiospur {idx + 1}",
                    "averageDb": avg_db,
                    "peakDb": peak_db,
                    "noiseFloorDb": floor_db,
                    "silencePercent": silence_pct,
                    "isDuplicate": is_dup,
                    "duplicateOf": dup_of,
                    "isMixSum": False,
                    "role": role,
                    "humanSummary": f"Identisch mit Spur {(dup_of or 0) + 1}" if is_dup else f"Pegel Ø {avg_db} dB ({int(round(silence_pct))}% ruhig)",
                }
            )
        state["audioTracks"] = tracks

    if not cfg.get("selectedVoiceTrackIndices") and state.get("audioTracks"):
        sel_idx = cfg.get("selectedAudioTrackIndex")
        if sel_idx is None:
            non_dup = [t for t in state["audioTracks"] if not t.get("isDuplicate")]
            mic_pref = [t for t in non_dup if t.get("role") == "mic"]
            cfg["selectedVoiceTrackIndices"] = [t["index"] for t in (mic_pref or non_dup[:1])]
            if cfg["selectedVoiceTrackIndices"]:
                cfg["selectedAudioTrackIndex"] = cfg["selectedVoiceTrackIndices"][0]
        else:
            cfg["selectedVoiceTrackIndices"] = [int(sel_idx)]

    existing_wf = state.get("waveform") or {}
    if not existing_wf.get("originalPeaks") and audio_streams:
        tracks_list = state.get("audioTracks", [])
        chosen_idx = (cfg.get("selectedVoiceTrackIndices") or [0])[0]
        chosen_stream = next(
            (t["streamIndex"] for t in tracks_list if t["index"] == chosen_idx),
            int(audio_streams[0].get("index", 1)),
        )
        emit_progress(1, 6, "Aufnahme prüfen", 15, "Extrahiere Wellenform…", stage_percent=85)
        target_hz = 50.0 if duration_sec <= 3600 else max(10.0, min(50.0, 180000.0 / max(1.0, duration_sec)))
        peaks = extract_waveform_peaks(video_path, chosen_stream, target_hz=target_hz)
        state["waveform"] = {
            "sampleRateHz": target_hz,
            "durationSec": duration_sec,
            "originalPeaks": peaks,
            "isolatedVocalsPeaks": [],
        }

    write_json_atomic(state_path, state)
    emit_progress(1, 6, "Aufnahme prüfen", 16, "Aufnahme-Prüfung abgeschlossen.", stage_percent=100)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", required=True)
    p.add_argument("--workdir", required=True)
    args = p.parse_args()
    run(Path(args.state), Path(args.workdir))
