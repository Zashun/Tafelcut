from __future__ import annotations

import argparse
import gc
import hashlib
import json
import os
import sys
import time
import wave
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from models import configure_utf8_stdio, emit_progress, read_json, write_json_atomic

try:
    import numpy as np
    # Import faster_whisper / ctranslate2 BEFORE torch so ctranslate2 loads its own
    # cuBLAS DLLs first (important on RTX 50-series / Blackwell sm_120 where torch+cu124's
    # older cublas64_12.dll can trigger CUBLAS_STATUS_NOT_SUPPORTED).
    from faster_whisper import WhisperModel
except ImportError as exc:
    print(
        f"Fehlendes Pflicht-Paket für Stufe 3 ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)


def _detect_whisper_candidates() -> Tuple[List[Tuple[str, str]], Optional[str]]:
    """Build ordered (device, compute_type) fallback chain safe for RTX 20/30/40 AND RTX 50 (Blackwell)."""
    gpu_desc: Optional[str] = None
    has_cuda = False
    is_blackwell = False
    try:
        import ctranslate2

        has_cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:
        has_cuda = False

    if has_cuda:
        try:
            import torch

            if torch.cuda.is_available():
                major, minor = torch.cuda.get_device_capability(0)
                name = torch.cuda.get_device_name(0)
                gpu_desc = f"{name} (sm_{major}{minor})"
                if major >= 12:
                    is_blackwell = True
        except Exception:
            pass

    if not has_cuda:
        return [("cpu", "int8")], gpu_desc

    if is_blackwell:
        # RTX 50-series (sm_120): int8_float16 triggers CUBLAS_STATUS_NOT_SUPPORTED on older cuBLAS.
        # Try float16 -> float32 on GPU, then fast multi-threaded CPU int8.
        return [("cuda", "float16"), ("cuda", "float32"), ("cpu", "int8")], gpu_desc

    # RTX 20/30/40-series (<= 8 GB VRAM friendly)
    return [("cuda", "int8_float16"), ("cuda", "float16"), ("cuda", "float32"), ("cpu", "int8")], gpu_desc


def load_pcm16_wav(wav_path: Path) -> np.ndarray:
    with wave.open(str(wav_path), "rb") as wf:
        raw = wf.readframes(wf.getnframes())
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0


def segment_rms_db(samples: np.ndarray, sr: int, start_sec: float, end_sec: float) -> float:
    i0 = max(0, int(start_sec * sr))
    i1 = min(len(samples), max(i0 + 1, int(end_sec * sr)))
    chunk = samples[i0:i1]
    if chunk.size == 0:
        return -60.0
    rms = float(np.sqrt(np.mean(chunk**2)))
    return round(20.0 * np.log10(max(rms, 1e-6)), 2)


def find_dominant_speaker(
    track_buffers: List[Tuple[int, str, np.ndarray]],
    sr: int,
    start_sec: float,
    end_sec: float,
) -> Tuple[Optional[int], Optional[str]]:
    if not track_buffers:
        return None, None
    if len(track_buffers) == 1:
        return track_buffers[0][0], track_buffers[0][1]
    best_rms = -1.0
    best_idx = track_buffers[0][0]
    best_name = track_buffers[0][1]
    for t_idx, name, buf in track_buffers:
        i0 = max(0, int(start_sec * sr))
        i1 = min(len(buf), max(i0 + 1, int(end_sec * sr)))
        if i1 <= i0:
            continue
        rms = float(np.sqrt(np.mean(buf[i0:i1] ** 2)))
        if rms > best_rms:
            best_rms = rms
            best_idx = t_idx
            best_name = name
    return best_idx, best_name


def run(state_path: Path, workdir: Path) -> None:
    configure_utf8_stdio()
    state = read_json(state_path)
    cfg = state.get("analysisConfig", {})
    whisper_name = cfg.get("models", {}).get("whisperModel", "small")
    pre_pad_ms = max(300, int(cfg.get("prePaddingMs", 300)))
    post_pad_ms = max(400, int(cfg.get("postPaddingMs", 400)))
    duration_sec = max(1.0, float(state.get("durationSec") or 1.0))

    wav_16k = workdir / "analysis_vocals_16k.wav"
    if not wav_16k.exists():
        raise FileNotFoundError(f"16kHz WAV fehlt: {wav_16k}")

    enabled_stages = cfg.get("enabledStages") or {}
    force_retranscribe = bool(enabled_stages.get("forceReTranscribe", False))
    cache_path = workdir / "whisper_transcript_cache.json"
    wav_stat = wav_16k.stat()
    cache_key = hashlib.sha256(
        json.dumps(
            {
                "schema": 1,
                "wavSize": int(wav_stat.st_size),
                "wavMtimeNs": int(wav_stat.st_mtime_ns),
                "whisperModel": whisper_name,
                "prePadMs": pre_pad_ms,
                "postPadMs": post_pad_ms,
            },
            sort_keys=True,
        ).encode("utf-8")
    ).hexdigest()[:16]

    if not force_retranscribe and cache_path.exists():
        try:
            cached = read_json(cache_path)
            if (
                isinstance(cached, dict)
                and cached.get("cacheKey") == cache_key
                and isinstance(cached.get("transcript"), list)
                and len(cached["transcript"]) > 0
            ):
                cached_transcript = cached["transcript"]
                # Refresh speaker names if user renamed speakers in TrackConfirmModal
                spk_map = cfg.get("trackSpeakerNames") or {}
                for seg in cached_transcript:
                    t_idx = seg.get("trackIndex")
                    if t_idx is not None and str(t_idx) in spk_map and spk_map[str(t_idx)].strip():
                        seg["speaker"] = spk_map[str(t_idx)].strip()
                state["transcript"] = cached_transcript
                write_json_atomic(state_path, state)
                emit_progress(
                    3,
                    6,
                    "Transkript aus Projekt-Cache geladen",
                    56,
                    f"Whisper-Transkript wiederverwendet ({len(cached_transcript)} Sätze).",
                    stage_percent=100,
                    eta_sec=0,
                    vram_hint_mb=0,
                    diary_entry=f"Whisper-Transkript liegt bereits im Projekt-Cache ({len(cached_transcript)} Sätze) – ich überspringe die erneute Transkription.",
                    diary_kind="success",
                )
                return
        except Exception:
            pass

    if force_retranscribe:
        emit_progress(
            3,
            6,
            "Sprache neu transkribieren",
            34,
            "Überschreibe gecachtes Whisper-Transkript…",
            stage_percent=3,
            diary_entry="Transkript-Cache wird wie gewünscht überschrieben – ich transkribiere neu.",
            diary_kind="info",
        )

    pcm_samples = load_pcm16_wav(wav_16k)

    # Load individual normalized voice tracks for speaker assignment
    track_buffers: List[Tuple[int, str, np.ndarray]] = []
    manifest_path = workdir / "voice_tracks_manifest.json"
    if manifest_path.exists():
        try:
            manifest = read_json(manifest_path)
            for item in manifest:
                wp = Path(item["wavPath"])
                if wp.exists():
                    buf = pcm_samples if wp == wav_16k else load_pcm16_wav(wp)
                    track_buffers.append((int(item["trackIndex"]), str(item["speaker"]), buf))
        except Exception:
            pass

    candidates, gpu_desc = _detect_whisper_candidates()
    cpu_threads = min(16, max(4, os.cpu_count() or 8))

    transcript: List[Dict[str, Any]] = []
    last_error: Optional[Exception] = None
    used_backend = ""

    for attempt_idx, (device, compute_type) in enumerate(candidates):
        model: Optional[WhisperModel] = None
        try:
            backend_label = f"{device.upper()} · {compute_type}"
            if attempt_idx == 0:
                emit_progress(
                    3,
                    6,
                    "Sprache transkribieren",
                    38,
                    f"Starte Transkription ({whisper_name} · {backend_label})…",
                    stage_percent=12,
                    vram_hint_mb=(3200 if "large" in whisper_name else 1600) if device == "cuda" else 0,
                    diary_entry=(
                        f"Transkribiere Sprache mit Whisper ({whisper_name}, {backend_label}"
                        + (f", {gpu_desc}" if (device == "cuda" and gpu_desc) else "")
                        + ")…"
                    ),
                    diary_kind="info",
                )
            else:
                emit_progress(
                    3,
                    6,
                    "Sprache transkribieren",
                    38,
                    f"Wechsle automatisch auf {backend_label}…",
                    stage_percent=12,
                    vram_hint_mb=(3200 if "large" in whisper_name else 1600) if device == "cuda" else 0,
                    diary_entry=f"Wechsle automatisch auf {backend_label} für maximale Stabilität…",
                    diary_kind="warning",
                )

            model_kwargs: Dict[str, Any] = {
                "device": device,
                "compute_type": compute_type,
            }
            if device == "cpu":
                model_kwargs["cpu_threads"] = cpu_threads

            model = WhisperModel(whisper_name, **model_kwargs)
            segments_iter, _info = model.transcribe(
                str(wav_16k),
                language="de",
                vad_filter=True,
                vad_parameters={
                    # Lower threshold catches quieter/mumbled speech & voices over loud game audio
                    "threshold": 0.32,
                    "min_speech_duration_ms": 120,
                    "min_silence_duration_ms": 500,
                    "speech_pad_ms": max(pre_pad_ms, post_pad_ms),
                },
                no_speech_threshold=0.75,
                word_timestamps=True,
            )

            t_start = time.time()
            last_emit_pct = 0
            transcript = []
            prev_end = 0.0

            for idx, seg in enumerate(segments_iter):
                s = round(float(seg.start), 2)
                e = round(float(seg.end), 2)
                pause_before = round(max(0.0, s - prev_end), 2)
                prev_end = max(prev_end, e)
                words = []
                if seg.words:
                    for w in seg.words:
                        words.append(
                            {
                                "word": w.word.strip(),
                                "start": round(float(w.start), 2),
                                "end": round(float(w.end), 2),
                                "probability": round(float(w.probability), 3),
                            }
                        )
                dom_idx, dom_speaker = find_dominant_speaker(track_buffers, 16000, s, e)
                entry: Dict[str, Any] = {
                    "id": f"seg-{idx + 1}",
                    "start": s,
                    "end": e,
                    "text": seg.text.strip(),
                    "rmsDb": segment_rms_db(pcm_samples, 16000, s, e),
                    "pauseBeforeSec": pause_before,
                    "words": words,
                }
                if dom_speaker:
                    entry["speaker"] = dom_speaker
                if dom_idx is not None:
                    entry["trackIndex"] = dom_idx
                transcript.append(entry)

                frac = min(0.99, e / duration_sec)
                stage_pct = int(12 + frac * 86)
                if stage_pct >= last_emit_pct + 8:
                    last_emit_pct = stage_pct
                    elapsed = max(0.5, time.time() - t_start)
                    eta = int(elapsed * ((1.0 - frac) / max(0.02, frac)))
                    emit_progress(
                        3,
                        6,
                        "Sprache transkribieren",
                        34 + int(frac * 22),
                        f"Transkribiere ({int(frac * 100)}%) · {len(transcript)} Sätze ({backend_label})…",
                        stage_percent=stage_pct,
                        eta_sec=eta,
                    )

            used_backend = backend_label
            last_error = None
            break
        except Exception as exc:
            last_error = exc
            err_low = str(exc).lower()
            is_gpu_compat_err = device == "cuda" and any(
                k in err_low
                for k in (
                    "cublas",
                    "cuda",
                    "cudnn",
                    "compute type",
                    "not supported",
                    "unsupported",
                    "out of memory",
                    "oom",
                    "kernel image",
                    "sm_",
                )
            )
            if model is not None:
                del model
                model = None
            gc.collect()
            try:
                import torch

                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except Exception:
                pass

            if is_gpu_compat_err and attempt_idx + 1 < len(candidates):
                next_dev, next_ctype = candidates[attempt_idx + 1]
                emit_progress(
                    3,
                    6,
                    "Sprache transkribieren",
                    38,
                    f"GPU-Modus {compute_type} nicht kompatibel – probiere {next_dev.upper()} ({next_ctype})…",
                    stage_percent=12,
                    diary_entry=(
                        f"Hinweis: GPU-Modus {compute_type} wurde vom Grafiktreiber/cuBLAS abgelehnt "
                        f"– ich wechsle automatisch auf {next_dev.upper()} ({next_ctype})."
                    ),
                    diary_kind="warning",
                )
                continue
            raise

    if last_error is not None:
        raise last_error
    _ = used_backend

    state["transcript"] = transcript
    write_json_atomic(state_path, state)
    # Persist / overwrite Whisper transcript cache for instant re-runs
    write_json_atomic(
        cache_path,
        {
            "schema": 1,
            "cacheKey": cache_key,
            "whisperModel": whisper_name,
            "updatedAtEpoch": time.time(),
            "transcript": transcript,
        },
    )
    speaker_hint = (
        f" und {len({t.get('speaker') for t in transcript if t.get('speaker')})} Sprecher zugeordnet"
        if len(track_buffers) > 1
        else ""
    )
    emit_progress(
        3,
        6,
        "Sprache transkribieren",
        56,
        f"Transkript fertig ({len(transcript)} Sätze).",
        stage_percent=100,
        eta_sec=0,
        vram_hint_mb=0,
        diary_entry=f"Ich habe alles mitgeschrieben ({len(transcript)} Sätze{speaker_hint}).",
        diary_kind="success",
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", required=True)
    p.add_argument("--workdir", required=True)
    args = p.parse_args()
    run(Path(args.state), Path(args.workdir))
