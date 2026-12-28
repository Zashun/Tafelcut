from __future__ import annotations

import argparse
import base64
import json
import re
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from models import (
    OLLAMA_BASE,
    configure_utf8_stdio,
    emit_progress,
    format_mmss,
    read_json,
    unload_ollama_model,
    write_json_atomic,
)

try:
    import cv2
    import numpy as np
    import requests
except ImportError as exc:
    print(
        f"Fehlendes Python-Paket für Bild-Check ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)

TOTAL_STAGES = 5
# Thresholds tuned for gaming footage (subtle HUD/foliage motion vs real gameplay action)
STATIC_DIFF_THRESHOLD = 7.5
INGAME_ACTIVITY_DIFF_THRESHOLD = 22.0
HIGH_ACTION_DIFF_THRESHOLD = 28.0
MAX_VISION_LLM_CALLS = 25


def extract_frames_from_cap(
    cap: cv2.VideoCapture,
    start_sec: float,
    end_sec: float,
    count: int = 3,
) -> List[np.ndarray]:
    frames: List[np.ndarray] = []
    span = max(0.5, end_sec - start_sec)
    for i in range(count):
        t = start_sec + span * ((i + 0.5) / count)
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
        ok, frame = cap.read()
        if ok and frame is not None:
            h, w = frame.shape[:2]
            if max(h, w) > 512:
                scale = 512.0 / max(h, w)
                frame = cv2.resize(frame, (max(2, int(w * scale)), max(2, int(h * scale))))
            frames.append(frame)
    return frames


def mean_frame_diff(frames: List[np.ndarray]) -> float:
    if len(frames) < 2:
        return 0.0
    diffs = []
    grays = [cv2.cvtColor(f, cv2.COLOR_BGR2GRAY) for f in frames]
    for i in range(len(grays) - 1):
        diff = cv2.absdiff(grays[i], grays[i + 1])
        diffs.append(float(np.mean(diff)))
    return sum(diffs) / len(diffs)


def build_contact_sheet_b64(frames: List[np.ndarray]) -> str:
    """
    Stitches 2 keyframes side-by-side into ONE compact 640x180 JPEG (~75% fewer vision tokens
    than 3 separate 768px images -> 3-4x faster Qwen 3.5 Vision inference).
    """
    if not frames:
        return ""
    picks = [frames[0], frames[-1]] if len(frames) >= 2 else [frames[0]]
    resized = [cv2.resize(f, (320, 180)) for f in picks]
    sheet = np.hstack(resized) if len(resized) == 2 else resized[0]
    ok, buf = cv2.imencode(".jpg", sheet, [int(cv2.IMWRITE_JPEG_QUALITY), 72])
    if not ok:
        return ""
    return base64.b64encode(buf.tobytes()).decode("ascii")


def parse_verdict_json(raw: str) -> Dict[str, Any]:
    text = (raw or "").strip()
    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text).strip()
    try:
        parsed = json.loads(text)
        return parsed if isinstance(parsed, dict) else {}
    except json.JSONDecodeError:
        a = text.find("{")
        b = text.rfind("}")
        if a != -1 and b > a:
            try:
                parsed = json.loads(re.sub(r",\s*}", "}", text[a : b + 1]))
                return parsed if isinstance(parsed, dict) else {}
            except Exception:
                return {}
        return {}


def query_vision_llm(
    vision_model: str,
    sheet_b64: str,
    cut: Dict[str, Any],
    game_context: str = "",
) -> Dict[str, Any]:
    if not sheet_b64:
        return {}
    game_line = f"Spiel/Setting: '{game_context}'. " if game_context else ""
    excerpt = str(cut.get("transcriptExcerpt") or "").strip()
    excerpt_line = f"Gesagter Text: '{excerpt[:140]}'. " if excerpt and excerpt != "(Sprechpause)" else ""
    prompt = (
        "Dieses Doppelbild zeigt Anfang (links) und Ende (rechts) einer fraglichen Stelle aus einem deutschen Let's Play. "
        f"{game_line}"
        f"Kategorie-Verdacht: '{cut.get('category', '')}'. Begründung: '{cut.get('reason', '')}'. "
        f"{excerpt_line}"
        "Entscheide: Zeigt das Bild aktives Gameplay, eine InGame-Handlung (z. B. Kaffee trinken, Pflanzen gießen, Bauen, "
        "Tutorial, NPC-Dialog, Quest) oder wichtige Bewegung (keep=true)? Oder ist es eindeutig Menü/Inventar-Stillstand, "
        "Ladescreen, Desktop oder AFK (keep=false)? Im Zweifel keep=true! "
        'Antworte kurz als JSON: {"keep": true, "category": "pause|inventory_menu|afk_loading|off_topic|private_talk", "reason": "Kurze deutsche Begründung", "confidence": 0.9}'
    )
    resp = requests.post(
        f"{OLLAMA_BASE}/api/chat",
        json={
            "model": vision_model,
            "stream": False,
            "think": False,
            "format": "json",
            "messages": [
                {
                    "role": "user",
                    "content": prompt,
                    "images": [sheet_b64],
                }
            ],
            "options": {"temperature": 0.1, "num_predict": 220},
        },
        timeout=90,
    )
    resp.raise_for_status()
    content = resp.json().get("message", {}).get("content", "{}")
    return parse_verdict_json(content)


def run(state_path: Path, workdir: Path) -> None:
    configure_utf8_stdio()
    state = read_json(state_path)
    cfg = state.get("analysisConfig", {})
    models_cfg = cfg.get("models", {})
    text_model = models_cfg.get("textModel", "qwen3.5:4b")
    vision_model = models_cfg.get("visionModel", "qwen3.5:4b")
    pause_trigger = float(cfg.get("visualPauseTriggerSec", 8.0))
    game_context = str(cfg.get("gameContext") or "").strip()

    proxy_path = state.get("proxyVideoPath")
    video_path = (
        proxy_path
        if (proxy_path and Path(proxy_path).exists())
        else state["sourceVideoPath"]
    )
    thumbs_dir = workdir / "keyframes"
    thumbs_dir.mkdir(parents=True, exist_ok=True)

    cuts = state.get("cuts", [])
    candidates = [
        c
        for c in cuts
        if c.get("source") != "manual"
        and (c.get("needsVisualCheck") or ((c["end"] - c["start"]) > pause_trigger))
    ]
    # Sort chronologically so a single VideoCapture seeks forward smoothly
    candidates.sort(key=lambda c: float(c.get("start", 0.0)))

    if not candidates:
        emit_progress(
            5,
            TOTAL_STAGES,
            "Szenen im Bild prüfen",
            96,
            "Keine unklaren Szenen für Bild-Prüfung.",
            stage_percent=100,
            eta_sec=0,
        )
        return

    t_start = time.time()
    static_count = 0
    action_keep_count = 0
    ambiguous_queue: List[Tuple[Dict[str, Any], float, str]] = []

    # Pass 1: Ultra-fast OpenCV pre-filter using ONE single persistent VideoCapture (0 VRAM!)
    cap = cv2.VideoCapture(video_path)
    try:
        if cap.isOpened():
            for idx, cut in enumerate(candidates):
                frac = idx / max(1, len(candidates))
                rng = f"{format_mmss(cut['start'])}–{format_mmss(cut['end'])}"
                if idx == 0 or idx % 5 == 0 or idx == len(candidates) - 1:
                    emit_progress(
                        5,
                        TOTAL_STAGES,
                        "Bild-Vorfilter (OpenCV)",
                        77 + int(frac * 8),
                        f"OpenCV-Schnellcheck {idx + 1}/{len(candidates)} ({rng})…",
                        stage_percent=int(frac * 40),
                        vram_hint_mb=0,
                    )
                frames = extract_frames_from_cap(cap, cut["start"], cut["end"], count=3)
                if not frames:
                    continue

                thumb_file = thumbs_dir / f"{cut['id']}.jpg"
                cv2.imwrite(str(thumb_file), frames[len(frames) // 2])
                cut["keyframePath"] = str(thumb_file)

                diff = mean_frame_diff(frames)
                if diff < STATIC_DIFF_THRESHOLD:
                    static_count += 1
                    cut["visualCheckMethod"] = "opencv_static"
                    if cut.get("category") == "pause":
                        cut["category"] = "inventory_menu"
                    cut["confidence"] = max(float(cut.get("confidence", 0.8)), 0.93)
                    cut["reason"] = f"{cut['reason']} Standbild/Menü erkannt (Bewegung {diff:.1f})."
                elif diff > HIGH_ACTION_DIFF_THRESHOLD and cut.get("category") == "pause":
                    # Clearly high-action gameplay during silent moment -> keep automatically (0 ms LLM!)
                    action_keep_count += 1
                    cut["visualCheckMethod"] = "opencv_static"
                    cut["enabled"] = False
                    cut["visualKept"] = True
                    cut["reason"] = f"Behalten: Hohe Bild-Action erkannt (Bewegung {diff:.1f}) – kein Leerlauf."
                elif diff > INGAME_ACTIVITY_DIFF_THRESHOLD and cut.get("category") in ("off_topic", "private_talk"):
                    # Active gameplay while talking about everyday things -> likely InGame action, keep safe!
                    action_keep_count += 1
                    cut["visualCheckMethod"] = "opencv_static"
                    cut["enabled"] = False
                    cut["visualKept"] = True
                    cut["reason"] = f"Behalten: Aktive Spielbewegung im Bild erkannt (Bewegung {diff:.1f}) – wahrscheinlich InGame statt RL."
                else:
                    sheet_b64 = build_contact_sheet_b64(frames)
                    ambiguous_queue.append((cut, diff, sheet_b64))
    finally:
        cap.release()

    emit_progress(
        5,
        TOTAL_STAGES,
        "Bild-Vorfilter abgeschlossen",
        85,
        f"OpenCV: {static_count} Standbilder, {action_keep_count} Action-/InGame-Szenen behalten, {len(ambiguous_queue)} unklare Stellen.",
        stage_percent=42,
        diary_entry=(
            f"Bild-Schnellcheck fertig: {static_count} Standbilder/Menüs direkt erkannt, "
            f"{action_keep_count} aktive InGame-Szenen behalten; {min(len(ambiguous_queue), MAX_VISION_LLM_CALLS)} "
            "unklare Stellen prüfe ich jetzt kurz mit der Bild-KI."
        ),
        diary_kind="info",
    )

    # Pass 2: Prioritize Vision-LLM for the longest / lowest-confidence ambiguous cuts (capped at MAX_VISION_LLM_CALLS)
    ambiguous_queue.sort(
        key=lambda item: (
            -(item[0]["end"] - item[0]["start"]),
            float(item[0].get("confidence", 0.8)),
        )
    )
    to_query = ambiguous_queue[:MAX_VISION_LLM_CALLS]
    skipped_overflow = ambiguous_queue[MAX_VISION_LLM_CALLS:]
    for cut, diff, _ in skipped_overflow:
        cut["visualCheckMethod"] = "opencv_static"
        cut["reason"] = f"{cut['reason']} (OpenCV-Bewegung {diff:.1f})."

    used_vision_llm = False
    vis_times: List[float] = []
    try:
        for idx, (cut, diff, sheet_b64) in enumerate(to_query):
            used_vision_llm = True
            frac = idx / max(1, len(to_query))
            if vis_times:
                recent = vis_times[-5:]
                avg_v = sum(recent) / len(recent)
                eta = int(round((len(to_query) - idx) * avg_v))
            else:
                eta = None
            rng = f"{format_mmss(cut['start'])}–{format_mmss(cut['end'])}"
            emit_progress(
                5,
                TOTAL_STAGES,
                "Unklare Szenen im Bild prüfen",
                85 + int(frac * 12),
                f"Bild-KI {idx + 1}/{len(to_query)} ({rng})…",
                stage_percent=42 + int(frac * 56),
                eta_sec=eta,
                total_eta_sec=eta,
                vram_hint_mb=6200 if "9b" in vision_model else 3400,
            )
            t_v0 = time.time()
            try:
                verdict = query_vision_llm(vision_model, sheet_b64, cut, game_context=game_context)
                cut["visualCheckMethod"] = "vision_llm"
                if verdict.get("keep") is True:
                    cut["enabled"] = False
                    cut["visualKept"] = True
                    cut["reason"] = f"Behalten: {verdict.get('reason', 'Aktives Gameplay / InGame-Handlung')}"
                    emit_progress(
                        5,
                        TOTAL_STAGES,
                        "Unklare Szenen im Bild prüfen",
                        85 + int(((idx + 0.8) / max(1, len(to_query))) * 12),
                        f"Szene bei {rng} behalten",
                        diary_entry=f"Bei {rng} läuft aktives Gameplay/InGame-Handlung im Bild – den Abschnitt behalte ich drin.",
                        diary_kind="success",
                    )
                else:
                    if verdict.get("category"):
                        cut["category"] = verdict["category"]
                    if verdict.get("reason"):
                        cut["reason"] = str(verdict["reason"])
                    if verdict.get("confidence"):
                        cut["confidence"] = round(float(verdict["confidence"]), 2)
            except Exception as exc:
                cut["visualCheckMethod"] = "opencv_static"
                cut["reason"] = f"{cut['reason']} (OpenCV-Bewegung {diff:.1f}; Bild-KI übersprungen: {str(exc)[:60]})"
            finally:
                vis_times.append(max(0.3, time.time() - t_v0))
    finally:
        if used_vision_llm and vision_model != text_model:
            unload_ollama_model(vision_model)

    total_dur = time.time() - t_start
    write_json_atomic(state_path, state)
    emit_progress(
        5,
        TOTAL_STAGES,
        "Szenen im Bild prüfen",
        98,
        f"Bild-Prüfung fertig ({total_dur:.1f}s).",
        stage_percent=100,
        eta_sec=0,
        diary_entry=f"Bild-Prüfung in {total_dur:.0f}s abgeschlossen ({len(to_query)} Szenen mit Bild-KI, Rest blitzschnell per OpenCV).",
        diary_kind="success",
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", required=True)
    p.add_argument("--workdir", required=True)
    args = p.parse_args()
    run(Path(args.state), Path(args.workdir))
