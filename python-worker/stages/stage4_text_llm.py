from __future__ import annotations

import argparse
import json
import re
import sys
import time
import wave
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
    import numpy as np
    import requests
except ImportError as exc:
    print(
        f"Fehlendes Python-Paket für Stufe 4 ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)

TOTAL_STAGES = 5
DEICTIC_HINTS = ("schau dir das", "guck mal", "siehst du", "da vorne", "kuck mal", "schaut euch")

ALLOWED_LLM_CATEGORIES = {
    "private_talk",
    "off_topic",
    "inventory_menu",
    "afk_loading",
    "tech_issue",
    "repetition",
    "pause",
}

# German trailing words indicating a sentence is still open/incomplete
TRAILING_CONTINUATION_WORDS = {
    "und",
    "aber",
    "weil",
    "dass",
    "daß",
    "oder",
    "also",
    "dann",
    "wenn",
    "als",
    "ob",
    "wie",
    "wo",
    "was",
    "wer",
    "mit",
    "für",
    "von",
    "zu",
    "zum",
    "zur",
    "im",
    "in",
    "am",
    "an",
    "auf",
    "bei",
    "nach",
    "vor",
    "über",
    "unter",
    "der",
    "die",
    "das",
    "den",
    "dem",
    "des",
    "ein",
    "eine",
    "einen",
    "einem",
    "einer",
    "ich",
    "wir",
    "du",
    "ihr",
    "man",
    "nicht",
    "noch",
    "mal",
    "halt",
    "so",
    "zwar",
    "denn",
    "sondern",
    "bevor",
    "obwohl",
    "während",
}

LEADING_CONTINUATION_WORDS = {
    "und",
    "aber",
    "oder",
    "weil",
    "dass",
    "daß",
    "sondern",
    "denn",
    "deshalb",
    "deswegen",
    "darum",
    "trotzdem",
    "jedoch",
    "beziehungsweise",
    "bzw",
}


def _wav_rms_envelope(wav_path: Path, bin_ms: int = 20) -> Optional[np.ndarray]:
    """
    Computes speech-focused RMS amplitude per bin_ms window from a 16kHz mono PCM16 WAV file.
    Applies a fast vectorized pre-emphasis filter (`x[n] - 0.92 * x[n-1]`) to attenuate low-end
    game rumble/bass hum (< ~250 Hz) so mumbled voices & laughs stand out clearly.
    """
    if not wav_path.exists():
        return None
    try:
        with wave.open(str(wav_path), "rb") as wf:
            sr = wf.getframerate()
            channels = wf.getnchannels()
            raw = wf.readframes(wf.getnframes())
        samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
        if channels > 1:
            n_ch_frames = len(samples) // channels
            samples = samples[: n_ch_frames * channels].reshape(n_ch_frames, channels).mean(axis=1)
        if samples.size > 1:
            # Lightweight high-pass / pre-emphasis targeting speech & laughter band (~300-3400 Hz)
            samples = samples[1:] - 0.92 * samples[:-1]
        step = max(1, int(sr * bin_ms / 1000))
        n_bins = len(samples) // step
        if n_bins <= 0:
            return None
        frames = samples[: n_bins * step].reshape(n_bins, step)
        return np.sqrt(np.mean(frames**2, axis=1))
    except Exception:
        return None


def compute_auto_speech_threshold_db(
    env: Optional[np.ndarray],
    sensitivity: str = "auto",
    fallback_db: float = -32.0,
) -> Tuple[float, float, float]:
    """
    Automatically calibrates the voice/laugh protection threshold from the actual audio track.
    Returns (threshold_db, noise_floor_db, speech_level_db).
    """
    if env is None or env.size < 50:
        return fallback_db, -50.0, -18.0
    active = env[env > 1e-5]
    if active.size < 50:
        return fallback_db, -50.0, -18.0
    db_vals = 20.0 * np.log10(active)
    noise_floor = float(np.clip(np.percentile(db_vals, 15), -60.0, -35.0))
    speech_level = float(np.clip(np.percentile(db_vals, 85), -28.0, -10.0))
    auto_db = float(np.clip(max(noise_floor + 9.0, speech_level - 15.0), -42.0, -24.0))
    sens = (sensitivity or "auto").strip().lower()
    if sens == "sensitive":
        final_db = auto_db - 4.0
    elif sens == "relaxed":
        final_db = auto_db + 4.0
    else:
        final_db = auto_db
    return round(float(np.clip(final_db, -46.0, -20.0)), 1), round(noise_floor, 1), round(speech_level, 1)


def load_voice_energy_envelope(workdir: Path, bin_ms: int = 20) -> Optional[np.ndarray]:
    """
    Loads 20ms RMS envelope for pause-cut protection.
    Takes elementwise max across individual normalized voice tracks (from voice_tracks_manifest.json)
    when available, so multi-speaker amix dilution cannot hide a single speaker's laugh/reaction.
    """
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
                    env = _wav_rms_envelope(wp, bin_ms=bin_ms)
                    if env is not None and env.size > 0:
                        envelopes.append(env)
        except Exception:
            pass

    if not envelopes:
        fallback_env = _wav_rms_envelope(workdir / "analysis_vocals_16k.wav", bin_ms=bin_ms)
        if fallback_env is not None and fallback_env.size > 0:
            envelopes.append(fallback_env)

    if not envelopes:
        return None

    max_len = max(e.size for e in envelopes)
    combined = np.zeros(max_len, dtype=np.float32)
    for e in envelopes:
        combined[: e.size] = np.maximum(combined[: e.size], e)
    return combined


def _merge_intervals(intervals: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    if not intervals:
        return []
    ordered = sorted((s, e) for s, e in intervals if e > s)
    if not ordered:
        return []
    merged: List[Tuple[float, float]] = [ordered[0]]
    for s, e in ordered[1:]:
        ps, pe = merged[-1]
        if s <= pe:
            merged[-1] = (ps, max(pe, e))
        else:
            merged.append((s, e))
    return merged


def _subtract_intervals(
    start: float,
    end: float,
    blocked: List[Tuple[float, float]],
) -> List[Tuple[float, float]]:
    if end <= start:
        return []
    merged_blocked = _merge_intervals(blocked)
    pieces: List[Tuple[float, float]] = []
    cursor = start
    for bs, be in merged_blocked:
        if be <= cursor:
            continue
        if bs >= end:
            break
        if bs > cursor:
            pieces.append((cursor, min(bs, end)))
        cursor = max(cursor, be)
        if cursor >= end:
            break
    if cursor < end:
        pieces.append((cursor, end))
    return pieces


def guard_pause_cut(
    cs: float,
    ce: float,
    words: List[Tuple[float, float]],
    env: Optional[np.ndarray],
    pre_pad_sec: float,
    post_pad_sec: float,
    min_pause_sec: float,
    safeguard_enabled: bool = True,
    threshold_db: float = -32.0,
    min_burst_ms: int = 150,
    bin_ms: int = 20,
) -> Tuple[List[Tuple[float, float]], int]:
    """
    Protects pause cuts against clipping spoken words AND audible laughs/reactions:
    - Keeps >= pre_pad_sec after any word or energy burst
    - Keeps >= post_pad_sec before any word or energy burst
    - Splits the pause cut cleanly around energy bursts (>= threshold_db for >= min_burst_ms)
    - Discards any remaining sub-interval shorter than min_pause_sec (incl. padding) or 1.0s cut length
    Returns (surviving_cuts, burst_hit_count).
    """
    if ce <= cs:
        return [], 0

    protected_zones: List[Tuple[float, float]] = []

    # 1. Exact Whisper word-timestamp guard
    win_lo = cs - post_pad_sec - 1.0
    win_hi = ce + pre_pad_sec + 1.0
    for ws, we in words:
        if we < win_lo:
            continue
        if ws > win_hi:
            break
        protected_zones.append((ws - post_pad_sec, we + pre_pad_sec))

    # 2. Real audio energy burst guard (catches laughs & short non-verbal reactions)
    burst_hits = 0
    thresh_rms = float(10.0 ** (threshold_db / 20.0))
    bins_per_sec = 1000.0 / bin_ms

    if safeguard_enabled and env is not None and env.size > 0:
        i_lo = max(0, int(max(0.0, cs - post_pad_sec) * bins_per_sec))
        i_hi = min(env.size, int(max(0.0, ce + pre_pad_sec) * bins_per_sec) + 1)
        if i_hi > i_lo:
            active_indices = np.flatnonzero(env[i_lo:i_hi] >= thresh_rms) + i_lo
            if active_indices.size > 0:
                bridge_bins = max(0, int(round(160.0 / bin_ms)))
                run_start = int(active_indices[0])
                run_last = int(active_indices[0])
                active_count = 1

                def _flush_run(r_start: int, r_last: int, count: int) -> None:
                    nonlocal burst_hits
                    if count * bin_ms >= min_burst_ms:
                        burst_start_sec = r_start / bins_per_sec
                        burst_end_sec = (r_last + 1) / bins_per_sec
                        protected_zones.append((burst_start_sec - post_pad_sec, burst_end_sec + pre_pad_sec))
                        burst_hits += 1

                for raw_idx in active_indices[1:]:
                    idx = int(raw_idx)
                    if idx - run_last - 1 <= bridge_bins:
                        run_last = idx
                        active_count += 1
                    else:
                        _flush_run(run_start, run_last, active_count)
                        run_start = idx
                        run_last = idx
                        active_count = 1
                _flush_run(run_start, run_last, active_count)

    # 3. Carve protected zones out of [cs, ce]
    surviving = _subtract_intervals(cs, ce, protected_zones)
    if not surviving:
        return [], burst_hits

    # 4. Edge-trim soft breath/chuckle tails & enforce min_pause_sec
    soft_thresh = thresh_rms * 0.7
    result: List[Tuple[float, float]] = []
    for sub_s, sub_e in surviving:
        if safeguard_enabled and env is not None and env.size > 0:
            i_start = max(0, min(env.size - 1, int(sub_s * bins_per_sec)))
            i_end = max(i_start + 1, min(env.size, int(sub_e * bins_per_sec)))
            while i_start < i_end and env[i_start] >= soft_thresh:
                i_start += 1
            while i_end > i_start and env[i_end - 1] >= soft_thresh:
                i_end -= 1
            sub_s = i_start / bins_per_sec
            sub_e = i_end / bins_per_sec

        cut_len = sub_e - sub_s
        if cut_len < 1.0:
            continue
        if (cut_len + pre_pad_sec + post_pad_sec) < min_pause_sec:
            continue
        result.append((round(sub_s, 2), round(sub_e, 2)))

    return result, burst_hits


def classify_cut_preset_tier(category: str, dur: float, confidence: float, cfg: Dict[str, Any]) -> str:
    """Mirror of src/utils/cutPresets.ts classifyCutPresetTier()."""
    min_pause = float(cfg.get("minPauseSec", 3.5))
    min_off_topic = float(cfg.get("minOffTopicSec", 12.0))

    is_gentle = confidence >= 0.85 and (
        (category == "pause" and dur >= max(4.5, min_pause))
        or (category in ("afk_loading", "tech_issue") and dur >= 3.0)
        or (category == "private_talk" and dur >= 5.0)
    )
    if is_gentle:
        return "gentle"

    is_balanced = confidence >= 0.75 and (
        (category == "pause" and dur >= min_pause)
        or (category == "private_talk" and dur >= 3.0)
        or (category == "off_topic" and dur >= max(10.0, min_off_topic))
        or (category == "inventory_menu" and dur >= 6.0)
        or (category in ("afk_loading", "tech_issue") and dur >= 2.0)
    )
    if is_balanced:
        return "balanced"

    return "tight"


def meets_tight_minimum(category: str, dur: float, confidence: float) -> bool:
    if confidence < 0.65:
        return False
    if category == "pause":
        return dur >= 2.0
    if category == "off_topic":
        return dur >= 5.0
    if category == "inventory_menu":
        return dur >= 3.0
    if category == "repetition":
        return dur >= 2.0
    if category in ("private_talk", "afk_loading", "tech_issue"):
        return dur >= 1.5
    return True


def is_category_enabled(category: str, cfg: Dict[str, Any]) -> bool:
    if category == "pause":
        return bool(cfg.get("removePauses", True))
    if category == "private_talk":
        return bool(cfg.get("removePrivateTalk", True))
    if category == "off_topic":
        return bool(cfg.get("removeOffTopic", True))
    if category in ("inventory_menu", "afk_loading"):
        return bool(cfg.get("detectMenuAfk", True))
    if category == "tech_issue":
        return bool(cfg.get("removeTechIssues", True))
    if category == "repetition":
        return bool(cfg.get("removeRepetitions", True))
    return True


def should_ai_cut_be_enabled(category: str, dur: float, confidence: float, cfg: Dict[str, Any]) -> bool:
    if not is_category_enabled(category, cfg):
        return False
    preset = str(cfg.get("cutPreset") or "balanced")
    tier = classify_cut_preset_tier(category, dur, confidence, cfg)
    if preset == "gentle":
        return tier == "gentle"
    if preset == "balanced":
        return tier in ("gentle", "balanced")
    return meets_tight_minimum(category, dur, confidence)


def _format_transcript_line(seg_num: int, seg: Dict[str, Any]) -> str:
    """Compact numbered transcript line for exact ID-based cuts."""
    parts = [f"{seg['start']:.1f}-{seg['end']:.1f}"]
    if seg.get("speaker"):
        parts.append(str(seg["speaker"])[:16])
    pause = float(seg.get("pauseBeforeSec", 0.0) or 0.0)
    if pause >= 1.5:
        parts.append(f"p={pause:.1f}s")
    rms = float(seg.get("rmsDb", -20.0) or -20.0)
    parts.append(f"{rms:.0f}dB")
    return f"#{seg_num} [{'|'.join(parts)}] {str(seg.get('text', '')).strip()}"


def _is_incomplete_trailing(text: str) -> bool:
    cleaned = (text or "").strip()
    if not cleaned:
        return False
    if cleaned[-1] in ".!?…":
        return False
    tokens = re.findall(r"[a-zA-ZäöüÄÖÜß]+", cleaned.lower())
    if not tokens:
        return False
    return tokens[-1] in TRAILING_CONTINUATION_WORDS or cleaned[-1] in ",;:-"


def _is_continuation_leading(text: str) -> bool:
    cleaned = (text or "").strip()
    if not cleaned:
        return False
    tokens = re.findall(r"[a-zA-ZäöüÄÖÜß]+", cleaned.lower())
    if not tokens:
        return False
    return tokens[0] in LEADING_CONTINUATION_WORDS or cleaned[0].islower()


def _seg_word_bounds(seg: Dict[str, Any]) -> Tuple[float, float]:
    words = seg.get("words") or []
    if words:
        return float(words[0]["start"]), float(words[-1]["end"])
    return float(seg["start"]), float(seg["end"])


def resolve_cut_bounds(
    start_id_1based: int,
    end_id_1based: int,
    transcript: List[Dict[str, Any]],
    pre_pad: float,
    post_pad: float,
    duration_sec: float,
) -> Optional[Tuple[float, float, str]]:
    """
    Maps 1-based transcript IDs (#1..#N) strictly onto complete sentence/word boundaries
    with pre-/post-padding inside adjacent silent gaps so words or sentences are NEVER clipped.
    """
    n = len(transcript)
    if n == 0:
        return None
    s_idx = max(0, min(n - 1, start_id_1based - 1))
    e_idx = max(s_idx, min(n - 1, end_id_1based - 1))

    # Avoid starting inside an unfinished sentence from prev_seg
    while s_idx <= e_idx and s_idx > 0:
        prev_seg = transcript[s_idx - 1]
        cur_seg = transcript[s_idx]
        gap = float(cur_seg["start"]) - float(prev_seg["end"])
        if gap < 0.75 and (
            _is_incomplete_trailing(str(prev_seg.get("text", "")))
            or _is_continuation_leading(str(cur_seg.get("text", "")))
        ):
            s_idx += 1
        else:
            break

    # Avoid cutting off right before a continuation of the last cut sentence
    while e_idx >= s_idx and e_idx + 1 < n:
        last_seg = transcript[e_idx]
        next_seg = transcript[e_idx + 1]
        gap = float(next_seg["start"]) - float(last_seg["end"])
        if gap < 0.75 and (
            _is_incomplete_trailing(str(last_seg.get("text", "")))
            or _is_continuation_leading(str(next_seg.get("text", "")))
        ):
            e_idx -= 1
        else:
            break

    if s_idx > e_idx:
        return None

    first_w_start, _ = _seg_word_bounds(transcript[s_idx])
    _, last_w_end = _seg_word_bounds(transcript[e_idx])

    # Place cut boundaries safely inside the silence BEFORE first_seg and AFTER last_seg
    if s_idx > 0:
        _, prev_w_end = _seg_word_bounds(transcript[s_idx - 1])
        safe_left = prev_w_end + pre_pad
        cut_start = max(safe_left, min(first_w_start - 0.05, prev_w_end + max(pre_pad, (first_w_start - prev_w_end) * 0.5)))
        if cut_start > first_w_start:
            cut_start = first_w_start
    else:
        cut_start = max(0.0, first_w_start - 0.1)

    if e_idx + 1 < n:
        next_w_start, _ = _seg_word_bounds(transcript[e_idx + 1])
        safe_right = next_w_start - post_pad
        cut_end = min(safe_right, max(last_w_end + 0.05, last_w_end + max(0.05, (next_w_start - last_w_end) * 0.5)))
        if cut_end < last_w_end:
            cut_end = last_w_end
    else:
        cut_end = min(duration_sec, last_w_end + 0.1) if duration_sec > 0 else last_w_end + 0.1

    if cut_end - cut_start < 1.0:
        return None

    excerpt_parts = [str(transcript[k].get("text", "")).strip() for k in range(s_idx, min(e_idx + 1, s_idx + 4))]
    excerpt = " ".join(p for p in excerpt_parts if p)[:220]
    if e_idx + 1 > s_idx + 4:
        excerpt = f"{excerpt} …"
    return round(cut_start, 2), round(cut_end, 2), excerpt


def snap_times_to_ids(start_sec: float, end_sec: float, transcript: List[Dict[str, Any]]) -> Optional[Tuple[int, int]]:
    """Fallback if LLM returned float timestamps instead of start_id/end_id."""
    if not transcript or end_sec <= start_sec:
        return None
    overlapping = [
        i + 1
        for i, seg in enumerate(transcript)
        if float(seg["end"]) > start_sec + 0.15 and float(seg["start"]) < end_sec - 0.15
    ]
    if not overlapping:
        return None
    return overlapping[0], overlapping[-1]


def build_chunks_with_context(
    transcript: List[Dict[str, Any]],
    chunk_sec: float = 360.0,
    context_prefix_sec: float = 40.0,
    max_prefix_lines: int = 8,
    max_chars: int = 8500,
) -> List[Tuple[List[Tuple[int, Dict[str, Any]]], List[Tuple[int, Dict[str, Any]]]]]:
    """
    Returns non-overlapping active chunks paired with a read-only previous context window
    so adjacent chunks never double-cut while preserving full conversational context.
    Each element is: (prefix_items, active_items) where items are (1-based_id, segment_dict).
    """
    if not transcript:
        return []

    chunks: List[Tuple[List[Tuple[int, Dict[str, Any]]], List[Tuple[int, Dict[str, Any]]]]] = []
    n = len(transcript)
    idx = 0

    while idx < n:
        start_time = float(transcript[idx]["start"])
        active_items: List[Tuple[int, Dict[str, Any]]] = []
        cur_chars = 0
        j = idx

        while j < n:
            seg = transcript[j]
            line_len = len(_format_transcript_line(j + 1, seg)) + 1
            seg_end = float(seg["end"])
            if active_items and (
                (seg_end - start_time) > chunk_sec or (cur_chars + line_len) > max_chars
            ):
                break
            active_items.append((j + 1, seg))
            cur_chars += line_len
            j += 1

        if not active_items:
            active_items.append((j + 1, transcript[j]))
            j += 1

        # Prefer splitting at a natural speech pause in the final 20%
        if j < n and len(active_items) >= 8:
            tail_start = max(4, int(len(active_items) * 0.80))
            best_rel = max(
                range(tail_start, len(active_items)),
                key=lambda k: float(active_items[k][1].get("pauseBeforeSec", 0.0) or 0.0),
            )
            if float(active_items[best_rel][1].get("pauseBeforeSec", 0.0) or 0.0) >= 1.2 and best_rel >= 4:
                active_items = active_items[:best_rel]
                j = idx + best_rel

        # Build read-only prefix window right before idx
        prefix_items: List[Tuple[int, Dict[str, Any]]] = []
        if idx > 0:
            cutoff_t = start_time - context_prefix_sec
            p = idx - 1
            while p >= 0 and len(prefix_items) < max_prefix_lines:
                if float(transcript[p]["end"]) < cutoff_t and prefix_items:
                    break
                prefix_items.append((p + 1, transcript[p]))
                p -= 1
            prefix_items.reverse()

        chunks.append((prefix_items, active_items))
        idx = j

    return chunks


def build_game_briefing(
    model_name: str,
    project_name: str,
    game_context: str,
    transcript: List[Dict[str, Any]],
) -> str:
    """
    One fast Ollama call before chunking to understand the game setting, typical InGame actions
    (e.g. drinking coffee, watering plants, shopping), and speaker style so RL vs InGame is clear.
    """
    base_parts = []
    if game_context:
        base_parts.append(f"Nutzer-Angabe zum Spiel: {game_context}")
    if project_name:
        base_parts.append(f"Projekt/Video: {project_name}")

    if not transcript:
        return "\n".join(base_parts) or "Deutsches Let's-Play-Video."

    n = len(transcript)
    sample_indices = sorted(
        set(
            list(range(0, min(5, n)))
            + list(range(max(0, n // 2 - 2), min(n, n // 2 + 3)))
            + list(range(max(0, n - 4), n))
        )
    )
    sample_lines = [_format_transcript_line(i + 1, transcript[i]) for i in sample_indices[:14]]
    speakers = sorted({str(s.get("speaker")).strip() for s in transcript if s.get("speaker")})

    prompt = (
        "Erstelle aus den Angaben und Transkript-Stichproben ein sehr kurzes Spiel-Briefing (max. 4 knappe Sätze auf Deutsch) "
        "für einen Video-Cutter:\n"
        "1. Welches Spiel/Genre wird wahrscheinlich gespielt?\n"
        "2. Welche alltäglich klingenden Tätigkeiten gehören hier vermutlich zum Spiel (nicht rausschneiden)?\n"
        "3. Woran erkennt man echtes RL-Privatgespräch?\n"
        "Antworte direkt als Klartext ohne JSON.\n\n"
        + ("\n".join(base_parts) + "\n" if base_parts else "")
        + (f"Sprecher: {', '.join(speakers)}\n" if speakers else "")
        + "Stichproben:\n"
        + "\n".join(sample_lines)
    )

    try:
        resp = requests.post(
            f"{OLLAMA_BASE}/api/chat",
            json={
                "model": model_name,
                "stream": False,
                "think": False,
                "messages": [{"role": "user", "content": prompt}],
                "options": {"temperature": 0.15, "num_ctx": 4096, "num_predict": 220},
            },
            timeout=45,
        )
        resp.raise_for_status()
        brief = str(resp.json().get("message", {}).get("content", "")).strip()
        if brief:
            if game_context:
                return f"SPIEL-SETTING (vom Nutzer): {game_context}\n{brief}"
            return brief
    except Exception:
        pass

    return "\n".join(base_parts) if base_parts else "Deutsches Let's-Play-Video (im Zweifel immer behalten)."


def _parse_chunk_response_resilient(raw_content: str) -> Tuple[str, List[Dict[str, Any]]]:
    """Parses Ollama JSON output resiliently, extracting chunk_summary + cuts array."""
    text = (raw_content or "").strip()
    if not text:
        return "", []

    if text.startswith("```"):
        text = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", text)
        text = re.sub(r"\s*```$", "", text).strip()

    def _unpack(obj: Any) -> Tuple[str, List[Dict[str, Any]]]:
        if isinstance(obj, dict):
            summary = str(obj.get("chunk_summary") or obj.get("summary") or "").strip()
            cuts = obj.get("cuts", [])
            return summary, cuts if isinstance(cuts, list) else []
        if isinstance(obj, list):
            return "", obj
        return "", []

    try:
        return _unpack(json.loads(text))
    except json.JSONDecodeError:
        pass

    first_brace = text.find("{")
    last_brace = text.rfind("}")
    if first_brace != -1 and last_brace > first_brace:
        candidate = re.sub(r",\s*([}\]])", r"\1", text[first_brace : last_brace + 1])
        try:
            return _unpack(json.loads(candidate))
        except json.JSONDecodeError:
            pass

    salvaged: List[Dict[str, Any]] = []
    for m in re.finditer(r"\{[^{}]*(?:\"start_id\"|\"start\")[^{}]*(?:\"end_id\"|\"end\")[^{}]*\}", text):
        try:
            obj = json.loads(re.sub(r",\s*}", "}", m.group(0)))
            if isinstance(obj, dict):
                salvaged.append(obj)
        except Exception:
            continue
    if salvaged:
        return "", salvaged

    raise json.JSONDecodeError("Keine gültige JSON-Struktur in Ollama-Antwort", text, 0)


def analyze_chunk_with_ollama(
    model_name: str,
    prefix_items: List[Tuple[int, Dict[str, Any]]],
    active_items: List[Tuple[int, Dict[str, Any]]],
    cfg: Dict[str, Any],
    game_briefing: str,
    rolling_summary: str,
) -> Tuple[str, List[Dict[str, Any]]]:
    active_block = "\n".join(_format_transcript_line(num, seg) for num, seg in active_items)
    prefix_block = "\n".join(_format_transcript_line(num, seg) for num, seg in prefix_items)
    first_id = active_items[0][0]
    last_id = active_items[-1][0]

    custom_hint = str(cfg.get("customPrompt") or "").strip()

    allow_lines: List[str] = []
    if cfg.get("removePrivateTalk", True):
        allow_lines.append("- private_talk: Echte RL-Privatgespräche (Telefonate, Türklingel, Familie im Raum, echte Termine/Alltag außerhalb des Spiels).")
    if cfg.get("removeOffTopic", True):
        allow_lines.append("- off_topic: Langes Abschweifen völlig ohne Spielbezug (für Presets schon ab ~6s melden, genaue Dauer & Konfidenz ehrlich angeben!).")
    if cfg.get("detectMenuAfk", True):
        allow_lines.append("- inventory_menu: Langes, monotones Menü-/Inventar-Sortieren OHNE Erklärungen.")
        allow_lines.append("- afk_loading: Ladescreens, Warten auf Mitspieler, AFK/Toilette/Getränk holen im echten Leben.")
    if cfg.get("removeTechIssues", True):
        allow_lines.append("- tech_issue: OBS-/Aufnahme-/Mikrofon-Checks, Abstürze, Spiel-Neustarts, Ton-Probleme.")
    if cfg.get("removeRepetitions", True):
        allow_lines.append("- repetition: Doppelte Ansagen, Versprecher-Neustarts (z. B. Intro 2x aufgenommen).")

    if not allow_lines:
        return rolling_summary, []

    protect_lines: List[str] = [
        "- IM ZWEIFEL IMMER BEHALTEN! Nur schneiden, wenn du wirklich sicher bist.",
        "- NIEMALS mitten im Satz oder ohne den zugehörigen Kontext schneiden.",
    ]
    if cfg.get("protectTutorials", True):
        protect_lines.append("- Tutorials, Erklärungen von Spielmechaniken, NPC-/Story-Dialoge, Quest-Ziele und Einführungen.")
    if cfg.get("protectIngameActivities", True):
        protect_lines.append("- Normale InGame-Handlungen und Alltags-Aktivitäten im Spiel (z. B. Kaffee trinken, Pflanzen gießen, Kochen, Einkaufen, Bauen, Dekorieren, Crafting).")
    if cfg.get("protectShortBanter", True):
        protect_lines.append("- Kurze Witze, Lacher, Reaktionen, Neckereien und Banter (< 10 Sekunden).")

    priority_block = ""
    if custom_hint:
        priority_block = (
            "\n\nHÖCHSTE PRIORITÄT – EIGENE REGELN DES NUTZERS (ÜBERSCHREIBEN ALLES ANDERE):\n"
            f"{custom_hint}\n"
        )

    system_prompt = (
        "Du bist ein sehr sorgfältiger, konservativer KI-Vorschnitt-Editor für deutsche Let's-Play-Aufnahmen. "
        "Dein oberstes Ziel: KEINE wichtigen Spielinhalte, Tutorials, InGame-Handlungen oder Satz-Kontexte verlieren!\n"
        f"\nSPIEL-BRIEFING:\n{game_briefing}\n"
        "\nWAS DARF GESCHNITTEN WERDEN:\n" + "\n".join(allow_lines) + "\n"
        "\nWAS NIEMALS GESCHNITTEN WERDEN DARF:\n" + "\n".join(protect_lines) + "\n"
        "\nWICHTIG ZU RL VS. INGAME:\n"
        "- Wenn eine Tätigkeit (z. B. Kaffee trinken, Pflanzen gießen, Essen, Einkaufen) aus dem Spiel stammen KÖNNTE "
        "und du nicht sicher bist, ob es echtes RL ist, setze \"needs_visual_check\": true und \"confidence\": <= 0.72!\n"
        "- Gib Zeiten NICHT als Sekunden an, sondern nutze AUSSCHLIESSLICH die Zeilennummern start_id und end_id "
        f"(zwischen #{first_id} und #{last_id})!\n"
        "- Schließe nur vollständige, in sich geschlossene Gedankengänge ein. "
        "Antworte ausschließlich als kompaktes, valides JSON-Objekt."
        + priority_block
    )

    context_parts: List[str] = []
    if rolling_summary:
        context_parts.append(f"BISHERIGER VERLAUF (nur Kontext, NICHT schneiden):\n{rolling_summary}")
    if prefix_block:
        context_parts.append(f"KONTEXT VORHER (nur zum Verständnis, NICHT schneiden):\n{prefix_block}")

    user_prompt = (
        ("\n\n".join(context_parts) + "\n\n" if context_parts else "")
        + f"AKTIVER ABSCHNITT (nur Zeilen #{first_id} bis #{last_id} bewerten):\n"
        + active_block
        + "\n\nAntworte exakt im JSON-Format:\n"
        '{"chunk_summary": "1-2 kurze Sätze: Was passiert gerade im Spiel & worüber wird gesprochen?", '
        '"cuts": [{"start_id": 104, "end_id": 109, '
        '"category": "private_talk|off_topic|inventory_menu|afk_loading|tech_issue|repetition", '
        '"confidence": 0.88, "reason": "Kurze deutsche Begründung", "needs_visual_check": false}]}'
    )

    last_exc: Optional[Exception] = None
    for attempt in range(2):
        try:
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
                    "options": {
                        "temperature": 0.12 if attempt == 0 else 0.04,
                        "num_ctx": 8192,
                        "num_predict": 2048,
                    },
                },
                timeout=180,
            )
            resp.raise_for_status()
            content = resp.json().get("message", {}).get("content", "{}")
            return _parse_chunk_response_resilient(content)
        except Exception as exc:
            last_exc = exc

    assert last_exc is not None
    raise last_exc


def run(state_path: Path, workdir: Path) -> None:
    configure_utf8_stdio()
    state = read_json(state_path)
    cfg = state.get("analysisConfig", {})
    models_cfg = cfg.get("models", {})
    text_model = models_cfg.get("textModel", "qwen3.5:4b")
    vision_model = models_cfg.get("visionModel", "qwen3.5:4b")
    transcript: List[Dict[str, Any]] = state.get("transcript", [])
    duration_sec = float(state.get("durationSec") or 0.0)
    project_name = str(state.get("name") or "")

    min_pause = float(cfg.get("minPauseSec", 3.5))
    # Collect pauses down to 2.0s so switching to the "tight" preset works instantly without re-analysis
    scan_min_pause = min(min_pause, 2.0)
    visual_pause_trigger = float(cfg.get("visualPauseTriggerSec", 8.0))
    pre_pad = max(0.30, float(cfg.get("prePaddingMs", 300)) / 1000.0)
    post_pad = max(0.40, float(cfg.get("postPaddingMs", 400)) / 1000.0)
    conf_thresh = float(cfg.get("visualConfidenceThreshold", 80)) / 100.0
    safeguard_enabled = bool(cfg.get("audioEnergySafeguardEnabled", True))
    safeguard_sensitivity = str(cfg.get("audioEnergySensitivity") or "auto").strip().lower()
    fallback_threshold_db = float(cfg.get("audioEnergyThresholdDb", -32.0))
    game_context = str(cfg.get("gameContext") or "").strip()
    custom_hint = str(cfg.get("customPrompt") or "").strip()
    active_preset = str(cfg.get("cutPreset") or "balanced")

    # Echo active rule settings transparently into KI-Tagebuch
    active_cats = []
    if cfg.get("removePauses", True):
        active_cats.append("Pausen")
    if cfg.get("removePrivateTalk", True):
        active_cats.append("RL-Privat")
    if cfg.get("removeOffTopic", True):
        active_cats.append(f"Off-Topic≥{int(cfg.get('minOffTopicSec', 12))}s")
    if cfg.get("detectMenuAfk", True):
        active_cats.append("Menü/AFK")
    if cfg.get("removeTechIssues", True):
        active_cats.append("Technik-Pannen")
    if cfg.get("removeRepetitions", True):
        active_cats.append("Wiederholungen")

    protected_cats = []
    if cfg.get("protectTutorials", True):
        protected_cats.append("Tutorials/Story")
    if cfg.get("protectIngameActivities", True):
        protected_cats.append("InGame-Alltag")
    if cfg.get("protectShortBanter", True):
        protected_cats.append("Kurze Gags")

    emit_progress(
        4,
        TOTAL_STAGES,
        "Kontext prüfen",
        57,
        "Lese deine Schnitt-Regeln & Spiel-Setting…",
        stage_percent=4,
        diary_entry=(
            f"Aktive Regeln (Preset: {active_preset}): Schneide [{', '.join(active_cats) or 'nichts'}] · "
            f"Schütze [{', '.join(protected_cats) or 'Standard'}]"
            + (f" · Spiel: „{game_context[:70]}“" if game_context else "")
            + (f" · Eigener Hinweis: „{custom_hint[:80]}“" if custom_hint else "")
        ),
        diary_kind="info",
    )

    # Gather exact Whisper word timestamps + real energy envelope for cut safety
    all_words: List[Tuple[float, float]] = []
    for seg in transcript:
        if seg.get("words"):
            for w in seg["words"]:
                all_words.append((float(w["start"]), float(w["end"])))
        else:
            all_words.append((float(seg["start"]), float(seg["end"])))
    all_words.sort(key=lambda pair: pair[0])

    env = load_voice_energy_envelope(workdir)
    energy_threshold_db, auto_noise_db, auto_speech_db = compute_auto_speech_threshold_db(
        env,
        sensitivity=safeguard_sensitivity,
        fallback_db=fallback_threshold_db,
    )
    if safeguard_enabled:
        sens_label = (
            "Empfindlich" if safeguard_sensitivity == "sensitive" else "Locker" if safeguard_sensitivity == "relaxed" else "Normal (Auto)"
        )
        emit_progress(
            4,
            TOTAL_STAGES,
            "Kontext prüfen",
            57,
            f"Sprach-/Lacher-Schutz kalibriert ({sens_label})…",
            stage_percent=5,
            diary_entry=(
                f"Sprach- & Lacher-Schutz automatisch kalibriert (Rauschen {auto_noise_db:.0f} dB, "
                f"Sprache {auto_speech_db:.0f} dB → Schwelle {energy_threshold_db:.0f} dB, Modus: {sens_label})."
            ),
            diary_kind="info",
        )
    protected_reactions_total = 0
    raw_cuts: List[Dict[str, Any]] = []

    # 1. Deterministic silence/pause gaps (broad scan down to 2.0s for instant preset switching)
    prev_end = 0.0
    for seg in transcript:
        gap = float(seg["start"]) - prev_end
        if gap >= scan_min_pause:
            guarded_list, burst_hits = guard_pause_cut(
                prev_end + pre_pad,
                float(seg["start"]) - post_pad,
                all_words,
                env,
                pre_pad,
                post_pad,
                min_pause_sec=scan_min_pause,
                safeguard_enabled=safeguard_enabled,
                threshold_db=energy_threshold_db,
            )
            protected_reactions_total += burst_hits
            for cs, ce in guarded_list:
                cut_dur = ce - cs
                split_note = (
                    f" · um {burst_hits} Lacher/Reaktion(en) herum aufgeteilt"
                    if burst_hits > 0
                    else ""
                )
                raw_cuts.append(
                    {
                        "start": cs,
                        "end": ce,
                        "category": "pause",
                        "confidence": 0.91,
                        "reason": (
                            f"{cut_dur:.1f}s stille Sprechpause (aus {gap:.1f}s Lücke, "
                            f"mit {int(pre_pad*1000)}/{int(post_pad*1000)} ms Schutzpuffer{split_note})."
                        ),
                        "transcriptExcerpt": "(Sprechpause)",
                        # Only trigger Vision-LLM for long pauses (>= visualPauseTriggerSec)
                        "needsVisualCheck": cut_dur >= visual_pause_trigger,
                    }
                )
        prev_end = max(prev_end, float(seg["end"]))

    # 2. Automatic Game Briefing (1 quick call before chunking)
    emit_progress(
        4,
        TOTAL_STAGES,
        "Spiel-Kontext analysieren",
        58,
        "Erstelle kurzes Spiel-Briefing…",
        stage_percent=8,
        vram_hint_mb=6200 if "9b" in text_model else 3400,
    )
    game_briefing = build_game_briefing(text_model, project_name, game_context, transcript)
    emit_progress(
        4,
        TOTAL_STAGES,
        "Spiel-Kontext analysieren",
        59,
        "Spiel-Briefing bereit.",
        stage_percent=10,
        diary_entry=f"Spiel-Briefing: {game_briefing.replace(chr(10), ' ')[:220]}",
        diary_kind="info",
    )

    # 3. Non-overlapping active chunks with read-only previous context + rolling summary
    chunks = build_chunks_with_context(transcript, chunk_sec=360.0, context_prefix_sec=40.0, max_chars=8500)
    enabled_stages = cfg.get("enabledStages") or {}
    stage5_est_sec = 0 if enabled_stages.get("visualCheck", True) is False else (35 if duration_sec > 1800 else 15)
    rolling_summary = ""
    chunk_times: List[float] = []

    try:
        for i, (prefix_items, active_items) in enumerate(chunks):
            frac = i / max(1, len(chunks))
            if chunk_times:
                recent = chunk_times[-5:]
                avg_sec = sum(recent) / len(recent)
                step_eta = int(round((len(chunks) - i) * avg_sec))
                total_eta = step_eta + stage5_est_sec
            else:
                step_eta = None
                total_eta = None
            emit_progress(
                4,
                TOTAL_STAGES,
                "Kontext & Schnitt-Stellen prüfen",
                59 + int(frac * 17),
                f"Prüfe Abschnitt {i + 1}/{max(1, len(chunks))} mit {text_model}…",
                stage_percent=10 + int(frac * 86),
                eta_sec=step_eta,
                total_eta_sec=total_eta,
                vram_hint_mb=6200 if "9b" in text_model else 3400,
            )
            t_chunk_start = time.time()
            try:
                new_summary, llm_cuts = analyze_chunk_with_ollama(
                    text_model,
                    prefix_items,
                    active_items,
                    cfg,
                    game_briefing,
                    rolling_summary,
                )
                if new_summary:
                    rolling_summary = new_summary[:400]

                active_min_id = active_items[0][0]
                active_max_id = active_items[-1][0]

                for item in llm_cuts:
                    cat = str(item.get("category", "off_topic")).strip().lower()
                    if cat not in ALLOWED_LLM_CATEGORIES:
                        cat = "off_topic"
                    # Hard filter: skip categories explicitly disabled by user
                    if not is_category_enabled(cat, cfg):
                        continue

                    conf = round(max(0.0, min(1.0, float(item.get("confidence", 0.75)))), 2)
                    reason_str = str(item.get("reason", "Kontextbasierter KI-Schnittvorschlag.")).strip()

                    # Map exact sentence IDs (preferred) or snap float fallback
                    resolved: Optional[Tuple[float, float, str]] = None
                    if "start_id" in item and "end_id" in item:
                        try:
                            sid = int(item["start_id"])
                            eid = int(item["end_id"])
                            # Ignore cuts that lie entirely inside the read-only prefix window
                            if eid < active_min_id or sid > active_max_id:
                                continue
                            sid = max(active_min_id, sid)
                            eid = min(active_max_id, eid)
                            resolved = resolve_cut_bounds(sid, eid, transcript, pre_pad, post_pad, duration_sec)
                        except (TypeError, ValueError):
                            resolved = None
                    elif "start" in item and "end" in item:
                        try:
                            snapped = snap_times_to_ids(float(item["start"]), float(item["end"]), transcript)
                            if snapped:
                                sid, eid = snapped
                                if eid < active_min_id or sid > active_max_id:
                                    continue
                                resolved = resolve_cut_bounds(
                                    max(active_min_id, sid),
                                    min(active_max_id, eid),
                                    transcript,
                                    pre_pad,
                                    post_pad,
                                    duration_sec,
                                )
                        except (TypeError, ValueError):
                            resolved = None

                    if not resolved:
                        continue
                    s, e, excerpt = resolved
                    deictic = any(d in excerpt.lower() for d in DEICTIC_HINTS)
                    needs_vis = bool(item.get("needs_visual_check", False)) or conf < conf_thresh or deictic

                    if cat == "pause":
                        guarded_list, burst_hits = guard_pause_cut(
                            s,
                            e,
                            all_words,
                            env,
                            pre_pad,
                            post_pad,
                            min_pause_sec=scan_min_pause,
                            safeguard_enabled=safeguard_enabled,
                            threshold_db=energy_threshold_db,
                        )
                        protected_reactions_total += burst_hits
                        for gs, ge in guarded_list:
                            final_reason = (
                                f"{reason_str} (um {burst_hits} Lacher/Reaktion(en) herum aufgeteilt)"
                                if burst_hits > 0
                                else reason_str
                            )
                            raw_cuts.append(
                                {
                                    "start": gs,
                                    "end": ge,
                                    "category": cat,
                                    "confidence": conf,
                                    "reason": final_reason,
                                    "transcriptExcerpt": excerpt,
                                    "needsVisualCheck": needs_vis and (ge - gs) >= visual_pause_trigger,
                                }
                            )
                        continue

                    raw_cuts.append(
                        {
                            "start": s,
                            "end": e,
                            "category": cat,
                            "confidence": conf,
                            "reason": reason_str,
                            "transcriptExcerpt": excerpt,
                            "needsVisualCheck": needs_vis,
                        }
                    )
                    if not needs_vis and should_ai_cut_be_enabled(cat, e - s, conf, cfg):
                        emit_progress(
                            4,
                            TOTAL_STAGES,
                            "Kontext & Schnitt-Stellen prüfen",
                            59 + int(((i + 0.7) / max(1, len(chunks))) * 17),
                            f"Schnitt vorgemerkt ({format_mmss(s)}–{format_mmss(e)})",
                            diary_entry=f"Bei {format_mmss(s)}–{format_mmss(e)} habe ich einen Abschnitt vorgemerkt: {reason_str}",
                            diary_kind="cut",
                        )
            except Exception as exc:
                short_err = str(exc).splitlines()[0][:110]
                emit_progress(
                    4,
                    TOTAL_STAGES,
                    "Kontext & Schnitt-Stellen prüfen",
                    68,
                    f"Abschnitt {i + 1} übersprungen ({short_err})",
                    diary_entry=f"Abschnitt {i + 1} konnte nicht komplett geprüft werden ({short_err}) – ich mache mit dem nächsten weiter.",
                    diary_kind="warning",
                )
            finally:
                chunk_times.append(max(0.5, time.time() - t_chunk_start))
    finally:
        if text_model != vision_model:
            unload_ollama_model(text_model)

    # Deduplicate overlapping cuts
    raw_cuts.sort(key=lambda c: c["start"])
    deduped: List[Dict[str, Any]] = []
    for c in raw_cuts:
        if deduped and c["start"] <= deduped[-1]["end"] - 0.5:
            prev = deduped[-1]
            # Keep higher-confidence / more specific non-pause classification
            if (c["category"] != "pause" and prev["category"] == "pause") or c["confidence"] > prev["confidence"]:
                prev["end"] = max(prev["end"], c["end"])
                prev["reason"] = c["reason"]
                prev["category"] = c["category"]
                prev["confidence"] = c["confidence"]
                if c.get("transcriptExcerpt"):
                    prev["transcriptExcerpt"] = c["transcriptExcerpt"]
                prev["needsVisualCheck"] = prev["needsVisualCheck"] or c["needsVisualCheck"]
            else:
                prev["end"] = max(prev["end"], c["end"])
        else:
            deduped.append(c)

    cuts_out = []
    active_count = 0
    for idx, c in enumerate(deduped):
        dur = max(0.0, float(c["end"]) - float(c["start"]))
        tier = classify_cut_preset_tier(c["category"], dur, c["confidence"], cfg)
        enabled = should_ai_cut_be_enabled(c["category"], dur, c["confidence"], cfg)
        if enabled:
            active_count += 1
        cuts_out.append(
            {
                "id": f"cut-ai-{idx + 1}",
                "start": c["start"],
                "end": c["end"],
                "category": c["category"],
                "source": "ai",
                "enabled": enabled,
                "confidence": c["confidence"],
                "reason": c["reason"],
                "transcriptExcerpt": c.get("transcriptExcerpt"),
                "needsVisualCheck": bool(c.get("needsVisualCheck", False)),
                "visualCheckMethod": "none",
                "presetTier": tier,
                "userOverride": False,
                "visualKept": False,
            }
        )

    if safeguard_enabled and protected_reactions_total > 0:
        emit_progress(
            4,
            TOTAL_STAGES,
            "Kontext & Schnitt-Stellen prüfen",
            76,
            f"Audio-Schutz hat {protected_reactions_total} Lacher/Reaktionen bewahrt.",
            stage_percent=98,
            diary_entry=(
                f"Audio-Schutz aktiv ({int(round(energy_threshold_db))} dB): "
                f"{protected_reactions_total} Lacher/Reaktionen innerhalb von Pausen vor dem Wegschneiden bewahrt."
            ),
            diary_kind="success",
        )

    # Preserve existing manual cuts when updating AI cut suggestions
    existing_manual = [c for c in (state.get("cuts") or []) if c.get("source") == "manual"]
    combined_cuts = existing_manual + cuts_out
    combined_cuts.sort(key=lambda c: float(c.get("start", 0.0)))
    state["cuts"] = combined_cuts
    write_json_atomic(state_path, state)
    emit_progress(
        4,
        TOTAL_STAGES,
        "Kontext & Schnitt-Stellen prüfen",
        76,
        f"{active_count} aktive Schnitte ({len(cuts_out)} Kandidaten für alle Presets).",
        stage_percent=100,
        eta_sec=0,
        diary_entry=(
            f"Text-Prüfung fertig: {active_count} Schnitte direkt aktiv (Preset „{active_preset}“), "
            f"{len(cuts_out)} Kandidaten insgesamt gespeichert – du kannst später live zwischen Sanft/Ausgewogen/Straff wechseln."
        ),
        diary_kind="success",
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", required=True)
    p.add_argument("--workdir", required=True)
    args = p.parse_args()
    run(Path(args.state), Path(args.workdir))
