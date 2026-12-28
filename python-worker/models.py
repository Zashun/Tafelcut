from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, Optional

OLLAMA_BASE = os.environ.get("TAFELCUT_OLLAMA_URL", "http://localhost:11434")
_SUBPROCESS_PATCHED = False


def _patch_windows_no_window_subprocess() -> None:
    """
    On Windows GUI builds, every child subprocess (ffmpeg, ffprobe, stage workers,
    and third-party calls inside audio-separator) would flash a blank console window
    unless CREATE_NO_WINDOW is set. Patch subprocess.Popen once per process.
    """
    global _SUBPROCESS_PATCHED
    if _SUBPROCESS_PATCHED or os.name != "nt":
        return
    create_no_window = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    orig_popen = subprocess.Popen

    class _HiddenPopen(orig_popen):  # type: ignore[misc]
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            flags = int(kwargs.get("creationflags") or 0)
            kwargs["creationflags"] = flags | create_no_window
            if kwargs.get("startupinfo") is None and hasattr(subprocess, "STARTUPINFO"):
                si = subprocess.STARTUPINFO()
                si.dwFlags |= getattr(subprocess, "STARTF_USESHOWWINDOW", 1)
                si.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
                kwargs["startupinfo"] = si
            super().__init__(*args, **kwargs)

    subprocess.Popen = _HiddenPopen  # type: ignore[misc]
    _SUBPROCESS_PATCHED = True


# Apply immediately on import so even `--mode check-env` never flashes a CMD window on Windows.
_patch_windows_no_window_subprocess()


def configure_utf8_stdio() -> None:
    """Ensure Windows piped stdout/stderr never crash with cp1252 UnicodeEncodeError,
    and suppress blank Windows console windows for all child subprocesses."""
    _patch_windows_no_window_subprocess()
    for stream in (sys.stdout, sys.stderr):
        try:
            if hasattr(stream, "reconfigure"):
                stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass


def format_mmss(sec: float) -> str:
    total = max(0, int(round(sec)))
    h = total // 3600
    m = (total % 3600) // 60
    s = total % 60
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def emit_progress(
    stage: int,
    total_stages: int,
    stage_name: str,
    percent: int,
    message: str,
    status: str = "running",
    vram_hint_mb: Optional[int] = None,
    result_payload: Optional[Dict[str, Any]] = None,
    stage_percent: Optional[int] = None,
    eta_sec: Optional[int] = None,
    total_eta_sec: Optional[int] = None,
    diary_entry: Optional[str] = None,
    diary_kind: Optional[str] = None,
) -> None:
    env_total = os.environ.get("TAFELCUT_TOTAL_STAGES")
    effective_total = total_stages
    if env_total and total_stages > 1:
        try:
            effective_total = max(1, int(env_total))
        except ValueError:
            effective_total = total_stages
    payload: Dict[str, Any] = {
        "stage": stage,
        "totalStages": effective_total,
        "stageName": stage_name,
        "percent": max(0, min(100, int(percent))),
        "message": message,
        "status": status,
    }
    if stage_percent is not None:
        payload["stagePercent"] = max(0, min(100, int(stage_percent)))
    if eta_sec is not None:
        payload["etaSec"] = max(0, int(eta_sec))
    if total_eta_sec is not None:
        payload["totalEtaSec"] = max(0, int(total_eta_sec))
    if diary_entry is not None:
        payload["diaryEntry"] = diary_entry
        payload["diaryKind"] = diary_kind or "info"
    if vram_hint_mb is not None:
        payload["vramHintMb"] = int(vram_hint_mb)
    if result_payload is not None:
        payload["resultPayload"] = result_payload
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def read_json(path: str | Path) -> Any:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def write_json_atomic(path: str | Path, data: Any) -> None:
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_path = tempfile.mkstemp(dir=str(target.parent), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
        os.replace(tmp_path, target)
    except Exception:
        if os.path.exists(tmp_path):
            os.remove(tmp_path)
        raise


def unload_ollama_model(model_name: str) -> None:
    """Explicitly unloads the Ollama model from VRAM via keep_alive: 0."""
    try:
        import requests

        requests.post(
            f"{OLLAMA_BASE}/api/generate",
            json={"model": model_name, "prompt": "", "keep_alive": 0, "stream": False},
            timeout=10,
        )
    except Exception:
        pass
