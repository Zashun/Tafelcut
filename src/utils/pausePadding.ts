import type { AnalysisConfig, CutSegment, TranscriptSegment } from '../types/project';
import { shouldAiCutBeEnabled } from './cutPresets';

export interface WordBound {
  start: number;
  end: number;
}

export function extractWordBounds(transcript: TranscriptSegment[]): WordBound[] {
  const words: WordBound[] = [];
  for (const seg of transcript) {
    if (seg.words && seg.words.length > 0) {
      for (const w of seg.words) {
        if (Number.isFinite(w.start) && Number.isFinite(w.end) && w.end >= w.start) {
          words.push({ start: w.start, end: w.end });
        }
      }
    } else if (Number.isFinite(seg.start) && Number.isFinite(seg.end) && seg.end >= seg.start) {
      words.push({ start: seg.start, end: seg.end });
    }
  }
  words.sort((a, b) => a.start - b.start);
  return words;
}

function findPrevWordEnd(words: WordBound[], cutStart: number): number | null {
  // Binary-search last word ending <= cutStart + 0.5
  let lo = 0;
  let hi = words.length - 1;
  let best: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].end <= cutStart + 0.5) {
      best = words[mid].end;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function findNextWordStart(words: WordBound[], cutEnd: number): number | null {
  // Binary-search first word starting >= cutEnd - 0.5
  let lo = 0;
  let hi = words.length - 1;
  let best: number | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (words[mid].start >= cutEnd - 0.5) {
      best = words[mid].start;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return best;
}

export function resolvePauseGapBounds(
  cut: CutSegment,
  prevCutEnd: number,
  nextCutStart: number,
  words: WordBound[],
  fallbackPreSec: number,
  fallbackPostSec: number,
  durationSec: number
): { rawStart: number; rawEnd: number } {
  if (
    typeof cut.rawStart === 'number' &&
    Number.isFinite(cut.rawStart) &&
    typeof cut.rawEnd === 'number' &&
    Number.isFinite(cut.rawEnd) &&
    cut.rawEnd >= cut.rawStart
  ) {
    return {
      rawStart: Math.max(prevCutEnd, cut.rawStart),
      rawEnd: Math.min(nextCutStart, cut.rawEnd),
    };
  }

  const prevWordEnd = findPrevWordEnd(words, cut.start);
  const nextWordStart = findNextWordStart(words, cut.end);

  let rawStart: number;
  if (prevWordEnd !== null && cut.start - prevWordEnd <= 2.5) {
    rawStart = prevWordEnd;
  } else {
    rawStart = Math.max(prevWordEnd ?? 0, cut.start - fallbackPreSec);
  }

  let rawEnd: number;
  if (nextWordStart !== null && nextWordStart - cut.end <= 2.5) {
    rawEnd = nextWordStart;
  } else {
    rawEnd = Math.min(nextWordStart ?? durationSec, cut.end + fallbackPostSec);
  }

  // Never overlap neighboring cuts (protects laugh-split pause cuts!)
  rawStart = Math.max(0, prevCutEnd, Math.min(rawStart, cut.start));
  rawEnd = Math.min(durationSec, nextCutStart, Math.max(rawEnd, cut.end));

  if (rawEnd < rawStart) {
    return { rawStart: cut.start, rawEnd: cut.end };
  }
  return { rawStart: Number(rawStart.toFixed(3)), rawEnd: Number(rawEnd.toFixed(3)) };
}

export function applyPausePaddingToCuts(
  cuts: CutSegment[],
  transcript: TranscriptSegment[],
  cfg: AnalysisConfig,
  preSec: number,
  postSec: number,
  fromSec: number | null,
  durationSec: number
): CutSegment[] {
  const safePre = Math.max(0, Math.min(5, preSec));
  const safePost = Math.max(0, Math.min(5, postSec));
  const fallbackPre = Math.max(0.3, (cfg.prePaddingMs ?? 300) / 1000);
  const fallbackPost = Math.max(0.4, (cfg.postPaddingMs ?? 400) / 1000);
  const words = extractWordBounds(transcript);

  const sorted = [...cuts].sort((a, b) => a.start - b.start);
  const result = sorted.map((cut, i) => {
    if (cut.source === 'manual' || cut.category !== 'pause') {
      return cut;
    }
    if (fromSec !== null && cut.start < fromSec - 0.1) {
      return cut;
    }

    const prevCutEnd = i > 0 ? sorted[i - 1].end : 0;
    const nextCutStart = i + 1 < sorted.length ? sorted[i + 1].start : durationSec;

    const { rawStart, rawEnd } = resolvePauseGapBounds(
      cut,
      prevCutEnd,
      nextCutStart,
      words,
      fallbackPre,
      fallbackPost,
      durationSec
    );

    const newStart = rawStart + safePre;
    const newEnd = rawEnd - safePost;

    if (newEnd - newStart >= 0.4) {
      const updated: CutSegment = {
        ...cut,
        start: Number(newStart.toFixed(2)),
        end: Number(newEnd.toFixed(2)),
        rawStart,
        rawEnd,
        collapsedByPadding: false,
      };
      if (cut.collapsedByPadding && !cut.userOverride) {
        updated.enabled = shouldAiCutBeEnabled(updated, cfg);
      }
      return updated;
    }

    // Gap fully consumed by generous pre/post breathing room: collapse cleanly without losing rawStart/rawEnd
    const mid = (rawStart + rawEnd) / 2;
    const phStart = Math.max(0, Math.min(durationSec - 0.3, mid - 0.15));
    const phEnd = Math.min(durationSec, phStart + 0.3);
    return {
      ...cut,
      start: Number(phStart.toFixed(2)),
      end: Number(phEnd.toFixed(2)),
      rawStart,
      rawEnd,
      enabled: false,
      collapsedByPadding: true,
    };
  });

  return result;
}
