import type { AnalysisConfig, CutCategory, CutPresetId, CutSegment } from '../types/project';

export interface CutPresetMeta {
  id: CutPresetId;
  label: string;
  shortDesc: string;
  detailDesc: string;
}

export const CUT_PRESET_META: Record<CutPresetId, CutPresetMeta> = {
  gentle: {
    id: 'gentle',
    label: 'Sanft',
    shortDesc: 'Sicher & ruhig',
    detailDesc:
      'Schneidet nur sehr sichere lange Pausen (≥ 4,5 s), AFK/Ladescreens, Technik-Pannen und klare RL-Privatgespräche.',
  },
  balanced: {
    id: 'balanced',
    label: 'Ausgewogen',
    shortDesc: 'Standard',
    detailDesc:
      'Zusätzlich längeres Off-Topic (≥ 12 s), normale Pausen und stummes Menü-Sortieren – Tutorials & InGame bleiben geschützt.',
  },
  tight: {
    id: 'tight',
    label: 'Straff',
    shortDesc: 'Dynamisch',
    detailDesc:
      'YouTube-Tempo: kürzere Pausen (ab 2,0 s), kürzeres Off-Topic und Wiederholungen/Versprecher.',
  },
};

export const CUT_PRESET_ORDER: CutPresetId[] = ['gentle', 'balanced', 'tight'];

export function classifyCutPresetTier(
  cut: Pick<CutSegment, 'category' | 'start' | 'end' | 'confidence'>,
  cfg: AnalysisConfig
): CutPresetId {
  const dur = Math.max(0, cut.end - cut.start);
  const conf = cut.confidence ?? 0.8;
  const minPause = cfg.minPauseSec ?? 3.5;
  const minOffTopic = cfg.minOffTopicSec ?? 12;

  const isGentle =
    conf >= 0.85 &&
    ((cut.category === 'pause' && dur >= Math.max(4.5, minPause)) ||
      ((cut.category === 'afk_loading' || cut.category === 'tech_issue') && dur >= 3.0) ||
      (cut.category === 'private_talk' && dur >= 5.0));

  if (isGentle) return 'gentle';

  const isBalanced =
    conf >= 0.75 &&
    ((cut.category === 'pause' && dur >= minPause) ||
      (cut.category === 'private_talk' && dur >= 3.0) ||
      (cut.category === 'off_topic' && dur >= Math.max(10.0, minOffTopic)) ||
      (cut.category === 'inventory_menu' && dur >= 6.0) ||
      ((cut.category === 'afk_loading' || cut.category === 'tech_issue') && dur >= 2.0));

  if (isBalanced) return 'balanced';

  return 'tight';
}

export function meetsTightMinimum(
  cut: Pick<CutSegment, 'category' | 'start' | 'end' | 'confidence'>
): boolean {
  const dur = Math.max(0, cut.end - cut.start);
  const conf = cut.confidence ?? 0.8;
  if (conf < 0.65) return false;

  switch (cut.category) {
    case 'pause':
      return dur >= 2.0;
    case 'off_topic':
      return dur >= 5.0;
    case 'inventory_menu':
      return dur >= 3.0;
    case 'repetition':
      return dur >= 2.0;
    case 'private_talk':
    case 'afk_loading':
    case 'tech_issue':
      return dur >= 1.5;
    case 'manual':
      return true;
  }
}

export function isCategoryEnabled(category: CutCategory, cfg: AnalysisConfig): boolean {
  switch (category) {
    case 'pause':
      return cfg.removePauses ?? true;
    case 'private_talk':
      return cfg.removePrivateTalk;
    case 'off_topic':
      return cfg.removeOffTopic;
    case 'inventory_menu':
    case 'afk_loading':
      return cfg.detectMenuAfk;
    case 'tech_issue':
      return cfg.removeTechIssues ?? true;
    case 'repetition':
      return cfg.removeRepetitions ?? true;
    case 'manual':
      return true;
  }
}

export function shouldAiCutBeEnabled(cut: CutSegment, cfg: AnalysisConfig): boolean {
  if (cut.source === 'manual') return cut.enabled;
  if (cut.visualKept) return false;
  if (!isCategoryEnabled(cut.category, cfg)) return false;

  const preset: CutPresetId = cfg.cutPreset ?? 'balanced';
  const tier = classifyCutPresetTier(cut, cfg);

  if (preset === 'gentle') {
    return tier === 'gentle';
  }
  if (preset === 'balanced') {
    return tier === 'gentle' || tier === 'balanced';
  }
  return meetsTightMinimum(cut);
}

export function recomputeCutsForConfig(
  cuts: CutSegment[],
  cfg: AnalysisConfig,
  resetOverrides = false
): CutSegment[] {
  return cuts.map((cut) => {
    if (cut.source === 'manual') {
      return cut;
    }
    const tier = classifyCutPresetTier(cut, cfg);
    if (cut.userOverride && !resetOverrides) {
      return { ...cut, presetTier: tier };
    }
    return {
      ...cut,
      presetTier: tier,
      enabled: shouldAiCutBeEnabled(cut, cfg),
      userOverride: resetOverrides ? false : cut.userOverride,
    };
  });
}

export const LIVE_CUT_FILTER_KEYS: Array<keyof AnalysisConfig> = [
  'cutPreset',
  'removePauses',
  'removeOffTopic',
  'removePrivateTalk',
  'detectMenuAfk',
  'removeTechIssues',
  'removeRepetitions',
  'minPauseSec',
  'minOffTopicSec',
];
