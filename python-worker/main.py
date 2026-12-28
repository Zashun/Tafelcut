from __future__ import annotations

import argparse
import importlib.util
import json
import os
import subprocess
import sys
import threading
import traceback
from pathlib import Path
from typing import List

WORKER_ROOT = Path(__file__).resolve().parent
if str(WORKER_ROOT) not in sys.path:
    sys.path.insert(0, str(WORKER_ROOT))

from models import (  # noqa: E402
    configure_utf8_stdio,
    emit_progress,
    read_json,
    unload_ollama_model,
    write_json_atomic,
)

REQUIRED_MODULES = [
    ("numpy", "numpy"),
    ("requests", "requests"),
    ("cv2", "opencv-python-headless"),
    ("faster_whisper", "faster-whisper"),
    ("torch", "torch"),
    ("silero_vad", "silero-vad"),
    ("audio_separator", "audio-separator"),
]


def check_environment() -> int:
    missing: List[str] = []
    for mod_name, pkg_name in REQUIRED_MODULES:
        if importlib.util.find_spec(mod_name) is None:
            missing.append(pkg_name)

    cuda_onnx_ok = True
    cuda_torch_ok = True
    if not missing:
        has_nvidia_gpu = False
        try:
            nv = subprocess.run(
                ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
                capture_output=True,
                text=True,
                timeout=3,
            )
            has_nvidia_gpu = nv.returncode == 0 and bool(nv.stdout.strip())
        except Exception:
            has_nvidia_gpu = False

        try:
            import torch

            if has_nvidia_gpu and not torch.cuda.is_available():
                cuda_torch_ok = False
                missing.append(f"torch+cuda (aktuell installiert: {torch.__version__})")

            if has_nvidia_gpu or torch.cuda.is_available():
                import onnxruntime as ort

                if "CUDAExecutionProvider" not in ort.get_available_providers():
                    cuda_onnx_ok = False
                    missing.append("onnxruntime-gpu (CUDA-Provider fehlt)")
        except Exception:
            pass

    print(
        json.dumps(
            {
                "ready": len(missing) == 0 and cuda_onnx_ok and cuda_torch_ok,
                "missing": missing,
                "cudaTorch": cuda_torch_ok,
                "cudaOnnx": cuda_onnx_ok,
                "python": sys.executable,
            },
            ensure_ascii=False,
        ),
        flush=True,
    )
    return 0


def run_stage_subprocess(module_name: str, args: List[str], total_stages: int = 5) -> None:
    """Runs a pipeline stage in an isolated subprocess so 100% of VRAM is freed on exit."""
    env = os.environ.copy()
    env["PYTHONUTF8"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    env["PYTHONUNBUFFERED"] = "1"
    env["TAFELCUT_TOTAL_STAGES"] = str(total_stages)
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = (
        f"{WORKER_ROOT}{os.pathsep}{existing_pp}" if existing_pp else str(WORKER_ROOT)
    )

    cmd = [sys.executable, "-m", module_name, *args]
    popen_kwargs: dict = {
        "cwd": str(WORKER_ROOT),
        "env": env,
        "stdout": subprocess.PIPE,
        "stderr": subprocess.PIPE,
        "text": True,
        "encoding": "utf-8",
        "errors": "replace",
    }
    if os.name == "nt":
        popen_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        si = subprocess.STARTUPINFO()
        si.dwFlags |= getattr(subprocess, "STARTF_USESHOWWINDOW", 1)
        si.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
        popen_kwargs["startupinfo"] = si
    proc = subprocess.Popen(cmd, **popen_kwargs)

    stderr_lines: List[str] = []

    def _drain_stderr() -> None:
        if proc.stderr is None:
            return
        for err_line in proc.stderr:
            stderr_lines.append(err_line.rstrip("\r\n"))

    err_thread = threading.Thread(target=_drain_stderr, daemon=True)
    err_thread.start()

    assert proc.stdout is not None
    for line in proc.stdout:
        stripped = line.strip()
        if stripped:
            print(stripped, flush=True)

    code = proc.wait()
    err_thread.join(timeout=5)
    stderr_text = "\n".join(stderr_lines).strip()

    if code != 0:
        tail = "\n".join(stderr_lines[-15:]).strip()
        detail = tail or stderr_text or f"Prozess ohne stderr beendet (Exit {code})"
        print(
            f"[Tafelcut Worker] Stufe {module_name} fehlgeschlagen (Exit {code}):\n{detail}",
            file=sys.stderr,
            flush=True,
        )
        raise RuntimeError(f"Stufe {module_name} fehlgeschlagen (Exit {code}):\n{detail}")


def run_analyze(project_json: str, workdir: str) -> int:
    work = Path(workdir)
    work.mkdir(parents=True, exist_ok=True)
    state_path = work / "pipeline_state.json"

    project = read_json(project_json)
    write_json_atomic(state_path, project)

    enabled_cfg = (project.get("analysisConfig") or {}).get("enabledStages") or {}
    has_existing_transcript = bool(project.get("transcript")) and float(project.get("durationSec") or 0) > 0
    is_recut_only = (
        enabled_cfg.get("vocalSeparation", True) is False
        and enabled_cfg.get("transcription", True) is False
        and has_existing_transcript
    )

    stages = [
        ("stages.stage1_inspect_proxy", "Aufnahme prüfen", 1, "skip_recut", "Ich schaue mir kurz die Aufnahme und ihre Audiospuren an…"),
        ("stages.stage2_vocal_sep", "Stimmen vorbereiten & angleichen", 2, "vocalSeparation", "Ich bereite die gewählten Sprachspuren vor und gleiche die Lautstärke an…"),
        ("stages.stage3_vad_whisper", "Sprache erkennen & transkribieren", 3, "transcription", "Ich höre mir die Stimmen an und schreibe alles wortgenau mit…"),
        ("stages.stage4_text_llm", "Kontext & Schnitt-Stellen prüfen", 4, "textContext", "Ich erstelle erst ein Spiel-Briefing und prüfe dann Satz für Satz den Kontext…"),
        ("stages.stage5_visual_check", "Szenen im Bild prüfen", 5, "visualCheck", "Ich werfe einen kurzen Blick auf unklare Stellen (InGame vs. RL)…"),
    ]
    total_stages = len(stages)

    try:
        for mod, title, idx, flag_key, diary in stages:
            skip = False
            skip_msg = f"Übersprungen (abgewählt): {title}"
            skip_diary = f"Schritt „{title}“ wie gewünscht übersprungen."
            if flag_key == "skip_recut":
                if is_recut_only:
                    skip = True
                    skip_msg = "Direkt-Neuschnitt aktiv (Metadaten & Transkript vorhanden)."
                    skip_diary = "Neu schneiden: Ich nutze direkt das vorhandene Transkript und überspringe Aufnahme-Check, Isolation und Whisper."
            elif flag_key is not None and enabled_cfg.get(flag_key, True) is False:
                skip = True

            if skip:
                emit_progress(
                    idx,
                    total_stages,
                    title,
                    int((idx / total_stages) * 100),
                    skip_msg,
                    stage_percent=100,
                    diary_entry=skip_diary,
                    diary_kind="info",
                )
                continue
            emit_progress(
                idx,
                total_stages,
                title,
                int(((idx - 1) / total_stages) * 100),
                f"Starte: {title}…",
                stage_percent=0,
                diary_entry=diary,
                diary_kind="info",
            )
            run_stage_subprocess(mod, ["--state", str(state_path), "--workdir", str(work)], total_stages=total_stages)

        final_state = read_json(state_path)
        cuts_count = len(final_state.get("cuts", []))
        active_count = sum(1 for c in final_state.get("cuts", []) if c.get("enabled", True))
        emit_progress(
            total_stages,
            total_stages,
            "Fertig",
            100,
            f"Fertig! {active_count} aktive Schnitte ({cuts_count} Kandidaten für Presets).",
            stage_percent=100,
            eta_sec=0,
            status="completed",
            vram_hint_mb=0,
            diary_entry=(
                f"Fertig! {active_count} Schnitte sind aktiv ({cuts_count} Kandidaten insgesamt). "
                "Du kannst jetzt sofort zwischen Sanft, Ausgewogen und Straff umschalten."
            ),
            diary_kind="success",
            result_payload={
                "audioTracks": final_state.get("audioTracks", []),
                "proxyVideoPath": final_state.get("proxyVideoPath"),
                "isolatedVocalsPath": final_state.get("isolatedVocalsPath"),
                "durationSec": final_state.get("durationSec"),
                "fps": final_state.get("fps"),
                "width": final_state.get("width"),
                "height": final_state.get("height"),
                "videoBitrateKbps": final_state.get("videoBitrateKbps"),
                "waveform": final_state.get("waveform"),
                "transcript": final_state.get("transcript", []),
                "cuts": final_state.get("cuts", []),
                "episodeSplits": final_state.get("episodeSplits", []),
                "analysisConfig": final_state.get("analysisConfig"),
            },
        )
        return 0
    except Exception as exc:
        err_msg = str(exc) or traceback.format_exc()
        print(err_msg, file=sys.stderr, flush=True)
        emit_progress(
            1,
            len(stages),
            "Fehler",
            0,
            err_msg,
            status="error",
            diary_entry="Oh, da ist etwas schiefgegangen – die Details stehen oben im roten Banner.",
            diary_kind="warning",
        )
        return 1
    finally:
        models_cfg = project.get("analysisConfig", {}).get("models", {})
        for m in {models_cfg.get("textModel", "qwen3.5:4b"), models_cfg.get("visionModel", "qwen3.5:4b")}:
            if m:
                unload_ollama_model(m)


def run_split_episodes(
    project_json: str,
    output_json: str,
    split_mode: str,
    desired_count: int,
    target_min: int,
    tolerance_min: int,
) -> int:
    work = Path(project_json).parent
    state_path = work / "split_state.json"
    project = read_json(project_json)
    exp = project.setdefault("exportConfig", {})
    exp["episodeSplitMode"] = split_mode
    exp["desiredEpisodeCount"] = desired_count
    exp["targetEpisodeMin"] = target_min
    exp["episodeToleranceMin"] = tolerance_min
    write_json_atomic(state_path, project)

    run_stage_subprocess(
        "stages.stage6_episode_split",
        ["--state", str(state_path), "--workdir", str(work)],
    )
    updated = read_json(state_path)
    write_json_atomic(output_json, updated.get("episodeSplits", []))
    return 0


def run_inspect_tracks(project_json: str, output_json: str) -> int:
    run_stage_subprocess(
        "stages.stage0_inspect_tracks",
        ["--project-json", project_json, "--output-json", output_json],
    )
    return 0


def run_find_highlights(project_json: str, output_json: str, workdir: str, max_duration: int) -> int:
    run_stage_subprocess(
        "stages.stage7_highlights",
        [
            "--project-json",
            project_json,
            "--output-json",
            output_json,
            "--workdir",
            workdir,
            "--max-duration",
            str(max(15, max_duration)),
        ],
    )
    return 0


def main() -> int:
    configure_utf8_stdio()
    parser = argparse.ArgumentParser(description="Tafelcut v2 Python Analysis Worker")
    parser.add_argument(
        "--mode",
        required=True,
        choices=["analyze", "split-episodes", "inspect-tracks", "find-highlights", "check-env"],
    )
    parser.add_argument("--project-json")
    parser.add_argument("--workdir")
    parser.add_argument("--output-json")
    parser.add_argument("--split-mode", default="by_count", choices=["by_count", "by_duration"])
    parser.add_argument("--desired-count", type=int, default=2)
    parser.add_argument("--target-min", type=int, default=30)
    parser.add_argument("--tolerance-min", type=int, default=5)
    parser.add_argument("--max-duration", type=int, default=60)
    args = parser.parse_args()

    try:
        if args.mode == "check-env":
            return check_environment()
        if args.mode == "inspect-tracks":
            if not args.project_json or not args.output_json:
                raise ValueError("--project-json und --output-json erforderlich")
            return run_inspect_tracks(args.project_json, args.output_json)
        if args.mode == "find-highlights":
            if not args.project_json or not args.output_json:
                raise ValueError("--project-json und --output-json erforderlich")
            work_val = args.workdir or str(Path(args.project_json).parent)
            return run_find_highlights(args.project_json, args.output_json, work_val, args.max_duration)
        if args.mode == "analyze":
            if not args.project_json or not args.workdir:
                raise ValueError("--project-json und --workdir erforderlich")
            return run_analyze(args.project_json, args.workdir)
        if args.mode == "split-episodes":
            if not args.project_json or not args.output_json:
                raise ValueError("--project-json und --output-json erforderlich")
            return run_split_episodes(
                args.project_json,
                args.output_json,
                args.split_mode,
                args.desired_count,
                args.target_min,
                args.tolerance_min,
            )
    except Exception:
        traceback.print_exc(file=sys.stderr)
        return 1
    return 1


if __name__ == "__main__":
    sys.exit(main())
