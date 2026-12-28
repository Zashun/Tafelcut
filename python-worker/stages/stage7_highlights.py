from __future__ import annotations

import argparse
import json
import math
import sys
import wave
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    import numpy as np
    import requests
except ImportError as exc:
    print(
        f"Fehlendes Python-Paket für Highlight-Erkennung ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)

try:
    import cv2  # type: ignore
except ImportError:
    cv2 = None

from models import (
    OLLAMA_BASE,
    configure_utf8_stdio,
    emit_progress,
    format_mmss,
    read_json,
    unload_ollama_model,
    write_json_atomic,
)
from stages.stage6_episode_split import compute_keep_intervals

EXCITEMENT_WORDS = (
    "!",
    "?",
    "haha",
    "alter",
    "krass",
    "was",
    "nein",
    "oh mein gott",
    "omg",
    "digga",
    "junge",
    "scheiße",
    "verdammt",
    "geil",
    "endlich",
    "geschafft",
    "boss",
    "tot",
    "hilfe",
    "lauf",
    "knapp",
    "echt jetzt",
    "lol",
    "warte",
)


def _wav_rms_envelope(wav_path: Path, bin_ms: int = 20) -> Optional[np.ndarray]:
    if not wav_path.exists():
        return None
    try:
        with wave.open(str(wav_path), "rb") as wf:
            sr = wf.getframerate()
            ch = wf.getnchannels()
            raw = wf.readframes(wf.getnframes())
        samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        if ch > 1:
            n_frames = len(samples) // ch
            samples = samples[: n_frames * ch].reshape(n_frames, ch).mean(axis=1)
        step = max(1, int(sr * bin_ms / 1000))
        n_bins = len(samples) // step
        if n_bins <= 0:
            return None
        frames = samples[: n_bins * step].reshape(n_bins, step)
        return np.sqrt(np.mean(frames**2, axis=1))
    except Exception:
        return None


def load_highlight_envelope(project: Dict[str, Any], workdir: Path) -> Tuple[Optional[np.ndarray], float]:
    """Returns (rms_envelope, bins_per_sec) using cached voice WAVs or project waveform peaks."""
    envelopes: List[np.ndarray] = []
    manifest_path = workdir / "voice_tracks_manifest.json"
    if manifest_path.exists():
        try:
            manifest = read_json(manifest_path)
            if isinstance(manifest, list):
                for item in manifest:
                    wp = Path(str(item.get("wavPath", "")))
                    if not wp.is_absolute():
                        wp = workdir / wp
                    env = _wav_rms_envelope(wp, bin_ms=20)
                    if env is not None and env.size > 0:
                        envelopes.append(env)
        except Exception:
            pass

    if not envelopes:
        wav_env = _wav_rms_envelope(workdir / "analysis_vocals_16k.wav", bin_ms=20)
        if wav_env is not None and wav_env.size > 0:
            envelopes.append(wav_env)

    if envelopes:
        max_len = max(e.size for e in envelopes)
        combined = np.zeros(max_len, dtype=np.float32)
        for e in envelopes:
            combined[: e.size] = np.maximum(combined[: e.size], e)
        return combined, 50.0

    wf = project.get("waveform") or {}
    hz = float(wf.get("sampleRateHz") or 50.0)
    peaks = wf.get("isolatedVocalsPeaks") or wf.get("originalPeaks") or []
    if isinstance(peaks, list) and len(peaks) > 10:
        arr = np.asarray(peaks, dtype=np.float32)
        return arr, max(1.0, hz)
    return None, 50.0


def window_audio_metrics(
    env: Optional[np.ndarray],
    bins_per_sec: float,
    start: float,
    end: float,
) -> Tuple[float, float]:
    """Returns (peak_db, avg_rms_db) for [start, end]."""
    if env is None or env.size == 0 or end <= start:
        return -24.0, -32.0
    i0 = max(0, min(env.size - 1, int(start * bins_per_sec)))
    i1 = max(i0 + 1, min(env.size, int(end * bins_per_sec)))
    sl = env[i0:i1]
    peak_amp = float(np.percentile(sl, 97))
    avg_amp = float(np.mean(sl))
    peak_db = round(20.0 * math.log10(max(peak_amp, 1e-5)), 1)
    avg_db = round(20.0 * math.log10(max(avg_amp, 1e-5)), 1)
    return peak_db, avg_db


def transcript_excitement_score(text: str) -> float:
    if not text:
        return 0.0
    lower = text.lower()
    score = 0.0
    for hint in EXCITEMENT_WORDS:
        if hint in lower:
            score += 7.0
    score += lower.count("!") * 5.0
    score += lower.count("?") * 2.5
    return min(40.0, score)


def find_enclosing_keep(
    start: float,
    end: float,
    keeps: List[Tuple[float, float]],
) -> Optional[Tuple[float, float]]:
    best: Optional[Tuple[float, float]] = None
    best_overlap = 0.0
    for ks, ke in keeps:
        ov = min(end, ke) - max(start, ks)
        if ov > best_overlap:
            best_overlap = ov
            best = (ks, ke)
    return best if best_overlap > 0.5 else None


def clamp_to_keep(
    start: float,
    end: float,
    keeps: List[Tuple[float, float]],
    min_dur: float = 4.0,
    max_dur: float = 15.0,
) -> Optional[Tuple[float, float]]:
    keep = find_enclosing_keep(start, end, keeps)
    if keep is None:
        return None
    ks, ke = keep
    if ke - ks < min_dur:
        return None
    s = max(ks, min(ke - min_dur, start))
    e = min(ke, max(s + min_dur, end))
    if e - s > max_dur:
        center = (s + e) / 2.0
        s = max(ks, center - max_dur / 2.0)
        e = min(ke, s + max_dur)
        if e - s > max_dur:
            s = max(ks, e - max_dur)
    if e - s < min_dur:
        return None
    return round(s, 2), round(e, 2)


def build_candidates(
    keeps: List[Tuple[float, float]],
    transcript: List[Dict[str, Any]],
    env: Optional[np.ndarray],
    bins_per_sec: float,
) -> List[Dict[str, Any]]:
    raw_cands: List[Dict[str, Any]] = []

    # 1. Group kept transcript segments into natural 6–14 s windows
    for ks, ke in keeps:
        if ke - ks < 4.0:
            continue
        segs = [
            s
            for s in transcript
            if float(s["end"]) > ks + 0.2 and float(s["start"]) < ke - 0.2 and str(s.get("text", "")).strip()
        ]
        if segs:
            i = 0
            while i < len(segs):
                w_start = max(ks, float(segs[i]["start"]) - 0.35)
                w_end = min(ke, float(segs[i]["end"]) + 0.45)
                texts = [str(segs[i]["text"]).strip()]
                j = i + 1
                while j < len(segs):
                    nxt_end = min(ke, float(segs[j]["end"]) + 0.45)
                    if nxt_end - w_start > 13.5:
                        break
                    if float(segs[j]["start"]) - float(segs[j - 1]["end"]) > 2.8:
                        break
                    w_end = nxt_end
                    texts.append(str(segs[j]["text"]).strip())
                    j += 1

                if w_end - w_start < 5.5:
                    pad_each = (6.5 - (w_end - w_start)) / 2.0
                    w_start = max(ks, w_start - pad_each)
                    w_end = min(ke, w_end + pad_each)

                clamped = clamp_to_keep(w_start, w_end, [(ks, ke)], min_dur=4.5, max_dur=14.0)
                if clamped:
                    cs, ce = clamped
                    peak_db, avg_db = window_audio_metrics(env, bins_per_sec, cs, ce)
                    excerpt = " ".join(texts).strip()
                    excite = transcript_excitement_score(excerpt)
                    audio_score = max(0.0, min(60.0, (peak_db + 42.0) * 1.65))
                    raw_cands.append(
                        {
                            "start": cs,
                            "end": ce,
                            "peakDb": peak_db,
                            "avgDb": avg_db,
                            "motionScore": 0.0,
                            "transcriptExcerpt": excerpt[:220],
                            "preScore": audio_score + excite,
                        }
                    )
                i = max(i + 1, j - 1 if j - i > 2 else j)

    # 2. Scan keep-intervals for loud audio peaks (catches non-verbal laughs/screams)
    if env is not None and env.size > 50:
        global_p90 = float(np.percentile(env, 90))
        peak_thresh = max(0.04, global_p90 * 1.15)
        for ks, ke in keeps:
            if ke - ks < 5.0:
                continue
            i0 = max(0, int(ks * bins_per_sec))
            i1 = min(env.size, int(ke * bins_per_sec))
            if i1 <= i0:
                continue
            step = max(1, int(bins_per_sec * 4.0))
            for pos in range(i0, i1, step):
                chunk = env[pos : min(i1, pos + step)]
                if chunk.size == 0:
                    continue
                local_max = float(np.max(chunk))
                if local_max >= peak_thresh:
                    peak_t = (pos + int(np.argmax(chunk))) / bins_per_sec
                    clamped = clamp_to_keep(peak_t - 4.0, peak_t + 4.5, [(ks, ke)], min_dur=5.0, max_dur=10.0)
                    if clamped:
                        cs, ce = clamped
                        # Avoid near-duplicate windows already covered
                        if any(abs(c["start"] - cs) < 3.5 for c in raw_cands):
                            continue
                        peak_db, avg_db = window_audio_metrics(env, bins_per_sec, cs, ce)
                        rel_text = " ".join(
                            str(s.get("text", "")).strip()
                            for s in transcript
                            if float(s["end"]) > cs and float(s["start"]) < ce
                        ).strip()
                        excite = transcript_excitement_score(rel_text)
                        audio_score = max(0.0, min(60.0, (peak_db + 42.0) * 1.75))
                        raw_cands.append(
                            {
                                "start": cs,
                                "end": ce,
                                "peakDb": peak_db,
                                "avgDb": avg_db,
                                "motionScore": 0.0,
                                "transcriptExcerpt": rel_text[:220] or "(Laute Reaktion / Lacher)",
                                "preScore": audio_score + excite + 6.0,
                            }
                        )

    # 3. Fallback evenly spaced windows if video has no transcript/audio peaks
    if not raw_cands:
        for ks, ke in keeps:
            cursor = ks
            while cursor + 5.0 <= ke and len(raw_cands) < 16:
                end = min(ke, cursor + 8.0)
                peak_db, avg_db = window_audio_metrics(env, bins_per_sec, cursor, end)
                raw_cands.append(
                    {
                        "start": round(cursor, 2),
                        "end": round(end, 2),
                        "peakDb": peak_db,
                        "avgDb": avg_db,
                        "motionScore": 0.0,
                        "transcriptExcerpt": "",
                        "preScore": 25.0 + max(0.0, (peak_db + 40.0)),
                    }
                )
                cursor += max(12.0, (ke - ks) / 6.0)

    # Deduplicate overlapping windows keeping the stronger preScore
    raw_cands.sort(key=lambda c: c["preScore"], reverse=True)
    unique: List[Dict[str, Any]] = []
    for c in raw_cands:
        if any(min(c["end"], u["end"]) - max(c["start"], u["start"]) > 2.5 for u in unique):
            continue
        unique.append(c)
        if len(unique) >= 24:
            break
    return unique


def compute_motion_scores(video_path: Optional[str], candidates: List[Dict[str, Any]]) -> None:
    """Computes OpenCV grayscale frame-diff visual action score (0..100, 0 VRAM)."""
    if cv2 is None or not video_path or not Path(video_path).exists():
        return
    cap = cv2.VideoCapture(video_path)
    if not cap.isOpened():
        return
    try:
        for c in candidates:
            s = float(c["start"])
            e = float(c["end"])
            sample_times = [s + (e - s) * frac for frac in (0.12, 0.30, 0.50, 0.70, 0.88)]
            prev_gray = None
            diffs: List[float] = []
            for t in sample_times:
                cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
                ok, frame = cap.read()
                if not ok or frame is None:
                    continue
                small = cv2.resize(frame, (320, 180))
                gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
                if prev_gray is not None:
                    diffs.append(float(np.mean(cv2.absdiff(prev_gray, gray))))
                prev_gray = gray
            if diffs:
                avg_diff = sum(diffs) / len(diffs)
                motion_score = round(max(0.0, min(100.0, (avg_diff / 42.0) * 100.0)), 1)
                c["motionScore"] = motion_score
                c["preScore"] = float(c.get("preScore", 0.0)) + motion_score * 0.45
    finally:
        cap.release()


def evaluate_with_qwen(
    model_name: str,
    candidates: List[Dict[str, Any]],
    max_duration_sec: int,
    custom_hint: str,
) -> List[Dict[str, Any]]:
    lines = []
    for idx, c in enumerate(candidates):
        dur = c["end"] - c["start"]
        lines.append(
            f"[{idx + 1}] {c['start']:.1f}s - {c['end']:.1f}s ({dur:.1f}s | Peak: {c['peakDb']:.1f}dB | "
            f"Action: {c['motionScore']:.0f}/100): {c['transcriptExcerpt']}"
        )

    hint_line = f"\nWichtiger Nutzer-Hinweis: {custom_hint}\n" if custom_hint else ""
    system_prompt = (
        "Du bist ein YouTube-Shorts- & Let's-Play-Highlight-Editor. "
        "Wähle aus den gegebenen Kandidaten (ausschließlich behaltene Szenen!) die spannendsten, "
        "witzigsten oder reaktionsstärksten Momente für ein kurzes Highlight-Video (max. "
        f"{max_duration_sec}s gesamt) aus. Gib jedem Highlight einen knackigen kurzen deutschen Titel, "
        "eine verständliche Begründung und einen Score von 0 bis 100. Antworte ausschließlich als JSON."
        + hint_line
    )
    user_prompt = (
        "Gib 6 bis 12 Highlight-Kandidaten (nach Stärke bewertet) im Format:\n"
        '{"highlights": [{"start": 120.5, "end": 129.0, "title": "Kurzer knackiger Titel", '
        '"reason": "Warum dieser Moment stark ist", "score": 92, '
        '"transcript_excerpt": "Kurzes Zitat"}]}\n\n'
        "Kandidaten:\n" + "\n".join(lines)
    )

    resp = requests.post(
        f"{OLLAMA_BASE}/api/chat",
        json={
            "model": model_name,
            "stream": False,
            "think": False,
            "format": "json",
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "options": {"temperature": 0.25, "num_ctx": 8192},
        },
        timeout=150,
    )
    resp.raise_for_status()
    content = resp.json().get("message", {}).get("content", "{}")
    parsed = json.loads(content)
    return parsed.get("highlights", []) if isinstance(parsed, dict) else []


def run(project_json: Path, output_json: Path, workdir: Path, max_duration_sec: int = 60) -> None:
    configure_utf8_stdio()
    project = read_json(project_json)
    cfg = project.get("analysisConfig", {})
    text_model = cfg.get("models", {}).get("textModel", "qwen3.5:4b")
    custom_hint = str(cfg.get("customPrompt") or "").strip()

    duration_sec = float(project.get("durationSec") or 0.0)
    cuts = project.get("cuts", [])
    red_zones = project.get("redZones", [])
    transcript = project.get("transcript", [])

    keeps = compute_keep_intervals(duration_sec, cuts, red_zones)
    if not keeps:
        write_json_atomic(output_json, [])
        return

    env, bins_per_sec = load_highlight_envelope(project, workdir)
    candidates = build_candidates(keeps, transcript, env, bins_per_sec)

    video_for_cv = project.get("proxyVideoPath") or project.get("sourceVideoPath")
    if video_for_cv and not Path(video_for_cv).exists():
        video_for_cv = project.get("sourceVideoPath")
    compute_motion_scores(video_for_cv, candidates)

    candidates.sort(key=lambda c: c["preScore"], reverse=True)
    top_candidates = candidates[:20]

    evaluated: List[Dict[str, Any]] = []
    if top_candidates:
        try:
            llm_items = evaluate_with_qwen(text_model, top_candidates, max_duration_sec, custom_hint)
            for item in llm_items:
                try:
                    raw_s = float(item.get("start", 0.0))
                    raw_e = float(item.get("end", 0.0))
                except (TypeError, ValueError):
                    continue
                clamped = clamp_to_keep(raw_s, raw_e, keeps, min_dur=4.0, max_dur=15.0)
                if not clamped:
                    continue
                cs, ce = clamped
                peak_db, _ = window_audio_metrics(env, bins_per_sec, cs, ce)
                # Inherit closest OpenCV motion score if overlapping a scanned candidate
                motion_val = 0.0
                best_ov = 0.0
                for cand in top_candidates:
                    ov = min(ce, cand["end"]) - max(cs, cand["start"])
                    if ov > best_ov:
                        best_ov = ov
                        motion_val = float(cand.get("motionScore", 0.0))

                score = float(item.get("score", 70.0))
                score = round(max(1.0, min(100.0, score)), 1)
                excerpt = str(item.get("transcript_excerpt") or "").strip()
                if not excerpt:
                    excerpt = " ".join(
                        str(s.get("text", "")).strip()
                        for s in transcript
                        if float(s["end"]) > cs and float(s["start"]) < ce
                    ).strip()[:180]

                evaluated.append(
                    {
                        "start": cs,
                        "end": ce,
                        "title": str(item.get("title") or f"Moment bei {format_mmss(cs)}").strip()[:64],
                        "reason": str(item.get("reason") or "Starke Reaktion / hohe Dynamik.").strip()[:220],
                        "score": score,
                        "peakDb": peak_db,
                        "motionScore": round(motion_val, 1),
                        "transcriptExcerpt": excerpt,
                    }
                )
        except Exception as exc:
            emit_progress(
                1,
                1,
                "Highlights",
                50,
                f"Nutze Audio-/Action-Ranking (Ollama nicht erreichbar: {exc})",
                diary_entry="Qwen 3.5 war kurz nicht erreichbar – ich sortiere die Highlights direkt nach Audio-Energie und Bild-Action.",
                diary_kind="warning",
            )
        finally:
            unload_ollama_model(text_model)

    # Deterministic fallback if LLM returned nothing usable
    if not evaluated:
        for cand in top_candidates[:12]:
            score = round(max(30.0, min(98.0, 35.0 + cand["preScore"] * 0.6)), 1)
            tags = []
            if cand["peakDb"] >= -16.0:
                tags.append("laute Reaktion")
            if cand["motionScore"] >= 45.0:
                tags.append("hohe Bild-Action")
            if not tags:
                tags.append("markanter Moment")
            evaluated.append(
                {
                    "start": cand["start"],
                    "end": cand["end"],
                    "title": f"Highlight bei {format_mmss(cand['start'])}",
                    "reason": f"Ausgewählt wegen {' & '.join(tags)} (Peak {cand['peakDb']:.1f} dB).",
                    "score": score,
                    "peakDb": cand["peakDb"],
                    "motionScore": cand["motionScore"],
                    "transcriptExcerpt": cand["transcriptExcerpt"],
                }
            )

    # Deduplicate overlapping final highlights keeping the higher score
    evaluated.sort(key=lambda h: h["score"], reverse=True)
    deduped: List[Dict[str, Any]] = []
    for h in evaluated:
        if any(min(h["end"], d["end"]) - max(h["start"], d["start"]) > 1.5 for d in deduped):
            continue
        deduped.append(h)

    # Greedy pre-selection strictly <= max_duration_sec (default 60s), favoring slight spread
    total_selected = 0.0
    selected_refs: List[Dict[str, Any]] = []
    for h in deduped:
        h["selected"] = False
        dur = h["end"] - h["start"]
        if total_selected + dur > float(max_duration_sec):
            continue
        # Encourage variety across the video if we already have strong clips
        if selected_refs and len(deduped) > 6 and any(abs(h["start"] - s["start"]) < 25.0 for s in selected_refs):
            if total_selected < max_duration_sec * 0.7:
                continue
        h["selected"] = True
        total_selected += dur
        selected_refs.append(h)

    # Fill remaining space up to max_duration_sec with next best clips
    for h in deduped:
        if h["selected"]:
            continue
        dur = h["end"] - h["start"]
        if total_selected + dur <= float(max_duration_sec):
            h["selected"] = True
            total_selected += dur

    # Sort final list chronologically for clean editing flow
    deduped.sort(key=lambda h: h["start"])
    out_clips: List[Dict[str, Any]] = []
    for idx, h in enumerate(deduped):
        out_clips.append(
            {
                "id": f"hl-{idx + 1}",
                "start": h["start"],
                "end": h["end"],
                "title": h["title"],
                "reason": h["reason"],
                "score": h["score"],
                "selected": bool(h["selected"]),
                "peakDb": h.get("peakDb"),
                "motionScore": h.get("motionScore"),
                "transcriptExcerpt": h.get("transcriptExcerpt") or "",
            }
        )

    write_json_atomic(output_json, out_clips)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--project-json", required=True)
    p.add_argument("--output-json", required=True)
    p.add_argument("--workdir", required=True)
    p.add_argument("--max-duration", type=int, default=60)
    args = p.parse_args()
    run(Path(args.project_json), Path(args.output_json), Path(args.workdir), int(args.max_duration))
