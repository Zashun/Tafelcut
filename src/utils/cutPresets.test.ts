import { describe, expect, it } from 'vitest';
import { DEFAULT_ANALYSIS_CONFIG, type AnalysisConfig, type CutSegment } from '../types/project';
import {
  classifyCutPresetTier,
  recomputeCutsForConfig,
  shouldAiCutBeEnabled,
} from './cutPresets';

function makeCut(overrides: Partial<CutSegment>): CutSegment {
  return {
    id: overrides.id ?? 'c1',
    start: overrides.start ?? 10,
    end: overrides.end ?? 16,
    category: overrides.category ?? 'pause',
    source: overrides.source ?? 'ai',
    enabled: overrides.enabled ?? true,
    confidence: overrides.confidence ?? 0.9,
    reason: overrides.reason ?? 'Test',
    userOverride: overrides.userOverride,
    visualKept: overrides.visualKept,
  };
}

describe('cutPresets', () => {
  const baseCfg: AnalysisConfig = {
    ...DEFAULT_ANALYSIS_CONFIG,
    minPauseSec: 3.5,
    minOffTopicSec: 12,
    cutPreset: 'balanced',
  };

  it('classifies tiers accurately for gentle, balanced, and tight cuts', () => {
    const longPause = makeCut({ category: 'pause', start: 0, end: 5.5, confidence: 0.91 });
    const midPause = makeCut({ category: 'pause', start: 0, end: 3.8, confidence: 0.85 });
    const shortPause = makeCut({ category: 'pause', start: 0, end: 2.4, confidence: 0.9 });
    const techCut = makeCut({ category: 'tech_issue', start: 0, end: 4.0, confidence: 0.88 });
    const offTopicLong = makeCut({ category: 'off_topic', start: 0, end: 15.0, confidence: 0.8 });
    const offTopicShort = makeCut({ category: 'off_topic', start: 0, end: 7.0, confidence: 0.72 });

    expect(classifyCutPresetTier(longPause, baseCfg)).toBe('gentle');
    expect(classifyCutPresetTier(midPause, baseCfg)).toBe('balanced');
    expect(classifyCutPresetTier(shortPause, baseCfg)).toBe('tight');
    expect(classifyCutPresetTier(techCut, baseCfg)).toBe('gentle');
    expect(classifyCutPresetTier(offTopicLong, baseCfg)).toBe('balanced');
    expect(classifyCutPresetTier(offTopicShort, baseCfg)).toBe('tight');
  });

  it('switches enabled flags live across gentle, balanced, and tight presets', () => {
    const cuts = [
      makeCut({ id: 'long', category: 'pause', start: 0, end: 6, confidence: 0.92 }),
      makeCut({ id: 'mid', category: 'off_topic', start: 20, end: 35, confidence: 0.82 }),
      makeCut({ id: 'short', category: 'repetition', start: 50, end: 54, confidence: 0.72 }),
      makeCut({ id: 'lowconf', category: 'off_topic', start: 60, end: 68, confidence: 0.5 }),
    ];

    const gentle = recomputeCutsForConfig(cuts, { ...baseCfg, cutPreset: 'gentle' });
    expect(gentle.map((c) => c.enabled)).toEqual([true, false, false, false]);

    const balanced = recomputeCutsForConfig(cuts, { ...baseCfg, cutPreset: 'balanced' });
    expect(balanced.map((c) => c.enabled)).toEqual([true, true, false, false]);

    const tight = recomputeCutsForConfig(cuts, { ...baseCfg, cutPreset: 'tight' });
    expect(tight.map((c) => c.enabled)).toEqual([true, true, true, false]);
  });

  it('respects category toggles immediately', () => {
    const offTopic = makeCut({ category: 'off_topic', start: 0, end: 20, confidence: 0.92 });
    const menuCut = makeCut({ category: 'inventory_menu', start: 0, end: 12, confidence: 0.9 });
    const pauseCut = makeCut({ category: 'pause', start: 0, end: 8, confidence: 0.9 });

    expect(shouldAiCutBeEnabled(offTopic, { ...baseCfg, removeOffTopic: false })).toBe(false);
    expect(shouldAiCutBeEnabled(menuCut, { ...baseCfg, detectMenuAfk: false })).toBe(false);
    expect(shouldAiCutBeEnabled(pauseCut, { ...baseCfg, removePauses: false })).toBe(false);
  });

  it('protects userOverride and manual cuts until resetOverrides is true', () => {
    const manual = makeCut({ id: 'm1', source: 'manual', category: 'manual', enabled: true });
    const overridden = makeCut({
      id: 'o1',
      source: 'ai',
      category: 'pause',
      start: 0,
      end: 10,
      confidence: 0.95,
      enabled: false,
      userOverride: true,
    });

    const afterSwitch = recomputeCutsForConfig(
      [manual, overridden],
      { ...baseCfg, cutPreset: 'tight' },
      false
    );
    expect(afterSwitch[0].enabled).toBe(true);
    expect(afterSwitch[1].enabled).toBe(false);
    expect(afterSwitch[1].userOverride).toBe(true);

    const afterReset = recomputeCutsForConfig(
      [manual, overridden],
      { ...baseCfg, cutPreset: 'tight' },
      true
    );
    expect(afterReset[0].enabled).toBe(true);
    expect(afterReset[1].enabled).toBe(true);
    expect(afterReset[1].userOverride).toBe(false);
  });

  it('never auto-enables cuts marked visualKept by Stage 5', () => {
    const kept = makeCut({
      category: 'off_topic',
      start: 0,
      end: 25,
      confidence: 0.95,
      visualKept: true,
      enabled: false,
    });
    expect(shouldAiCutBeEnabled(kept, { ...baseCfg, cutPreset: 'tight' })).toBe(false);
  });

  it('reacts live when minPauseSec slider changes', () => {
    const pause4s = makeCut({ category: 'pause', start: 0, end: 4.0, confidence: 0.9 });
    expect(shouldAiCutBeEnabled(pause4s, { ...baseCfg, minPauseSec: 3.5 })).toBe(true);
    expect(shouldAiCutBeEnabled(pause4s, { ...baseCfg, minPauseSec: 5.0 })).toBe(false);
  });
});
