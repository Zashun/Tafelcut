from __future__ import annotations

import argparse
import gc
import hashlib
import importlib.util
import inspect
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

# Keep Windows DLL directory handles alive for the lifetime of this subprocess
_DLL_DIR_HANDLES: List[Any] = []


def preload_cuda_dlls_for_onnx() -> Tuple[bool, Optional[str], Optional[int]]:
    """
    Preloads PyTorch's bundled CUDA 12 / cuDNN 9 DLLs BEFORE importing onnxruntime,
    preventing Windows LoadLibrary Error 126 silent CPU fallbacks in onnxruntime-gpu.
    Returns (torch_cuda_available, gpu_name, vram_mb).
    """
    torch_cuda = False
    gpu_name: Optional[str] = None
    vram_mb: Optional[int] = None

    try:
        import torch

        if os.name == "nt":
            candidate_dirs: List[Path] = []
            torch_lib = Path(torch.__file__).resolve().parent / "lib"
            if torch_lib.is_dir():
                candidate_dirs.append(torch_lib)

            site_pkgs = Path(torch.__file__).resolve().parent.parent
            nvidia_root = site_pkgs / "nvidia"
            if nvidia_root.is_dir():
                for bin_dir in nvidia_root.glob("*/bin"):
                    if bin_dir.is_dir():
                        candidate_dirs.append(bin_dir)

            path_parts = os.environ.get("PATH", "").split(os.pathsep)
            for d in candidate_dirs:
                d_str = str(d)
                if d_str not in path_parts:
                    os.environ["PATH"] = f"{d_str}{os.pathsep}{os.environ.get('PATH', '')}"
                if hasattr(os, "add_dll_directory"):
                    try:
                        _DLL_DIR_HANDLES.append(os.add_dll_directory(d_str))
                    except OSError:
                        pass

        torch_cuda = bool(torch.cuda.is_available())
        if torch_cuda:
            gpu_name = str(torch.cuda.get_device_name(0))
            props = torch.cuda.get_device_properties(0)
            vram_mb = int(props.total_memory // (1024 * 1024))
    except Exception:
        pass

    try:
        import onnxruntime as ort

        if hasattr(ort, "preload_dlls"):
            try:
                ort.preload_dlls()
            except Exception:
                pass
    except Exception:
        pass

    return torch_cuda, gpu_name, vram_mb


try:
    import numpy as np
except ImportError as exc:
    print(
        f"Fehlendes Python-Paket 'numpy' ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)

from models import configure_utf8_stdio, emit_progress, read_json, write_json_atomic  # noqa: E402

MDX_MODEL_FAST = "UVR_MDXNET_1_9703.onnx"
MDX_MODEL_HQ = "UVR-MDX-NET-Inst_HQ_3.onnx"
MDX_CHUNK_SEC = 360  # 6-minute chunks keep system RAM < 2 GB even on 4h+ recordings
CACHE_SCHEMA_VERSION = 2


def extract_normalized_16k_wav(
    src_audio: str,
    dst_wav: Path,
    stream_index: Optional[int] = None,
    speech_denoise_filter: bool = False,
) -> None:
    """Extracts a track via explicit stream index and normalizes loudness to -16 LUFS (16 kHz mono)."""
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", src_audio]
    if stream_index is not None:
        cmd.extend(["-map", f"0:{stream_index}", "-vn", "-sn", "-dn"])
    af_chain = (
        "highpass=f=85,lowpass=f=7600,afftdn=nf=-25,loudnorm=I=-16:TP=-1.5:LRA=11"
        if speech_denoise_filter
        else "loudnorm=I=-16:TP=-1.5:LRA=11"
    )
    cmd.extend(
        [
            "-af",
            af_chain,
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(dst_wav),
        ]
    )
    subprocess.run(cmd, check=True)


def extract_mix_input_wav(source_video: str, stream_indices: List[int], dst_wav: Path, sample_rate: int = 44100) -> None:
    """
    Extracts 1 or more mix streams into a single stereo WAV (using RF64 auto-promotion for 4h+ files).
    Combining multiple game-mix tracks beforehand ensures MDX-Net only has to run ONCE.
    """
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", source_video]
    if len(stream_indices) == 1:
        cmd.extend(
            [
                "-map",
                f"0:{stream_indices[0]}",
                "-vn",
                "-sn",
                "-dn",
                "-ac",
                "2",
                "-ar",
                str(sample_rate),
                "-rf64",
                "auto",
                "-c:a",
                "pcm_s16le",
                str(dst_wav),
            ]
        )
    else:
        inputs = "".join(f"[0:{s_idx}]" for s_idx in stream_indices)
        filter_str = (
            f"{inputs}amix=inputs={len(stream_indices)}:duration=longest:normalize=0,"
            "alimiter=limit=0.95[mixout]"
        )
        cmd.extend(
            [
                "-filter_complex",
                filter_str,
                "-map",
                "[mixout]",
                "-vn",
                "-sn",
                "-dn",
                "-ac",
                "2",
                "-ar",
                str(sample_rate),
                "-rf64",
                "auto",
                "-c:a",
                "pcm_s16le",
                str(dst_wav),
            ]
        )
    subprocess.run(cmd, check=True)


def extract_mix_chunks(
    source_video: str,
    stream_indices: List[int],
    chunk_dir: Path,
    chunk_sec: int = MDX_CHUNK_SEC,
    sample_rate: int = 44100,
) -> List[Path]:
    """
    Splits 1 or more mix streams into contiguous, sample-accurate chunk WAVs (default 6 min)
    in ONE sequential FFmpeg pass (zero timestamp drift, low RAM even on 4h+ recordings).
    """
    chunk_dir.mkdir(parents=True, exist_ok=True)
    for stale in chunk_dir.glob("mix_chunk_*.wav"):
        try:
            stale.unlink()
        except OSError:
            pass

    pattern = str(chunk_dir / "mix_chunk_%04d.wav")
    cmd = ["ffmpeg", "-y", "-v", "error", "-i", source_video]
    if len(stream_indices) == 1:
        cmd.extend(["-map", f"0:{stream_indices[0]}"])
    else:
        inputs = "".join(f"[0:{s_idx}]" for s_idx in stream_indices)
        filter_str = (
            f"{inputs}amix=inputs={len(stream_indices)}:duration=longest:normalize=0,"
            "alimiter=limit=0.95[mixout]"
        )
        cmd.extend(["-filter_complex", filter_str, "-map", "[mixout]"])

    cmd.extend(
        [
            "-vn",
            "-sn",
            "-dn",
            "-ac",
            "2",
            "-ar",
            str(sample_rate),
            "-c:a",
            "pcm_s16le",
            "-f",
            "segment",
            "-segment_time",
            str(max(60, chunk_sec)),
            "-reset_timestamps",
            "1",
            pattern,
        ]
    )
    subprocess.run(cmd, check=True)
    return sorted(chunk_dir.glob("mix_chunk_*.wav"))


def downsample_to_16k_mono(src_audio: str, dst_wav: Path) -> None:
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            src_audio,
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(dst_wav),
        ],
        check=True,
    )


def concat_and_loudnorm_chunks(iso_chunks: List[Path], dst_wav: Path, workdir: Path) -> None:
    """Concatenates isolated 16kHz mono chunks and applies ONE global -16 LUFS loudnorm pass."""
    if not iso_chunks:
        raise RuntimeError("Keine isolierten Audio-Chunks zum Zusammenfügen vorhanden.")
    if len(iso_chunks) == 1:
        extract_normalized_16k_wav(str(iso_chunks[0]), dst_wav)
        return

    concat_list = workdir / "iso_chunks_concat.txt"
    lines = []
    for p in iso_chunks:
        escaped = str(p.resolve()).replace("\\", "/").replace("'", "'\\''")
        lines.append(f"file '{escaped}'")
    concat_list.write_text("\n".join(lines) + "\n", encoding="utf-8")
    try:
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-f",
                "concat",
                "-safe",
                "0",
                "-i",
                str(concat_list),
                "-af",
                "loudnorm=I=-16:TP=-1.5:LRA=11",
                "-ac",
                "1",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
                str(dst_wav),
            ],
            check=True,
        )
    finally:
        if concat_list.exists():
            try:
                concat_list.unlink()
            except OSError:
                pass


def wav_to_peaks(wav_path: Path, target_hz: float = 50.0) -> List[float]:
    raw = subprocess.check_output(
        ["ffmpeg", "-v", "quiet", "-i", str(wav_path), "-ac", "1", "-ar", "1000", "-f", "f32le", "pipe:1"]
    )
    samples = np.frombuffer(raw, dtype=np.float32)
    if samples.size == 0:
        return []
    step = max(1, int(round(1000 / target_hz)))
    n_bins = int(len(samples) / step)
    trimmed = np.abs(samples[: n_bins * step]).reshape(n_bins, step)
    return [round(float(min(1.0, p)), 3) for p in trimmed.max(axis=1)]


def inspect_active_onnx_cuda(separator: Any) -> Tuple[bool, str]:
    """
    Verifies whether ONNX Runtime actually initialized CUDAExecutionProvider
    (not just installed, but active on the loaded separator / ONNX session).
    """
    ort_providers: List[str] = []
    try:
        import onnxruntime as ort

        ort_providers = list(ort.get_available_providers())
    except Exception as exc:
        return False, f"onnxruntime nicht importierbar ({exc})"

    # 1. Inspect actual loaded InferenceSession on separator.model_instance if exposed
    model_inst = getattr(separator, "model_instance", None)
    if model_inst is not None:
        for attr_name in ("ort_session", "model_run", "session", "ort_infer"):
            obj = getattr(model_inst, attr_name, None)
            if obj is not None and hasattr(obj, "get_providers"):
                try:
                    active = list(obj.get_providers())
                    if "CUDAExecutionProvider" in active:
                        return True, "CUDAExecutionProvider aktiv"
                    return False, f"ONNX-Session nutzt {active}"
                except Exception:
                    pass

    # 2. Inspect Separator's configured onnx_execution_provider
    sep_prov = getattr(separator, "onnx_execution_provider", None)
    if sep_prov:
        prov_list = list(sep_prov) if isinstance(sep_prov, (list, tuple)) else [str(sep_prov)]
        if any("CUDA" in str(p) for p in prov_list) and "CUDAExecutionProvider" in ort_providers:
            return True, "CUDAExecutionProvider konfiguriert"
        return False, f"Separator nutzt {prov_list} (verfügbar: {ort_providers})"

    if "CUDAExecutionProvider" in ort_providers:
        return True, "CUDAExecutionProvider verfügbar"
    return False, f"CUDAExecutionProvider fehlt in onnxruntime ({ort_providers})"


def create_optimized_separator(
    workdir: Path,
    models_dir: Path,
    mdx_params: Dict[str, Any],
    use_autocast: bool = True,
) -> Any:
    """Instantiates audio_separator.Separator with version-safe kwargs inspection."""
    from audio_separator.separator import Separator

    sig = inspect.signature(Separator.__init__)
    accepted = set(sig.parameters.keys())

    kwargs: Dict[str, Any] = {
        "output_dir": str(workdir),
        "output_format": "WAV",
    }
    if "model_file_dir" in accepted:
        kwargs["model_file_dir"] = str(models_dir)
    if "output_single_stem" in accepted:
        kwargs["output_single_stem"] = "Vocals"
    if "mdx_params" in accepted:
        kwargs["mdx_params"] = mdx_params
    if "use_autocast" in accepted:
        kwargs["use_autocast"] = use_autocast
    if "sample_rate" in accepted:
        kwargs["sample_rate"] = 44100

    return Separator(**kwargs)


def run_turbo_speech_filter(
    source_video: str,
    mix_stream_indices: List[int],
    dst_16k_wav: Path,
    workdir: Path,
) -> str:
    """
    Fast alternative mode: uses DeepFilterNet if installed in venv,
    otherwise FFmpeg's speech bandpass + FFT denoiser (finishes 2h audio in ~8s, 0 VRAM).
    Returns a short human description of the method used.
    """
    if importlib.util.find_spec("df") is not None:
        raw_48k = workdir / "raw_df_input_48k.wav"
        enh_48k = workdir / "raw_df_enhanced_48k.wav"
        try:
            extract_mix_input_wav(source_video, mix_stream_indices, raw_48k, sample_rate=48000)
            from df.enhance import enhance, init_df, load_audio, save_audio  # type: ignore

            model, df_state, _ = init_df()
            audio, _ = load_audio(str(raw_48k), sr=df_state.sr())
            enhanced = enhance(model, df_state, audio)
            save_audio(str(enh_48k), enhanced, df_state.sr())
            extract_normalized_16k_wav(str(enh_48k), dst_16k_wav)
            return "DeepFilterNet GPU-Sprachfilter"
        except Exception:
            pass
        finally:
            for tmp in (raw_48k, enh_48k):
                if tmp.exists():
                    try:
                        tmp.unlink()
                    except OSError:
                        pass

    if len(mix_stream_indices) == 1:
        extract_normalized_16k_wav(
            source_video,
            dst_16k_wav,
            stream_index=mix_stream_indices[0],
            speech_denoise_filter=True,
        )
    else:
        raw_combined = workdir / "raw_turbo_combined.wav"
        try:
            extract_mix_input_wav(source_video, mix_stream_indices, raw_combined, sample_rate=16000)
            extract_normalized_16k_wav(str(raw_combined), dst_16k_wav, speech_denoise_filter=True)
        finally:
            if raw_combined.exists():
                raw_combined.unlink()
    return "FFmpeg Turbo-Sprachfilter (Bandpass + FFT-Denoise)"


def compute_file_fingerprint(video_path: str) -> Dict[str, Any]:
    p = Path(video_path)
    st = p.stat()
    return {
        "path": str(p.resolve()),
        "size": int(st.st_size),
        "mtimeNs": int(st.st_mtime_ns),
    }


def build_hash_key(payload: Any) -> str:
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


def speaker_label_for_track(cfg: Dict[str, Any], tr: Dict[str, Any]) -> str:
    t_idx = int(tr["index"])
    return (
        (cfg.get("trackSpeakerNames") or {}).get(str(t_idx))
        or tr.get("speakerName")
        or tr.get("title")
        or f"Spur {t_idx + 1}"
    )


def run(state_path: Path, workdir: Path) -> None:
    configure_utf8_stdio()
    t0 = time.time()
    state = read_json(state_path)
    cfg = state.get("analysisConfig", {})
    tracks = state.get("audioTracks", [])
    track_by_idx: Dict[int, dict] = {int(t["index"]): t for t in tracks}

    voice_indices = [int(i) for i in (cfg.get("selectedVoiceTrackIndices") or []) if int(i) in track_by_idx]
    if not voice_indices:
        fallback_idx = cfg.get("selectedAudioTrackIndex")
        if fallback_idx is not None and int(fallback_idx) in track_by_idx:
            voice_indices = [int(fallback_idx)]
        elif tracks:
            voice_indices = [int(tracks[0]["index"])]

    source_video = state["sourceVideoPath"]
    wav_16k = workdir / "analysis_vocals_16k.wav"
    vocals_preview = workdir / "vocals_preview.m4a"
    tracks_meta_path = workdir / "voice_tracks_manifest.json"
    cache_meta_path = workdir / "vocal_cache_meta.json"
    models_cache_dir = workdir.parent / "_models"
    models_cache_dir.mkdir(parents=True, exist_ok=True)

    selected_tracks = [track_by_idx[i] for i in voice_indices]
    isolation_map = cfg.get("trackNeedsVocalIsolation") or {}
    isolation_mode = str(cfg.get("vocalIsolationMode") or "mdx_fast").strip()
    if isolation_mode not in ("mdx_fast", "mdx_hq", "turbo_filter"):
        isolation_mode = "mdx_fast"

    def track_needs_isolation(tr: dict) -> bool:
        key = str(tr["index"])
        if key in isolation_map:
            return bool(isolation_map[key])
        # Never silently skip MDX-Net unless the track was explicitly marked as pure mic without game audio
        return True

    per_track_iso: List[Tuple[dict, bool]] = [(tr, track_needs_isolation(tr)) for tr in selected_tracks]
    mix_tracks = [tr for tr, need in per_track_iso if need]
    clean_tracks = [tr for tr, need in per_track_iso if not need]

    video_fp = compute_file_fingerprint(source_video)
    full_cache_payload = {
        "schema": CACHE_SCHEMA_VERSION,
        "video": video_fp,
        "mode": isolation_mode if mix_tracks else "none",
        "tracks": [
            {
                "index": int(tr["index"]),
                "streamIndex": int(tr["streamIndex"]),
                "needIso": bool(need),
            }
            for tr, need in per_track_iso
        ],
    }
    full_cache_key = build_hash_key(full_cache_payload)
    mix_cache_key = (
        build_hash_key(
            {
                "schema": CACHE_SCHEMA_VERSION,
                "video": video_fp,
                "mode": isolation_mode,
                "mixStreams": sorted(int(tr["streamIndex"]) for tr in mix_tracks),
            }
        )
        if mix_tracks
        else ""
    )

    # 1. Strict Project Cache Check (%LOCALAPPDATA%\Tafelcut\cache\<project_id>\)
    prev_cache: Dict[str, Any] = {}
    if cache_meta_path.exists():
        try:
            prev_cache = read_json(cache_meta_path)
        except Exception:
            prev_cache = {}

    if (
        prev_cache.get("fullCacheKey") == full_cache_key
        and wav_16k.exists()
        and wav_16k.stat().st_size > 1024
        and vocals_preview.exists()
        and vocals_preview.stat().st_size > 512
        and tracks_meta_path.exists()
    ):
        try:
            cached_manifest = read_json(tracks_meta_path)
            manifest_wavs_ok = isinstance(cached_manifest, list) and all(
                Path(str(item.get("wavPath", ""))).exists() for item in cached_manifest
            )
        except Exception:
            cached_manifest = []
            manifest_wavs_ok = False

        if manifest_wavs_ok:
            # Refresh speaker labels in manifest in case the user renamed a speaker
            for item in cached_manifest:
                if item.get("combinedMix"):
                    item["speaker"] = " / ".join(speaker_label_for_track(cfg, tr) for tr in mix_tracks)
                else:
                    t_idx = int(item.get("trackIndex", -1))
                    if t_idx in track_by_idx:
                        item["speaker"] = speaker_label_for_track(cfg, track_by_idx[t_idx])
            write_json_atomic(tracks_meta_path, cached_manifest)

            state["isolatedVocalsPath"] = str(vocals_preview)
            waveform = state.setdefault("waveform", {})
            target_hz = float(waveform.get("sampleRateHz") or 50.0)
            cached_peaks = prev_cache.get("isolatedVocalsPeaks")
            if isinstance(cached_peaks, list) and len(cached_peaks) > 0:
                waveform["isolatedVocalsPeaks"] = cached_peaks
            else:
                waveform["isolatedVocalsPeaks"] = wav_to_peaks(wav_16k, target_hz=target_hz)
            write_json_atomic(state_path, state)

            emit_progress(
                2,
                6,
                "Stimmen aus Projekt-Cache geladen",
                33,
                "Bereits isolierte Stimmenspur wiederverwendet.",
                stage_percent=100,
                eta_sec=0,
                vram_hint_mb=0,
                diary_entry="Isolierte Stimmenspur liegt bereits im Projekt-Cache – ich verwende sie sofort wieder, ohne MDX-Net erneut auszuführen.",
                diary_kind="success",
            )
            return

    manifest: List[dict] = []
    per_track_wavs: List[Path] = []
    keep_wav_names = set()

    # 2. Process all game-audio mix tracks in ONE single combined pass (never redundant per track!)
    if mix_tracks:
        mix_stream_indices = [int(tr["streamIndex"]) for tr in mix_tracks]
        mix_out_wav = workdir / f"voice_mix_isolated_{mix_cache_key}.wav"
        keep_wav_names.add(mix_out_wav.name)

        # Sub-cache check: reuse isolated mix stem even if clean mic tracks were added/removed
        if (
            prev_cache.get("mixCacheKey") == mix_cache_key
            and mix_out_wav.exists()
            and mix_out_wav.stat().st_size > 1024
        ):
            emit_progress(
                2,
                6,
                "Mix-Isolation aus Cache geladen",
                25,
                "Isolierte Mix-Spur aus Cache übernommen…",
                stage_percent=55,
                vram_hint_mb=0,
                diary_entry="Die aufwendige Game-Audio-Trennung lag noch im Projekt-Cache – ich übernehme sie direkt.",
                diary_kind="success",
            )
        elif isolation_mode == "turbo_filter":
            emit_progress(
                2,
                6,
                "Turbo-Sprachfilter",
                20,
                "Filtere Sprache im Turbo-Modus…",
                stage_percent=20,
                vram_hint_mb=400,
                diary_entry="Turbo-Sprachfilter aktiv – ich dämpfe den Hintergrund rasant ohne schweres MDX-Modell.",
                diary_kind="info",
            )
            method_used = run_turbo_speech_filter(source_video, mix_stream_indices, mix_out_wav, workdir)
            emit_progress(
                2,
                6,
                "Turbo-Sprachfilter",
                27,
                f"{method_used} abgeschlossen.",
                stage_percent=65,
                vram_hint_mb=0,
                diary_entry=f"Sprachfilterung abgeschlossen ({method_used}).",
                diary_kind="success",
            )
        else:
            # Preload CUDA/cuDNN DLLs from torch/lib BEFORE importing onnxruntime or audio_separator
            torch_cuda, gpu_name, vram_mb = preload_cuda_dlls_for_onnx()

            if len(mix_tracks) >= 2:
                emit_progress(
                    2,
                    6,
                    "Mix-Spuren bündeln",
                    19,
                    f"Bündele {len(mix_tracks)} Mix-Spuren für einfachen Durchlauf…",
                    stage_percent=12,
                    diary_entry=(
                        f"{len(mix_tracks)} Spuren sind mit Game-Audio markiert – ich fasse sie vorab zusammen, "
                        "damit die Vocal-Isolation nur ein einziges Mal laufen muss."
                    ),
                    diary_kind="info",
                )

            if importlib.util.find_spec("audio_separator") is None:
                emit_progress(
                    2,
                    6,
                    "Stimmen vorbereiten",
                    22,
                    "audio-separator fehlt – nutze FFmpeg-Sprachfilter…",
                    stage_percent=25,
                    diary_entry="Vocal-Isolation (audio-separator) ist nicht installiert – ich nutze stattdessen den schnellen FFmpeg-Sprachfilter.",
                    diary_kind="warning",
                )
                run_turbo_speech_filter(source_video, mix_stream_indices, mix_out_wav, workdir)
            else:
                # Whisper-optimized MDX-Net parameters:
                # Keep segment_size=256 so it matches MDX-Net dim_t and stays on native ONNX CUDA
                # (segment_size != dim_t forces slow onnx2torch conversion!).
                is_12gb_plus = bool(vram_mb and vram_mb >= 11000)
                overlap_val = 0.05 if isolation_mode == "mdx_fast" else 0.08
                seg_size = 256
                if torch_cuda:
                    batch_sz = 8 if (is_12gb_plus and isolation_mode == "mdx_fast") else 4
                else:
                    batch_sz = 1

                fast_mdx_params = {
                    "hop_length": 1024,
                    "segment_size": seg_size,
                    "overlap": overlap_val,
                    "batch_size": batch_sz,
                    "enable_denoise": False,
                }
                preferred_model = MDX_MODEL_FAST if isolation_mode == "mdx_fast" else MDX_MODEL_HQ
                model_label = "MDX-Net Light" if preferred_model == MDX_MODEL_FAST else "MDX-Net HQ"

                separator = create_optimized_separator(
                    workdir=workdir,
                    models_dir=models_cache_dir,
                    mdx_params=fast_mdx_params,
                    use_autocast=True,
                )
                try:
                    separator.load_model(model_filename=preferred_model)
                except Exception:
                    if preferred_model != MDX_MODEL_HQ:
                        preferred_model = MDX_MODEL_HQ
                        model_label = "MDX-Net HQ (Fallback)"
                        separator.load_model(model_filename=preferred_model)
                    else:
                        raise

                cuda_active, cuda_detail = inspect_active_onnx_cuda(separator)
                if cuda_active:
                    gpu_desc = f"{gpu_name} ({vram_mb} MB)" if gpu_name and vram_mb else (gpu_name or "NVIDIA CUDA")
                    emit_progress(
                        2,
                        6,
                        f"Stimmen isolieren ({model_label} · CUDA)",
                        21,
                        f"GPU aktiv ({gpu_desc}) · Batch {batch_sz}, Overlap {overlap_val}…",
                        stage_percent=22,
                        vram_hint_mb=3100 if batch_sz >= 6 else 2400,
                        diary_entry=(
                            f"Vocal-Isolation läuft auf GPU (CUDA · {gpu_desc}) mit {model_label} "
                            f"(Batch {batch_sz}, Segment {seg_size}, Overlap {overlap_val})."
                        ),
                        diary_kind="success",
                    )
                else:
                    emit_progress(
                        2,
                        6,
                        f"Stimmen isolieren ({model_label} · CPU)",
                        21,
                        f"CPU-Fallback aktiv ({cuda_detail})…",
                        stage_percent=22,
                        vram_hint_mb=0,
                        diary_entry=(
                            f"Warnung: Vocal-Isolation läuft auf CPU-Fallback ({cuda_detail}) – "
                            "für maximale Geschwindigkeit im System-Check onnxruntime-gpu prüfen oder Turbo-Sprachfilter wählen."
                        ),
                        diary_kind="warning",
                    )

                chunk_dir = workdir / "_mdx_chunks"
                iso_chunks: List[Path] = []
                t_sep = time.time()

                try:
                    emit_progress(
                        2,
                        6,
                        f"Stimmen isolieren ({model_label})",
                        21,
                        f"Teile Audio in {MDX_CHUNK_SEC // 60}-Minuten-Blöcke (RAM-schonend)…",
                        stage_percent=23,
                        vram_hint_mb=0,
                    )
                    input_chunks = extract_mix_chunks(
                        source_video,
                        mix_stream_indices,
                        chunk_dir,
                        chunk_sec=MDX_CHUNK_SEC,
                        sample_rate=44100,
                    )
                    total_chunks = len(input_chunks)
                    if total_chunks == 0:
                        raise RuntimeError("FFmpeg konnte keine Audio-Chunks für MDX-Net erzeugen.")

                    if total_chunks > 1:
                        emit_progress(
                            2,
                            6,
                            f"Stimmen isolieren ({model_label})",
                            22,
                            f"Isoliere {total_chunks} Blöcke à {MDX_CHUNK_SEC // 60} Min. (RAM < 2 GB)…",
                            stage_percent=25,
                            diary_entry=(
                                f"Lange Aufnahme erkannt – ich verarbeite das Audio in {total_chunks} "
                                f"handlichen {MDX_CHUNK_SEC // 60}-Minuten-Blöcken, damit der Arbeitsspeicher konstant niedrig bleibt."
                            ),
                            diary_kind="info",
                        )

                    for c_idx, chunk_wav in enumerate(input_chunks):
                        out_files: List[str] = []
                        try:
                            try:
                                out_files = separator.separate(str(chunk_wav))
                            except RuntimeError as oom_exc:
                                if "memory" in str(oom_exc).lower() or "cuda" in str(oom_exc).lower():
                                    safe_params = {
                                        "hop_length": 1024,
                                        "segment_size": 256,
                                        "overlap": overlap_val,
                                        "batch_size": 1,
                                        "enable_denoise": False,
                                    }
                                    separator = create_optimized_separator(
                                        workdir=workdir,
                                        models_dir=models_cache_dir,
                                        mdx_params=safe_params,
                                        use_autocast=True,
                                    )
                                    separator.load_model(model_filename=preferred_model)
                                    out_files = separator.separate(str(chunk_wav))
                                else:
                                    raise
                        finally:
                            # Immediately delete input chunk from disk once separated
                            if chunk_wav.exists():
                                try:
                                    chunk_wav.unlink()
                                except OSError:
                                    pass

                        if not out_files:
                            raise RuntimeError(
                                f"MDX-Net hat für Block {c_idx + 1}/{total_chunks} keine Ausgabedatei erzeugt."
                            )
                        chosen = next((f for f in out_files if "vocal" in str(f).lower()), out_files[0])
                        vocals_file = workdir / chosen if not Path(chosen).is_absolute() else Path(chosen)
                        iso_chunk_wav = chunk_dir / f"iso_chunk_{c_idx:04d}.wav"
                        try:
                            downsample_to_16k_mono(str(vocals_file), iso_chunk_wav)
                            iso_chunks.append(iso_chunk_wav)
                        finally:
                            for produced in out_files:
                                pf = workdir / produced if not Path(produced).is_absolute() else Path(produced)
                                if pf.exists():
                                    try:
                                        pf.unlink()
                                    except OSError:
                                        pass

                        # Explicitly free RAM & CUDA cache after every single chunk
                        del out_files
                        gc.collect()
                        if torch_cuda:
                            try:
                                import torch

                                torch.cuda.empty_cache()
                            except Exception:
                                pass

                        done_count = c_idx + 1
                        elapsed_sep = max(0.1, time.time() - t_sep)
                        eta_sep = (
                            int(elapsed_sep * ((total_chunks - done_count) / done_count))
                            if done_count < total_chunks
                            else 0
                        )
                        frac_chunks = done_count / total_chunks
                        emit_progress(
                            2,
                            6,
                            f"Stimmen isolieren ({model_label})",
                            22 + int(frac_chunks * 6),
                            f"Block {done_count}/{total_chunks} isoliert…",
                            stage_percent=25 + int(frac_chunks * 42),
                            eta_sec=eta_sep,
                            vram_hint_mb=2400 if cuda_active else 0,
                        )

                    emit_progress(
                        2,
                        6,
                        f"Stimmen zusammenfügen ({model_label})",
                        28,
                        f"Füge {len(iso_chunks)} isolierte Blöcke zusammen & normalisiere…",
                        stage_percent=68,
                        vram_hint_mb=0,
                    )
                    concat_and_loudnorm_chunks(iso_chunks, mix_out_wav, workdir)
                finally:
                    # Clean up all temporary chunk files
                    for p in list(chunk_dir.glob("*.wav")) if chunk_dir.exists() else []:
                        try:
                            p.unlink()
                        except OSError:
                            pass
                    if chunk_dir.exists():
                        try:
                            chunk_dir.rmdir()
                        except OSError:
                            pass
                    gc.collect()

                sep_dur = time.time() - t_sep
                emit_progress(
                    2,
                    6,
                    f"Stimmen isolieren ({model_label})",
                    29,
                    f"Vocal-Isolation fertig in {sep_dur:.1f}s.",
                    stage_percent=72,
                    vram_hint_mb=0,
                    diary_entry=f"Stimmen erfolgreich vom Spielsound getrennt ({sep_dur:.1f}s mit {model_label}, RAM-schonend in Blöcken).",
                    diary_kind="success",
                )

        per_track_wavs.append(mix_out_wav)
        if len(mix_tracks) == 1:
            tr0 = mix_tracks[0]
            manifest.append(
                {
                    "trackIndex": int(tr0["index"]),
                    "speaker": speaker_label_for_track(cfg, tr0),
                    "wavPath": str(mix_out_wav),
                    "isolated": True,
                    "combinedMix": False,
                }
            )
        else:
            manifest.append(
                {
                    "trackIndex": int(mix_tracks[0]["index"]),
                    "speaker": " / ".join(speaker_label_for_track(cfg, tr) for tr in mix_tracks),
                    "wavPath": str(mix_out_wav),
                    "isolated": True,
                    "combinedMix": True,
                }
            )
    else:
        emit_progress(
            2,
            6,
            "Stimmen normalisieren",
            20,
            f"Normalisiere {len(clean_tracks)} reine Sprachspur(en) auf -16 LUFS…",
            stage_percent=18,
            vram_hint_mb=0,
            diary_entry="Alle gewählten Spuren sind als reines Mikrofon markiert – die Vocal-Isolation überspringe ich.",
            diary_kind="success",
        )

    # 3. Normalize pure microphone tracks directly (fast FFmpeg pass, preserves individual speaker WAVs)
    for pos, tr in enumerate(clean_tracks):
        t_idx = int(tr["index"])
        stream_idx = int(tr["streamIndex"])
        out_wav = workdir / f"voice_track_{t_idx}.wav"
        keep_wav_names.add(out_wav.name)
        pct_stage = int(72 + ((pos + 1) / max(1, len(clean_tracks))) * 16)
        emit_progress(
            2,
            6,
            "Stimmen normalisieren",
            28 + int(((pos + 1) / max(1, len(clean_tracks))) * 3),
            f"Gleiche Lautstärke von Mikrofonspur {t_idx + 1} an…",
            stage_percent=pct_stage,
            vram_hint_mb=0,
        )
        extract_normalized_16k_wav(source_video, out_wav, stream_index=stream_idx)
        per_track_wavs.append(out_wav)
        manifest.append(
            {
                "trackIndex": t_idx,
                "speaker": speaker_label_for_track(cfg, tr),
                "wavPath": str(out_wav),
                "isolated": False,
                "combinedMix": False,
            }
        )

    # Clean up obsolete per-track / mix cache wavs in workdir
    for old_wav in list(workdir.glob("voice_track_*.wav")) + list(workdir.glob("voice_mix_isolated_*.wav")):
        if old_wav.name not in keep_wav_names:
            try:
                old_wav.unlink()
            except OSError:
                pass

    # 4. Merge into analysis_vocals_16k.wav & preview
    if len(per_track_wavs) == 1:
        if wav_16k.exists():
            wav_16k.unlink()
        subprocess.run(
            ["ffmpeg", "-y", "-v", "error", "-i", str(per_track_wavs[0]), "-c:a", "copy", str(wav_16k)],
            check=True,
        )
    elif len(per_track_wavs) > 1:
        cmd = ["ffmpeg", "-y", "-v", "error"]
        for pw in per_track_wavs:
            cmd.extend(["-i", str(pw)])
        inputs = "".join(f"[{i}:a]" for i in range(len(per_track_wavs)))
        filter_str = f"{inputs}amix=inputs={len(per_track_wavs)}:duration=longest:normalize=0,alimiter=limit=0.95[outa]"
        cmd.extend(
            ["-filter_complex", filter_str, "-map", "[outa]", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", str(wav_16k)]
        )
        subprocess.run(cmd, check=True)

    subprocess.run(
        ["ffmpeg", "-y", "-v", "error", "-i", str(wav_16k), "-c:a", "aac", "-b:a", "128k", str(vocals_preview)],
        check=True,
    )
    write_json_atomic(tracks_meta_path, manifest)

    waveform = state.setdefault("waveform", {})
    peaks = wav_to_peaks(wav_16k, target_hz=float(waveform.get("sampleRateHz") or 50.0))
    waveform["isolatedVocalsPeaks"] = peaks
    state["isolatedVocalsPath"] = str(vocals_preview)
    write_json_atomic(state_path, state)

    # Persist cache metadata in %LOCALAPPDATA%\Tafelcut\cache\<project_id>\vocal_cache_meta.json
    write_json_atomic(
        cache_meta_path,
        {
            "schema": CACHE_SCHEMA_VERSION,
            "fullCacheKey": full_cache_key,
            "mixCacheKey": mix_cache_key,
            "vocalIsolationMode": isolation_mode,
            "isolatedVocalsPeaks": peaks,
            "updatedAtEpoch": time.time(),
        },
    )

    total_dur = time.time() - t0
    emit_progress(
        2,
        6,
        "Stimmen vorbereiten & angleichen",
        33,
        f"Stimmen-Spur bereit ({total_dur:.1f}s).",
        stage_percent=100,
        eta_sec=0,
        vram_hint_mb=0,
        diary_entry="Alle Stimmen wurden auf eine einheitliche Lautstärke (-16 LUFS) gebracht und im Projekt-Cache gesichert.",
        diary_kind="success",
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", required=True)
    p.add_argument("--workdir", required=True)
    args = p.parse_args()
    run(Path(args.state), Path(args.workdir))
