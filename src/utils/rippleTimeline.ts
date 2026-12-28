import type { CutSegment, RedZone } from '../types/project';
import { computeEffectiveCuts, computeKeepIntervals } from './timelineMath';

export interface CompactKeepClip {
  id: string;
  index: number;
  sourceStart: number;
  sourceEnd: number;
  compactStart: number;
  compactEnd: number;
  duration: number;
}

export interface CompactCutPin {
  id: string;
  cut: CutSegment;
  compactTime: number;
  duration: number;
  sourceStart: number;
  sourceEnd: number;
}

export interface CompactTimelineLayout {
  clips: CompactKeepClip[];
  pins: CompactCutPin[];
  netDurationSec: number;
  sourceDurationSec: number;
}

export function buildCompactLayout(
  durationSec: number,
  cuts: CutSegment[],
  redZones: RedZone[]
): CompactTimelineLayout {
  const safeDur = Math.max(0.1, durationSec);
  const keepIntervals = computeKeepIntervals(safeDur, cuts, redZones);
  const effective = computeEffectiveCuts(cuts, redZones);

  const clips: CompactKeepClip[] = [];
  let cursor = 0;
  for (let i = 0; i < keepIntervals.length; i++) {
    const k = keepIntervals[i];
    const dur = Math.max(0.01, k.end - k.start);
    clips.push({
      id: `clip-${i}`,
      index: i,
      sourceStart: k.start,
      sourceEnd: k.end,
      compactStart: cursor,
      compactEnd: cursor + dur,
      duration: dur,
    });
    cursor += dur;
  }

  // Map each active effective cut to its exact compact seam coordinate
  const cutById = new Map(cuts.map((c) => [c.id, c]));
  const pins: CompactCutPin[] = [];
  for (let i = 0; i < effective.intervals.length; i++) {
    const eff = effective.intervals[i];
    const orig = cutById.get(eff.sourceCutId);
    if (!orig) continue;
    // Find compact time right at eff.start (end of clip ending at eff.start)
    let compactTime = 0;
    for (const clip of clips) {
      if (clip.sourceEnd <= eff.start + 0.05) {
        compactTime = clip.compactEnd;
      } else {
        break;
      }
    }
    pins.push({
      id: `${orig.id}-pin-${i}`,
      cut: orig,
      compactTime,
      duration: Math.max(0, eff.end - eff.start),
      sourceStart: eff.start,
      sourceEnd: eff.end,
    });
  }

  return {
    clips,
    pins,
    netDurationSec: Math.max(0.1, cursor),
    sourceDurationSec: safeDur,
  };
}

export function sourceToCompact(sourceSec: number, layout: CompactTimelineLayout): number {
  if (layout.clips.length === 0) return 0;
  for (const clip of layout.clips) {
    if (sourceSec <= clip.sourceStart) {
      return clip.compactStart;
    }
    if (sourceSec <= clip.sourceEnd) {
      return clip.compactStart + (sourceSec - clip.sourceStart);
    }
  }
  return layout.netDurationSec;
}

export function compactToSource(compactSec: number, layout: CompactTimelineLayout): number {
  if (layout.clips.length === 0) return 0;
  const clamped = Math.max(0, Math.min(layout.netDurationSec, compactSec));
  for (const clip of layout.clips) {
    if (clamped <= clip.compactEnd + 0.0001) {
      return Math.min(
        clip.sourceEnd,
        Math.max(clip.sourceStart, clip.sourceStart + (clamped - clip.compactStart))
      );
    }
  }
  return layout.clips[layout.clips.length - 1].sourceEnd;
}

/**
 * Prevents any dragged cut from ever overlapping its left or right neighbor cut.
 * Guarantees at least `minGapSec` (default 0.05s) between adjacent cuts.
 */
export function clampCutWithoutOverlap(
  cutId: string,
  proposedStart: number,
  proposedEnd: number,
  allCuts: CutSegment[],
  durationSec: number,
  minCutDur = 0.25,
  minGapSec = 0.05
): { start: number; end: number } {
  const current = allCuts.find((c) => c.id === cutId);
  if (!current) {
    const s = Math.max(0, Math.min(durationSec - minCutDur, proposedStart));
    const e = Math.max(s + minCutDur, Math.min(durationSec, proposedEnd));
    return { start: Number(s.toFixed(2)), end: Number(e.toFixed(2)) };
  }

  const others = allCuts
    .filter((c) => c.id !== cutId && !c.collapsedByPadding)
    .sort((a, b) => a.start - b.start);

  let leftLimit = 0;
  let rightLimit = durationSec;
  const curMid = (current.start + current.end) / 2;

  for (const o of others) {
    const oMid = (o.start + o.end) / 2;
    if (oMid < curMid) {
      leftLimit = Math.max(leftLimit, o.end + minGapSec);
    } else {
      rightLimit = Math.min(rightLimit, o.start - minGapSec);
      break;
    }
  }

  if (rightLimit - leftLimit < minCutDur) {
    return { start: current.start, end: current.end };
  }

  let s = Math.max(leftLimit, Math.min(rightLimit - minCutDur, proposedStart));
  let e = Math.min(rightLimit, Math.max(s + minCutDur, proposedEnd));
  if (e > rightLimit) {
    e = rightLimit;
    s = Math.max(leftLimit, e - minCutDur);
  }
  return { start: Number(s.toFixed(2)), end: Number(e.toFixed(2)) };
}

/**
 * Finds pairs of adjacent cuts separated by <= maxGapSec (default 1.0s)
 * that can be explicitly merged by the user.
 */
export function findMergeableCutPairs(
  cuts: CutSegment[],
  maxGapSec = 1.0
): Array<{ left: CutSegment; right: CutSegment; gapSec: number }> {
  const sorted = [...cuts]
    .filter((c) => !c.collapsedByPadding)
    .sort((a, b) => a.start - b.start);
  const pairs: Array<{ left: CutSegment; right: CutSegment; gapSec: number }> = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const left = sorted[i];
    const right = sorted[i + 1];
    const gap = right.start - left.end;
    if (gap >= -0.05 && gap <= maxGapSec) {
      pairs.push({ left, right, gapSec: Math.max(0, gap) });
    }
  }
  return pairs;
}
