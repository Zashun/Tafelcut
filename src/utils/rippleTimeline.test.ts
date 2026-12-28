import { describe, expect, it } from 'vitest';
import type { CutSegment } from '../types/project';
import {
  buildCompactLayout,
  clampCutWithoutOverlap,
  compactToSource,
  findMergeableCutPairs,
  sourceToCompact,
} from './rippleTimeline';

function makeCut(id: string, start: number, end: number, enabled = true): CutSegment {
  return {
    id,
    start,
    end,
    category: 'pause',
    source: 'ai',
    enabled,
    confidence: 0.9,
    reason: 'Test',
  };
}

describe('rippleTimeline', () => {
  it('builds compact clips and maps source <-> compact timestamps accurately', () => {
    const cuts = [makeCut('c1', 10, 20), makeCut('c2', 40, 55)];
    const layout = buildCompactLayout(100, cuts, []);

    expect(layout.clips).toHaveLength(3);
    expect(layout.netDurationSec).toBeCloseTo(75, 2);
    expect(layout.pins).toHaveLength(2);
    expect(layout.pins[0].compactTime).toBeCloseTo(10, 2);
    expect(layout.pins[1].compactTime).toBeCloseTo(30, 2);

    expect(sourceToCompact(5, layout)).toBeCloseTo(5, 2);
    expect(sourceToCompact(25, layout)).toBeCloseTo(15, 2);
    expect(sourceToCompact(60, layout)).toBeCloseTo(35, 2);

    expect(compactToSource(5, layout)).toBeCloseTo(5, 2);
    expect(compactToSource(15, layout)).toBeCloseTo(25, 2);
    expect(compactToSource(35, layout)).toBeCloseTo(60, 2);
  });

  it('prevents cuts from overlapping neighboring cuts when dragging', () => {
    const cuts = [makeCut('c1', 10, 20), makeCut('c2', 25, 35), makeCut('c3', 50, 60)];

    // Try extending c2 left past c1.end
    const leftClamped = clampCutWithoutOverlap('c2', 15, 35, cuts, 100);
    expect(leftClamped.start).toBeGreaterThanOrEqual(20.05);

    // Try extending c2 right past c3.start
    const rightClamped = clampCutWithoutOverlap('c2', 25, 55, cuts, 100);
    expect(rightClamped.end).toBeLessThanOrEqual(49.95);
  });

  it('detects only close adjacent cuts (<= 1.0s) as consciously mergeable', () => {
    const cuts = [makeCut('c1', 10, 20), makeCut('c2', 20.4, 28), makeCut('c3', 35, 40)];
    const pairs = findMergeableCutPairs(cuts, 1.0);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].left.id).toBe('c1');
    expect(pairs[0].right.id).toBe('c2');
  });
});
