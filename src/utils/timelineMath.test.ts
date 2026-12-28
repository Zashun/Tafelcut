import { describe, expect, it } from 'vitest';
import {
  computeBalancedEpisodeSplits,
  computeEffectiveCuts,
  computeEpisodes,
  computeKeepIntervals,
  computeProjectStats,
  defaultTrackNeedsIsolation,
  estimateSizesClientSide,
} from './timelineMath';
import {
  DEFAULT_EXPORT_CONFIG,
  type AudioTrackInfo,
  type CutSegment,
  type EpisodeSplit,
  type RedZone,
} from '../types/project';

function makeCut(id: string, start: number, end: number, enabled = true, source: 'ai' | 'manual' = 'ai'): CutSegment {
  return {
    id,
    start,
    end,
    category: source === 'manual' ? 'manual' : 'pause',
    source,
    enabled,
    confidence: 0.9,
    reason: 'Test',
  };
}

describe('timelineMath', () => {
  it('blocks a cut completely when inside a Red Zone', () => {
    const cuts = [makeCut('c1', 20, 40)];
    const redZones: RedZone[] = [{ id: 'rz1', start: 10, end: 50, label: 'Bosskampf' }];

    const res = computeEffectiveCuts(cuts, redZones);
    expect(res.intervals).toHaveLength(0);
    expect(res.protectedCutIds.has('c1')).toBe(true);
    expect(res.fullyProtectedCutIds.has('c1')).toBe(true);

    const keeps = computeKeepIntervals(100, cuts, redZones);
    expect(keeps).toEqual([{ start: 0, end: 100 }]);
  });

  it('splits a cut into two intervals when a Red Zone sits in the middle', () => {
    const cuts = [makeCut('c1', 10, 60)];
    const redZones: RedZone[] = [{ id: 'rz1', start: 25, end: 40, label: 'Dialog' }];

    const res = computeEffectiveCuts(cuts, redZones);
    expect(res.intervals.map((i) => [i.start, i.end])).toEqual([
      [10, 25],
      [40, 60],
    ]);
    expect(res.protectedCutIds.has('c1')).toBe(true);
    expect(res.fullyProtectedCutIds.has('c1')).toBe(false);

    const stats = computeProjectStats(100, cuts, redZones);
    // Cut = 15s + 20s = 35s removed; 65s kept
    expect(stats.netDurationSec).toBeCloseTo(65, 2);
    expect(stats.savedDurationSec).toBeCloseTo(35, 2);
    expect(stats.savedPercent).toBeCloseTo(35, 2);
  });

  it('merges overlapping active cuts and ignores disabled cuts', () => {
    const cuts = [
      makeCut('c1', 10, 30, true),
      makeCut('c2', 20, 40, true),
      makeCut('c3', 50, 70, false),
    ];

    const stats = computeProjectStats(100, cuts, []);
    expect(stats.netDurationSec).toBeCloseTo(70, 2);
    expect(stats.activeCutCount).toBe(2);
    expect(stats.disabledCutCount).toBe(1);
  });

  it('computes net durations and filenames across episode splits', () => {
    const cuts = [makeCut('c1', 10, 20), makeCut('c2', 70, 90)];
    const splits: EpisodeSplit[] = [
      { id: 'ep1', time: 50, title: 'Folge 1: Einstieg', reason: 'Kapitelende', source: 'ai' },
    ];

    const episodes = computeEpisodes(
      120,
      cuts,
      [],
      splits,
      'Elden Ring #14',
      '{Projekt}_Folge_{01}',
      'mp4',
      'episodes'
    );

    expect(episodes).toHaveLength(2);
    // Ep 1: [0, 50] minus [10, 20] = 40s
    expect(episodes[0].netDurationSec).toBeCloseTo(40, 2);
    expect(episodes[0].filename).toBe('Elden_Ring_#14_Folge_01.mp4');
    // Ep 2: [50, 120] minus [70, 90] = 50s
    expect(episodes[1].netDurationSec).toBeCloseTo(50, 2);
    expect(episodes[1].filename).toBe('Elden_Ring_#14_Folge_02.mp4');
  });

  it('estimates per-episode and total file sizes accurately for CBR/VBR', () => {
    const episodes = computeEpisodes(
      100,
      [],
      [],
      [{ id: 's1', time: 40, title: 'F1', reason: 'Ende', source: 'ai' }],
      'Test',
      '{Projekt}_Folge_{01}',
      'mp4',
      'episodes'
    );
    const estimate = estimateSizesClientSide(
      episodes,
      {
        ...DEFAULT_EXPORT_CONFIG,
        rateControl: 'cbr',
        targetBitrateMbps: 10,
        audioHandling: 'stereo_mixdown',
      },
      15000,
      2
    );

    expect(estimate.method).toBe('exact_bitrate');
    expect(estimate.episodes).toHaveLength(2);
    expect(estimate.totalBytes).toBe(
      estimate.episodes[0].estimatedBytes + estimate.episodes[1].estimatedBytes
    );
  });

  it('splits 24m 35s net duration evenly into 2 episodes of ~12m 18s even with large cuts', () => {
    // Gross: 40 min (2400s), Cut: 15m 25s (925s) in the first half -> Net: 24m 35s (1475s)
    const cuts = [makeCut('big-cut', 100, 1025)];
    const splits = computeBalancedEpisodeSplits(2400, cuts, [], 'by_count', 2, 15);
    expect(splits).toHaveLength(1);

    const episodes = computeEpisodes(
      2400,
      cuts,
      [],
      splits,
      'Session',
      '{Projekt}_Folge_{01}',
      'mp4',
      'episodes'
    );
    expect(episodes).toHaveLength(2);
    expect(episodes[0].netDurationSec).toBeCloseTo(737.5, 1);
    expect(episodes[1].netDurationSec).toBeCloseTo(737.5, 1);
  });

  it('prevents tiny leftover episodes when splitting 25m net by 15m target duration', () => {
    // 25 min net with 15 min target => Math.ceil(25/15) = 2 balanced episodes of 12.5m each
    const splits = computeBalancedEpisodeSplits(1500, [], [], 'by_duration', 2, 15);
    expect(splits).toHaveLength(1);

    const episodes = computeEpisodes(
      1500,
      [],
      [],
      splits,
      'Session',
      '{Projekt}_Folge_{01}',
      'mp4',
      'episodes'
    );
    expect(episodes).toHaveLength(2);
    expect(episodes[0].netDurationSec).toBeCloseTo(750, 1);
    expect(episodes[1].netDurationSec).toBeCloseTo(750, 1);
  });

  it('defaults vocal isolation ON for 1-track recordings and low-silence tracks, OFF for clean multi-track mics', () => {
    const baseTrack: AudioTrackInfo = {
      index: 0,
      streamIndex: 1,
      codec: 'aac',
      channels: 2,
      sampleRate: 48000,
      averageDb: -22,
      peakDb: -4,
      noiseFloorDb: -55,
      silencePercent: 45,
      isDuplicate: false,
      isMixSum: false,
      role: 'mic',
      humanSummary: 'Klare Stimme',
    };

    expect(defaultTrackNeedsIsolation(baseTrack, 1)).toBe(true);
    expect(defaultTrackNeedsIsolation({ ...baseTrack, silencePercent: 18 }, 3)).toBe(true);
    expect(defaultTrackNeedsIsolation(baseTrack, 3)).toBe(false);
    expect(defaultTrackNeedsIsolation({ ...baseTrack, isMixSum: true }, 3)).toBe(true);
  });
});
