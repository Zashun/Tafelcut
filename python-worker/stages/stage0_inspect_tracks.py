from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    import numpy as np
except ImportError as exc:
    print(
        f"Fehlendes Python-Paket 'numpy' ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)

from models import configure_utf8_stdio, read_json, write_json_atomic


def probe_streams(video_path: str) -> Tuple[float, List[Dict[str, Any]]]:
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
    data = json.loads(out)
    dur = float((data.get("format") or {}).get("duration") or 0.0)
    audio = [s for s in data.get("streams", []) if s.get("codec_type") == "audio"]
    return dur, audio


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


def compute_metrics(samples: np.ndarray) -> Tuple[float, float, float, float]:
    if samples.size == 0:
        return -70.0, -70.0, -70.0, 100.0
    rms = float(np.sqrt(np.mean(samples**2)))
    avg_db = round(20.0 * np.log10(max(rms, 1e-5)), 1)

    frame_len = 1600
    n_frames = len(samples) // frame_len
    if n_frames <= 0:
        return avg_db, avg_db, avg_db, (100.0 if avg_db < -45.0 else 0.0)

    frames = samples[: n_frames * frame_len].reshape(n_frames, frame_len)
    frame_rms = np.sqrt(np.mean(frames**2, axis=1))
    silence_pct = round(float(np.mean(frame_rms < 0.005623) * 100.0), 1)
    floor_db = round(20.0 * np.log10(max(float(np.percentile(frame_rms, 10)), 1e-5)), 1)
    peak_db = round(20.0 * np.log10(max(float(np.percentile(frame_rms, 99)), 1e-5)), 1)
    return avg_db, floor_db, peak_db, silence_pct


def corr_metrics(a: np.ndarray, b: np.ndarray) -> Tuple[float, float, float, float]:
    n = min(len(a), len(b))
    if n < 16000:
        return 0.0, 0.0, 0.0, 1.0
    aa = a[:n].astype(np.float64)
    bb = b[:n].astype(np.float64)
    rms_a = float(np.sqrt(np.mean(aa**2)))
    rms_b = float(np.sqrt(np.mean(bb**2)))
    diff_rms = float(np.sqrt(np.mean((aa - bb) ** 2)))
    denom = float(np.linalg.norm(aa) * np.linalg.norm(bb))
    corr = float(np.dot(aa, bb) / denom) if denom > 1e-9 else 0.0
    return corr, rms_a, rms_b, diff_rms


def detect_speech_ratio_vad(samples: np.ndarray, vad_model: Any, torch_mod: Any) -> Optional[float]:
    if samples.size < 16000 or vad_model is None or torch_mod is None:
        return None
    try:
        from silero_vad import get_speech_timestamps

        tensor = torch_mod.from_numpy(samples.copy())
        ts = get_speech_timestamps(tensor, vad_model, sampling_rate=16000, return_seconds=True)
        total_speech = sum(max(0.0, float(item["end"]) - float(item["start"])) for item in ts)
        total_dur = max(0.1, len(samples) / 16000.0)
        return round(min(1.0, total_speech / total_dur), 3)
    except Exception:
        return None


def make_human_summary(
    role: str,
    avg_db: float,
    silence_pct: float,
    speech_ratio: Optional[float],
    is_dup: bool,
    dup_of: Optional[int],
    is_mix: bool,
) -> str:
    if is_dup:
        return f"Identisch mit Spur {(dup_of or 0) + 1}"
    if is_mix:
        pct_hint = f" · {int(round(speech_ratio * 100))}% Sprache" if speech_ratio is not None else ""
        return f"Summenspur / Mix (kombiniert mehrere Spuren{pct_hint})"
    if avg_db < -58.0 or silence_pct > 97.0:
        return "Fast durchgehend still"
    if speech_ratio is not None:
        pct = int(round(speech_ratio * 100))
        if pct >= 12 and silence_pct >= 12.0:
            return f"Klare Stimme ({pct}% Sprache, {int(round(silence_pct))}% ruhig)"
        if pct >= 6:
            return f"Sprache erkannt ({pct}% Sprache, {int(round(silence_pct))}% ruhig)"
        return f"Kaum Sprache ({pct}% Sprache – vermutlich Spielsound)"
    if role == "mic":
        return f"Vermutlich Stimme ({int(round(silence_pct))}% Pausen)"
    if role == "game":
        return "Vermutlich Spielsound / Desktop"
    return f"Gemischte Spur ({int(round(silence_pct))}% ruhig)"


def run(project_json: Path, output_json: Path) -> None:
    configure_utf8_stdio()
    project = read_json(project_json)
    video_path = project["sourceVideoPath"]
    duration_sec, audio_streams = probe_streams(video_path)

    sample_start = min(duration_sec * 0.12, 60.0) if duration_sec > 180.0 else 0.0
    sample_len = max(5.0, min(75.0, duration_sec if duration_sec > 0 else 75.0))

    # Load CPU Silero VAD once for fast speech-ratio scanning (0 GPU VRAM)
    vad_model = None
    torch_mod = None
    try:
        import torch
        from silero_vad import load_silero_vad

        vad_model = load_silero_vad()
        torch_mod = torch
    except Exception:
        pass

    existing_tracks = {t["index"]: t for t in project.get("audioTracks", [])}
    pcms: List[np.ndarray] = []
    metrics_list: List[Tuple[float, float, float, float]] = []
    speech_ratios: List[Optional[float]] = []
    dup_flags: List[bool] = [False] * len(audio_streams)
    dup_of: List[Optional[int]] = [None] * len(audio_streams)

    for pos, st in enumerate(audio_streams):
        stream_index = int(st.get("index", pos + 1))
        pcm = extract_sample_pcm(video_path, stream_index, sample_start, sample_len)
        metrics_list.append(compute_metrics(pcm))
        speech_ratios.append(detect_speech_ratio_vad(pcm, vad_model, torch_mod))

        for prev_pos in range(pos):
            if dup_flags[prev_pos]:
                continue
            corr, rms_a, rms_b, diff_rms = corr_metrics(pcm, pcms[prev_pos])
            if rms_a < 0.004 and rms_b < 0.004:
                continue
            max_rms = max(rms_a, rms_b, 1e-6)
            if corr > 0.990 and abs(rms_a - rms_b) / max_rms < 0.03 and diff_rms / max_rms < 0.08:
                dup_flags[pos] = True
                dup_of[pos] = prev_pos
                break

        pcms.append(pcm)

    # Detect mix/sum tracks that correlate with >= 2 other unique tracks
    mix_flags: List[bool] = [False] * len(audio_streams)
    if len(audio_streams) >= 3:
        for i in range(len(audio_streams)):
            if dup_flags[i]:
                continue
            hits = 0
            for j in range(len(audio_streams)):
                if i == j or dup_flags[j]:
                    continue
                corr, rms_i, rms_j, _ = corr_metrics(pcms[i], pcms[j])
                if rms_i > 0.004 and rms_j > 0.004 and 0.25 < corr < 0.98:
                    hits += 1
            if hits >= 2:
                mix_flags[i] = True

    tracks_out: List[Dict[str, Any]] = []
    for pos, st in enumerate(audio_streams):
        avg_db, floor_db, peak_db, silence_pct = metrics_list[pos]
        sr = speech_ratios[pos]
        is_dup = dup_flags[pos]
        d_of = dup_of[pos]
        is_mix = mix_flags[pos]
        tags = st.get("tags") or {}
        title = tags.get("title") or (existing_tracks.get(pos) or {}).get("title") or f"Audiospur {pos + 1}"
        lower_title = str(title).lower()

        if is_dup:
            role = "duplicate"
        elif is_mix:
            role = "mixed"
        elif any(k in lower_title for k in ("mic", "mikro", "voice", "stimme", "discord", "chat")):
            role = "mic"
        elif any(k in lower_title for k in ("game", "desktop", "spiel")):
            role = "game"
        elif avg_db < -58.0 or silence_pct > 97.0:
            role = "unknown"
        elif sr is not None:
            role = "mic" if (sr >= 0.08 and silence_pct >= 10.0 and floor_db <= -44.0) else ("game" if sr < 0.04 else "mixed")
        elif floor_db <= -46.0 and (peak_db - floor_db) >= 14.0 and silence_pct >= 12.0:
            role = "mic"
        else:
            role = "mixed"

        tracks_out.append(
            {
                "index": pos,
                "streamIndex": int(st.get("index", pos + 1)),
                "codec": st.get("codec_name", "aac"),
                "channels": int(st.get("channels", 2)),
                "sampleRate": int(st.get("sample_rate") or 48000),
                "language": tags.get("language"),
                "title": title,
                "averageDb": avg_db,
                "peakDb": peak_db,
                "noiseFloorDb": floor_db,
                "silencePercent": silence_pct,
                "speechRatio": sr,
                "isDuplicate": is_dup,
                "duplicateOf": d_of,
                "isMixSum": is_mix,
                "role": role,
                "humanSummary": make_human_summary(role, avg_db, silence_pct, sr, is_dup, d_of, is_mix),
                "speakerName": (existing_tracks.get(pos) or {}).get("speakerName"),
            }
        )

    write_json_atomic(output_json, tracks_out)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--project-json", required=True)
    p.add_argument("--output-json", required=True)
    args = p.parse_args()
    run(Path(args.project_json), Path(args.output_json))
