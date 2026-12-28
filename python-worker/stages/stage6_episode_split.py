from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any, Dict, List, Tuple

try:
    import requests
except ImportError as exc:
    print(
        f"Fehlendes Python-Paket 'requests' ({exc}). Bitte im System-Check auf „Einrichten“ klicken.",
        file=sys.stderr,
        flush=True,
    )
    sys.exit(1)

from models import (
    OLLAMA_BASE,
    configure_utf8_stdio,
    emit_progress,
    format_mmss,
    read_json,
    unload_ollama_model,
    write_json_atomic,
)


def _merge_intervals(items: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    clean = sorted([(s, e) for s, e in items if e > s + 0.01], key=lambda x: x[0])
    merged: List[Tuple[float, float]] = []
    for s, e in clean:
        if merged and s <= merged[-1][1] + 0.001:
            merged[-1] = (merged[-1][0], max(merged[-1][1], e))
        else:
            merged.append((s, e))
    return merged


def _subtract_zones(s: float, e: float, zones: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    pieces = [(s, e)]
    for zs, ze in zones:
        nxt: List[Tuple[float, float]] = []
        for ps, pe in pieces:
            if ze <= ps or zs >= pe:
                nxt.append((ps, pe))
            else:
                if zs > ps + 0.01:
                    nxt.append((ps, zs))
                if ze < pe - 0.01:
                    nxt.append((ze, pe))
        pieces = nxt
    return pieces


def compute_keep_intervals(
    duration_sec: float,
    cuts: List[Dict[str, Any]],
    red_zones: List[Dict[str, Any]],
) -> List[Tuple[float, float]]:
    zones = _merge_intervals(
        [(min(float(r["start"]), float(r["end"])), max(float(r["start"]), float(r["end"]))) for r in red_zones]
    )
    eff_cuts: List[Tuple[float, float]] = []
    for c in cuts:
        if not c.get("enabled", True):
            continue
        cs = min(float(c["start"]), float(c["end"]))
        ce = max(float(c["start"]), float(c["end"]))
        if ce - cs <= 0.01:
            continue
        eff_cuts.extend(_subtract_zones(cs, ce, zones))

    merged_cuts = _merge_intervals(eff_cuts)
    keeps: List[Tuple[float, float]] = []
    cursor = 0.0
    for cs, ce in merged_cuts:
        if cs > cursor + 0.01:
            keeps.append((cursor, min(duration_sec, cs)))
        cursor = max(cursor, ce)
    if duration_sec > cursor + 0.01:
        keeps.append((cursor, duration_sec))
    return keeps


def net_to_original(net_target: float, keeps: List[Tuple[float, float]], duration_sec: float) -> float:
    if not keeps:
        return min(duration_sec, max(0.0, net_target))
    acc = 0.0
    for ks, ke in keeps:
        seg_len = ke - ks
        if acc + seg_len >= net_target:
            return ks + (net_target - acc)
        acc += seg_len
    return keeps[-1][1]


def choose_split_with_llm(
    model_name: str,
    candidates: List[Dict[str, Any]],
    ep_num: int,
    total_eps: int,
) -> Dict[str, Any] | None:
    if not candidates:
        return None
    lines = [
        f"- Zeit {c['end']:.1f}s (Pause davor: {c.get('pauseBeforeSec', 0):.1f}s): {c['text']}"
        for c in candidates
    ]
    prompt = (
        f"Wähle aus diesen Transkript-Kandidaten das beste organische Ende für Folge {ep_num} von {total_eps} "
        "(nie mitten im Satz, bevorzugt nach einer abgeschlossenen Spielsituation oder Sprechpause). "
        'Antworte als JSON: {"time": 1820.5, "title": "Folge X: Kurzer Titel", "reason": "Deutsche Begründung"}\n\n'
        + "\n".join(lines)
    )
    resp = requests.post(
        f"{OLLAMA_BASE}/api/chat",
        json={
            "model": model_name,
            "stream": False,
            "think": False,
            "format": "json",
            "messages": [{"role": "user", "content": prompt}],
            "options": {"temperature": 0.2},
        },
        timeout=90,
    )
    resp.raise_for_status()
    content = resp.json().get("message", {}).get("content", "{}")
    return json.loads(content)


def run(state_path: Path, workdir: Path) -> None:
    configure_utf8_stdio()
    state = read_json(state_path)
    cfg = state.get("analysisConfig", {})
    exp_cfg = state.get("exportConfig", {})
    text_model = cfg.get("models", {}).get("textModel", "qwen3.5:4b")

    split_mode = str(exp_cfg.get("episodeSplitMode") or "by_count")
    desired_count = max(1, int(exp_cfg.get("desiredEpisodeCount") or 2))
    target_sec = max(60.0, float(exp_cfg.get("targetEpisodeMin") or 30) * 60.0)
    tol_sec = max(30.0, float(exp_cfg.get("episodeToleranceMin") or 5) * 60.0)

    duration_sec = float(state.get("durationSec") or 0.0)
    cuts = state.get("cuts", [])
    red_zones = state.get("redZones", [])
    transcript = state.get("transcript", [])

    keeps = compute_keep_intervals(duration_sec, cuts, red_zones)
    total_net_sec = sum(ke - ks for ks, ke in keeps)

    if split_mode == "by_count":
        episode_count = desired_count
    else:
        # Balanced count: prevents tiny leftover episodes (e.g. 25m / 15m -> 2x ~12.5m instead of 10+10+5)
        episode_count = max(1, int(math.ceil(total_net_sec / target_sec))) if total_net_sec > 0 else 1

    ideal_net_per_ep = total_net_sec / episode_count if episode_count > 0 else total_net_sec

    emit_progress(
        6,
        6,
        "Folgen-Grenzen planen",
        94,
        f"Plane {episode_count} gleichmäßige Folgen (Ø {format_mmss(ideal_net_per_ep)} netto)…",
        stage_percent=20,
    )

    splits: List[Dict[str, Any]] = []
    try:
        for k in range(1, episode_count):
            target_net = k * ideal_net_per_ep
            target_orig = net_to_original(target_net, keeps, duration_sec)
            win_start = max(5.0, target_orig - tol_sec)
            win_end = min(duration_sec - 5.0, target_orig + tol_sec)

            window = [s for s in transcript if win_start <= float(s["end"]) <= win_end]
            chosen_time = target_orig
            title = f"Folge {k}"
            reason = f"Gleichmäßige Netto-Aufteilung (Ø {format_mmss(ideal_net_per_ep)} pro Folge)."

            if window:
                try:
                    llm_res = choose_split_with_llm(text_model, window[:28], k, episode_count)
                    if llm_res and llm_res.get("time"):
                        t_cand = float(llm_res["time"])
                        if (win_start - 60) <= t_cand <= (win_end + 60):
                            chosen_time = t_cand
                    if llm_res and llm_res.get("title"):
                        title = str(llm_res["title"])
                    if llm_res and llm_res.get("reason"):
                        reason = str(llm_res["reason"])
                except Exception:
                    best = max(window, key=lambda x: x.get("pauseBeforeSec", 0.0))
                    chosen_time = float(best["end"])
                    reason = f"Natürliche Sprechpause nahe {format_mmss(target_orig)}."

            # Clamp cleanly to remain monotonically ordered
            min_allowed = (splits[-1]["time"] + 15.0) if splits else 10.0
            max_allowed = max(min_allowed, duration_sec - 10.0 * (episode_count - k))
            chosen_time = max(min_allowed, min(max_allowed, chosen_time))

            splits.append(
                {
                    "id": f"ep-ai-{k}",
                    "time": round(chosen_time, 2),
                    "title": title,
                    "reason": reason,
                    "source": "ai",
                }
            )
    finally:
        unload_ollama_model(text_model)

    state["episodeSplits"] = splits
    write_json_atomic(state_path, state)
    emit_progress(
        6,
        6,
        "Folgen-Grenzen planen",
        99,
        f"{len(splits) + 1} gleichmäßige Folgen geplant.",
        stage_percent=100,
        eta_sec=0,
        vram_hint_mb=0,
        diary_entry=f"Ich habe {episode_count} gleichmäßige Folgen à ca. {format_mmss(ideal_net_per_ep)} netto vorgeschlagen.",
        diary_kind="success",
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--state", required=True)
    p.add_argument("--workdir", required=True)
    args = p.parse_args()
    run(Path(args.state), Path(args.workdir))
