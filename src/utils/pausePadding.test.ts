import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ANALYSIS_CONFIG,
  type AnalysisConfig,
  type CutSegment,
  type TranscriptSegment,
} from '../types/project';
import { applyPausePaddingToCuts } from './pausePadding';

const cfg: AnalysisConfig = {
  ...DEFAULT_ANALYSIS_CONFIG,
  prePaddingMs: 300,
  postPaddingMs: 400,
  minPauseSec: 3.5,
  cutPreset: 'balanced',
};

const transcript: TranscriptSegment[] = [
  {
    id: 't1',
    start: 10,
    end: 15,
    text: 'Hallo',
    rmsDb: -18,
    pauseBeforeSec: 0,
    words: [{ word: 'Hallo', start: 10, end: 15 }],
  },
  {
    id: 't2',
    start: 21,
    end: 25,
    text: 'Weiter',
    rmsDb: -18,
    pauseBeforeSec: 6,
    words: [{ word: 'Weiter', start: 21, end: 25 }],
  },
  {
    id: 't3',
    start: 100,
    end: 104,
    text: 'Später',
    rmsDb: -18,
    pauseBeforeSec: 75,
    words: [{ word: 'Später', start: 100, end: 104 }],
  },
  {
    id: 't4',
    start: 112,
    end: 115,
    text: 'Ende',
    rmsDb: -18,
    pauseBeforeSec: 8,
    words: [{ word: 'Ende', start: 112, end: 115 }],
  },
];

function makePause(id: string, start: number, end: number, extra: Partial<CutSegment> = {}): CutSegment {
  return {
    id,
    start,
    end,
    category: 'pause',
    source: 'ai',
    enabled: true,
    confidence: 0.91,
    reason: 'Pause',
    ...extra,
  };
}

describe('pausePadding', () => {
  it('adjusts pause boundaries losslessly forward and backward relative to word bounds', () => {
    const initial = [makePause('p1', 15.3, 20.6)];

    const wide = applyPausePaddingToCuts(initial, transcript, cfg, 1.5, 1.5, null, 200);
    expect(wide[0].rawStart).toBe(15);
    expect(wide[0].rawEnd).toBe(21);
    expect(wide[0].start).toBe(16.5);
    expect(wide[0].end).toBe(19.5);
    expect(wide[0].enabled).toBe(true);

    // Pull slider back to 0.5s — restores cleanly from rawStart/rawEnd
    const tight = applyPausePaddingToCuts(wide, transcript, cfg, 0.5, 0.5, null, 200);
    expect(tight[0].start).toBe(15.5);
    expect(tight[0].end).toBe(20.5);
    expect(tight[0].enabled).toBe(true);
  });

  it('collapses pause when padding consumes the gap and re-expands cleanly when reduced', () => {
    const initial = [makePause('p1', 15.3, 20.6)]; // 6s gap [15..21]

    const collapsed = applyPausePaddingToCuts(initial, transcript, cfg, 3.0, 3.0, null, 200);
    expect(collapsed[0].enabled).toBe(false);
    expect(collapsed[0].collapsedByPadding).toBe(true);
    expect(collapsed[0].rawStart).toBe(15);
    expect(collapsed[0].rawEnd).toBe(21);

    const restored = applyPausePaddingToCuts(collapsed, transcript, cfg, 1.0, 1.0, null, 200);
    expect(restored[0].start).toBe(16);
    expect(restored[0].end).toBe(20);
    expect(restored[0].enabled).toBe(true);
    expect(restored[0].collapsedByPadding).toBe(false);
  });

  it('protects all cuts strictly before fromSec (Playhead scope)', () => {
    const initial = [makePause('p1', 15.3, 20.6), makePause('p2', 104.3, 111.6)];

    const updated = applyPausePaddingToCuts(initial, transcript, cfg, 2.0, 2.0, 90, 200);
    // p1 untouched
    expect(updated[0].start).toBe(15.3);
    expect(updated[0].end).toBe(20.6);
    // p2 adjusted
    expect(updated[1].start).toBe(106);
    expect(updated[1].end).toBe(110);
  });

  it('never touches manual or non-pause AI cuts', () => {
    const manual: CutSegment = makePause('m1', 15.3, 20.6, { source: 'manual', category: 'manual' });
    const offTopic: CutSegment = makePause('o1', 104.3, 111.6, { category: 'off_topic' });

    const updated = applyPausePaddingToCuts([manual, offTopic], transcript, cfg, 2.0, 2.0, null, 200);
    expect(updated[0]).toEqual(manual);
    expect(updated[1]).toEqual(offTopic);
  });

  it('never overlaps a neighboring cut when expanding gap bounds (laugh-split safeguard)', () => {
    const laughReaction: CutSegment = {
      id: 'n1',
      start: 100,
      end: 104.2,
      category: 'off_topic',
      source: 'ai',
      enabled: true,
      confidence: 0.9,
      reason: 'Prev',
    };
    const pauseAfter = makePause('p2', 104.5, 111.6);

    const updated = applyPausePaddingToCuts(
      [laughReaction, pauseAfter],
      transcript,
      cfg,
      1.0,
      1.0,
      null,
      200
    );
    expect(updated[1].rawStart).toBeGreaterThanOrEqual(laughReaction.end);
    expect(updated[1].start).toBeGreaterThanOrEqual(laughReaction.end);
  });
});
