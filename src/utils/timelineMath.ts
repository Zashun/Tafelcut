import type {
  AudioTrackInfo,
  ContainerFormat,
  CutCategory,
  CutSegment,
  EpisodeSizeEstimate,
  EpisodeSplit,
  ExportConfig,
  ProjectState,
  RedZone,
  SizeEstimateResult,
} from '../types/project';

export interface TimeInterval {
  start: number;
  end: number;
}

export interface EffectiveCutInterval extends TimeInterval {
  sourceCutId: string;
  category: CutCategory;
  source: 'ai' | 'manual';
}

export interface EffectiveCutsResult {
  intervals: EffectiveCutInterval[];
  protectedCutIds: Set<string>;
  fullyProtectedCutIds: Set<string>;
}

export interface ProjectStats {
  originalDurationSec: number;
  netDurationSec: number;
  savedDurationSec: number;
  savedPercent: number;
  activeCutCount: number;
  disabledCutCount: number;
  manualCutCount: number;
  redZoneCount: number;
  episodeCount: number;
}

export interface ComputedEpisode {
  index: number;
  splitId: string | null;
  title: string;
  reason: string;
  originalStart: number;
  originalEnd: number;
  netDurationSec: number;
  cutCount: number;
  keepIntervals: TimeInterval[];
  filename: string;
}

export function defaultTrackNeedsIsolation(
  track: AudioTrackInfo,
  totalTrackCount: number
): boolean {
  return (
    totalTrackCount <= 1 ||
    track.isMixSum ||
    track.role === 'mixed' ||
    track.role === 'game' ||
    (track.silencePercent ?? 0) < 25
  );
}

export const CATEGORY_LABELS: Record<CutCategory, string> = {
  pause: 'Sprechpause / Leerlauf',
  off_topic: 'Off-Topic',
  private_talk: 'Privatgespräch',
  inventory_menu: 'Inventar / Menü',
  afk_loading: 'AFK / Ladescreen',
  tech_issue: 'Technik / OBS-Panne',
  repetition: 'Wiederholung',
  manual: 'Manueller Schnitt',
};

function mergeIntervals(intervals: TimeInterval[]): TimeInterval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals]
    .filter((i) => i.end > i.start + 0.01)
    .sort((a, b) => a.start - b.start);
  if (sorted.length === 0) return [];

  const merged: TimeInterval[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    if (curr.start <= prev.end + 0.001) {
      prev.end = Math.max(prev.end, curr.end);
    } else {
      merged.push({ ...curr });
    }
  }
  return merged;
}

/**
 * Subtract a list of RedZone intervals from a single [start, end] interval.
 */
function subtractZones(interval: TimeInterval, zones: TimeInterval[]): TimeInterval[] {
  let pieces: TimeInterval[] = [{ ...interval }];
  for (const zone of zones) {
    const nextPieces: TimeInterval[] = [];
    for (const p of pieces) {
      if (zone.end <= p.start || zone.start >= p.end) {
        nextPieces.push(p);
      } else {
        if (zone.start > p.start + 0.01) {
          nextPieces.push({ start: p.start, end: zone.start });
        }
        if (zone.end < p.end - 0.01) {
          nextPieces.push({ start: zone.end, end: p.end });
        }
      }
    }
    pieces = nextPieces;
  }
  return pieces;
}

/**
 * Computes effective cut intervals after clipping/splitting every enabled cut
 * against all Red Zones so nothing inside a Red Zone is ever cut.
 */
export function computeEffectiveCuts(
  cuts: CutSegment[],
  redZones: RedZone[]
): EffectiveCutsResult {
  const mergedZones = mergeIntervals(
    redZones.map((rz) => ({
      start: Math.min(rz.start, rz.end),
      end: Math.max(rz.start, rz.end),
    }))
  );

  const intervals: EffectiveCutInterval[] = [];
  const protectedCutIds = new Set<string>();
  const fullyProtectedCutIds = new Set<string>();

  for (const cut of cuts) {
    if (!cut.enabled) continue;
    const rawStart = Math.min(cut.start, cut.end);
    const rawEnd = Math.max(cut.start, cut.end);
    if (rawEnd - rawStart <= 0.01) continue;

    const remaining = subtractZones({ start: rawStart, end: rawEnd }, mergedZones);
    const remainingDur = remaining.reduce((sum, r) => sum + (r.end - r.start), 0);
    const rawDur = rawEnd - rawStart;

    if (remainingDur < rawDur - 0.01) {
      protectedCutIds.add(cut.id);
    }
    if (remaining.length === 0) {
      fullyProtectedCutIds.add(cut.id);
    }

    for (const r of remaining) {
      intervals.push({
        start: r.start,
        end: r.end,
        sourceCutId: cut.id,
        category: cut.category,
        source: cut.source,
      });
    }
  }

  intervals.sort((a, b) => a.start - b.start);
  return { intervals, protectedCutIds, fullyProtectedCutIds };
}

/**
 * Returns sorted non-overlapping [start, end] keep intervals inside [rangeStart, rangeEnd].
 */
export function computeKeepIntervals(
  durationSec: number,
  cuts: CutSegment[],
  redZones: RedZone[],
  rangeStart = 0,
  rangeEnd = durationSec
): TimeInterval[] {
  const clampedStart = Math.max(0, rangeStart);
  const clampedEnd = Math.min(durationSec, rangeEnd);
  if (clampedEnd <= clampedStart) return [];

  const { intervals } = computeEffectiveCuts(cuts, redZones);
  const mergedCuts = mergeIntervals(
    intervals
      .filter((c) => c.end > clampedStart && c.start < clampedEnd)
      .map((c) => ({
        start: Math.max(clampedStart, c.start),
        end: Math.min(clampedEnd, c.end),
      }))
  );

  const keeps: TimeInterval[] = [];
  let cursor = clampedStart;
  for (const cut of mergedCuts) {
    if (cut.start > cursor + 0.01) {
      keeps.push({ start: cursor, end: cut.start });
    }
    cursor = Math.max(cursor, cut.end);
  }
  if (clampedEnd > cursor + 0.01) {
    keeps.push({ start: cursor, end: clampedEnd });
  }
  return keeps;
}

export function computeProjectStats(
  durationSec: number,
  cuts: CutSegment[],
  redZones: RedZone[],
  episodeSplits: EpisodeSplit[] = []
): ProjectStats {
  const safeDuration = Math.max(0, durationSec);
  const keeps = computeKeepIntervals(safeDuration, cuts, redZones);
  const netDurationSec = keeps.reduce((sum, k) => sum + (k.end - k.start), 0);
  const savedDurationSec = Math.max(0, safeDuration - netDurationSec);
  const savedPercent =
    safeDuration > 0 ? Math.min(100, (savedDurationSec / safeDuration) * 100) : 0;

  let activeCutCount = 0;
  let disabledCutCount = 0;
  let manualCutCount = 0;

  for (const c of cuts) {
    if (c.enabled) {
      activeCutCount++;
      if (c.source === 'manual') manualCutCount++;
    } else {
      disabledCutCount++;
    }
  }

  return {
    originalDurationSec: safeDuration,
    netDurationSec,
    savedDurationSec,
    savedPercent,
    activeCutCount,
    disabledCutCount,
    manualCutCount,
    redZoneCount: redZones.length,
    episodeCount: episodeSplits.length + 1,
  };
}

export function formatEpisodeFilename(
  template: string,
  projectName: string,
  episodeIndex: number,
  container: ContainerFormat,
  isSingleMode: boolean
): string {
  const safeProject =
    projectName
      .replace(/[\\/:*?"<>|]+/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'Tafelcut_Projekt';

  if (isSingleMode) {
    return `${safeProject}_Vorschnitt.${container}`;
  }

  const num2 = String(episodeIndex).padStart(2, '0');
  let base = template.trim() || '{Projekt}_Folge_{01}';
  base = base
    .replace(/\{Projekt\}/gi, safeProject)
    .replace(/\{01\}/g, num2)
    .replace(/\{1\}/g, String(episodeIndex));
  if (!base.toLowerCase().endsWith(`.${container}`)) {
    base = `${base}.${container}`;
  }
  return base;
}

/**
 * Maps a net timeline position (excluding cuts, respecting Red Zones) back to
 * the exact original video timestamp.
 */
export function netTimeToOriginalTime(
  netTargetSec: number,
  keepIntervals: TimeInterval[],
  durationSec: number
): number {
  if (keepIntervals.length === 0) {
    return Math.max(0, Math.min(durationSec, netTargetSec));
  }
  let acc = 0;
  for (const k of keepIntervals) {
    const len = k.end - k.start;
    if (acc + len >= netTargetSec) {
      return k.start + (netTargetSec - acc);
    }
    acc += len;
  }
  return keepIntervals[keepIntervals.length - 1].end;
}

/**
 * Computes evenly balanced episode splits strictly on NET duration (without cut scenes).
 * - `by_count`: splits total net duration equally into `desiredEpisodeCount` parts.
 * - `by_duration`: calculates `Math.ceil(totalNet / targetSec)` to prevent tiny leftover stubs
 *   and distributes net duration evenly across those episodes.
 */
export function computeBalancedEpisodeSplits(
  durationSec: number,
  cuts: CutSegment[],
  redZones: RedZone[],
  splitMode: 'by_count' | 'by_duration',
  desiredEpisodeCount: number,
  targetEpisodeMin: number
): EpisodeSplit[] {
  const keeps = computeKeepIntervals(durationSec, cuts, redZones, 0, durationSec);
  const totalNetSec = keeps.reduce((sum, k) => sum + (k.end - k.start), 0);
  if (totalNetSec < 30) return [];

  const targetSec = Math.max(60, targetEpisodeMin * 60);
  const epCount =
    splitMode === 'by_count'
      ? Math.max(1, Math.round(desiredEpisodeCount))
      : Math.max(1, Math.ceil(totalNetSec / targetSec));

  if (epCount <= 1) return [];
  const idealNetPerEp = totalNetSec / epCount;
  const splits: EpisodeSplit[] = [];

  for (let k = 1; k < epCount; k++) {
    const netPos = k * idealNetPerEp;
    const origTime = netTimeToOriginalTime(netPos, keeps, durationSec);
    splits.push({
      id: `ep-bal-${k}`,
      time: Number(origTime.toFixed(2)),
      title: `Folge ${k}`,
      reason: `Gleichmäßige Netto-Aufteilung (Ø ${formatDurationHuman(idealNetPerEp)} pro Folge)`,
      source: 'ai',
    });
  }

  return splits;
}

export function computeEpisodes(
  durationSec: number,
  cuts: CutSegment[],
  redZones: RedZone[],
  episodeSplits: EpisodeSplit[],
  projectName: string,
  filenameTemplate: string,
  container: ContainerFormat,
  mode: 'single' | 'episodes'
): ComputedEpisode[] {
  const safeDuration = Math.max(0, durationSec);
  if (mode === 'single') {
    const keeps = computeKeepIntervals(safeDuration, cuts, redZones, 0, safeDuration);
    const netDurationSec = keeps.reduce((s, k) => s + (k.end - k.start), 0);
    const { intervals } = computeEffectiveCuts(cuts, redZones);
    return [
      {
        index: 1,
        splitId: null,
        title: `${projectName} (Gesamtvideo)`,
        reason: 'Kompletter Vorschnitt in einer Ausgabedatei',
        originalStart: 0,
        originalEnd: safeDuration,
        netDurationSec,
        cutCount: intervals.length,
        keepIntervals: keeps,
        filename: formatEpisodeFilename(filenameTemplate, projectName, 1, container, true),
      },
    ];
  }

  const validSplits = [...episodeSplits]
    .filter((s) => s.time > 5 && s.time < safeDuration - 5)
    .sort((a, b) => a.time - b.time);

  const boundaries: Array<{ time: number; split: EpisodeSplit | null }> = [
    ...validSplits.map((s) => ({ time: s.time, split: s })),
    { time: safeDuration, split: null },
  ];

  const { intervals: effectiveCuts } = computeEffectiveCuts(cuts, redZones);
  const episodes: ComputedEpisode[] = [];
  let prevTime = 0;

  boundaries.forEach((b, idx) => {
    const epIndex = idx + 1;
    const keeps = computeKeepIntervals(safeDuration, cuts, redZones, prevTime, b.time);
    const netDurationSec = keeps.reduce((s, k) => s + (k.end - k.start), 0);
    const epCutCount = effectiveCuts.filter(
      (c) => c.end > prevTime && c.start < b.time
    ).length;

    const title =
      b.split?.title?.trim() ||
      (b.split ? `Folge ${epIndex}` : `Folge ${epIndex} (Finale)`);
    const reason =
      b.split?.reason?.trim() ||
      (idx === boundaries.length - 1
        ? 'Aufnahme-Ende'
        : 'Manuelle Folgen-Trennlinie');

    episodes.push({
      index: epIndex,
      splitId: b.split?.id ?? null,
      title,
      reason,
      originalStart: prevTime,
      originalEnd: b.time,
      netDurationSec,
      cutCount: epCutCount,
      keepIntervals: keeps,
      filename: formatEpisodeFilename(
        filenameTemplate,
        projectName,
        epIndex,
        container,
        false
      ),
    });

    prevTime = b.time;
  });

  return episodes;
}

export function estimateSizesClientSide(
  episodes: ComputedEpisode[],
  exportConfig: ExportConfig,
  sourceVideoBitrateKbps: number,
  audioTrackCount: number,
  measuredCqpKbps?: number
): SizeEstimateResult {
  let videoKbps = 12000;
  let method: SizeEstimateResult['method'] = 'heuristic';

  if (exportConfig.videoCodec === 'copy') {
    videoKbps = Math.max(1500, sourceVideoBitrateKbps || 18000);
    method = 'exact_bitrate';
  } else if (exportConfig.rateControl === 'cbr') {
    videoKbps = exportConfig.targetBitrateMbps * 1000;
    method = 'exact_bitrate';
  } else if (exportConfig.rateControl === 'vbr') {
    videoKbps = exportConfig.targetBitrateMbps * 1000;
    method = 'exact_bitrate';
  } else if (measuredCqpKbps && measuredCqpKbps > 0) {
    videoKbps = measuredCqpKbps;
    method = 'cqp_probe_samples';
  } else {
    // Realistic NVENC CQP heuristic anchored around CQP 23
    const baseKbps =
      exportConfig.videoCodec === 'hevc_nvenc'
        ? 8600
        : exportConfig.videoCodec === 'av1_nvenc'
          ? 7400
          : 13200;
    const qpDelta = 23 - exportConfig.cqpValue;
    videoKbps = Math.max(1200, Math.round(baseKbps * Math.pow(1.13, qpDelta)));
  }

  let audioKbps = 320;
  if (exportConfig.audioHandling === 'keep_all') {
    audioKbps = Math.max(1, audioTrackCount) * 256;
  } else if (exportConfig.audioHandling === 'separate_wavs') {
    // 48kHz 16-bit stereo PCM = 1536 kbps per track + 320 kbps muxed AAC
    audioKbps = 320 + Math.max(1, audioTrackCount) * 1536;
  }

  const totalKbps = videoKbps + audioKbps;
  const epEstimates: EpisodeSizeEstimate[] = episodes.map((ep) => {
    const bytes = Math.round((ep.netDurationSec * totalKbps * 1000) / 8);
    return {
      episodeIndex: ep.index,
      title: ep.title,
      filename: ep.filename,
      netDurationSec: ep.netDurationSec,
      estimatedBytes: bytes,
    };
  });

  const totalBytes = epEstimates.reduce((s, e) => s + e.estimatedBytes, 0);

  return {
    method,
    estimatedVideoKbps: videoKbps,
    estimatedAudioKbps: audioKbps,
    episodes: epEstimates,
    totalBytes,
  };
}

export function formatTimecode(sec: number, fps = 30, includeFrames = false): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const totalSec = Math.floor(safe);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const hh = String(hours).padStart(2, '0');
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (!includeFrames) {
    return `${hh}:${mm}:${ss}`;
  }
  const frames = Math.min(Math.max(0, Math.floor((safe - totalSec) * fps)), Math.max(1, Math.round(fps)) - 1);
  return `${hh}:${mm}:${ss}:${String(frames).padStart(2, '0')}`;
}

export function formatTimecodeShort(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatDurationHuman(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  if (safe < 60) {
    return `${safe.toFixed(1)}s`;
  }
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.round(safe % 60);
  if (hours > 0) {
    return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  }
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(0)} MB`;
}

export function parseTimecode(input: string): number | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Number(trimmed);
  }
  const parts = trimmed.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    return parts[0] * 60 + parts[1];
  }
  if (parts.length === 3) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildFcpxml(project: ProjectState): string {
  const fps = Math.max(1, Math.round(project.fps || 30));
  const keeps = computeKeepIntervals(project.durationSec, project.cuts, project.redZones);
  const totalNetFrames = keeps.reduce(
    (sum, k) => sum + Math.max(1, Math.round((k.end - k.start) * fps)),
    0
  );
  const totalSrcFrames = Math.max(1, Math.round(project.durationSec * fps));

  let timelineFrameOffset = 0;
  const clipNodes = keeps
    .map((k, idx) => {
      const startFrame = Math.round(k.start * fps);
      const durFrames = Math.max(1, Math.round((k.end - k.start) * fps));
      const offsetStr = `${timelineFrameOffset}/${fps}s`;
      const startStr = `${startFrame}/${fps}s`;
      const durStr = `${durFrames}/${fps}s`;
      timelineFrameOffset += durFrames;
      return `            <asset-clip ref="r2" offset="${offsetStr}" name="${escapeXml(project.name)}_Part_${idx + 1}" start="${startStr}" duration="${durStr}" format="r1" tcFormat="NDF"/>`;
    })
    .join('\n');

  const srcUrl = `file:///${project.sourceVideoPath.replace(/\\/g, '/').replace(/^\//, '')}`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE fcpxml>
<fcpxml version="1.10">
  <resources>
    <format id="r1" name="FFVideoFormat${project.height}p${fps}" frameDuration="1/${fps}s" width="${project.width}" height="${project.height}"/>
    <asset id="r2" name="${escapeXml(project.name)}" start="0/${fps}s" duration="${totalSrcFrames}/${fps}s" hasVideo="1" hasAudio="1" format="r1">
      <media-rep kind="original-media" src="${escapeXml(srcUrl)}"/>
    </asset>
  </resources>
  <library>
    <event name="${escapeXml(project.name)}">
      <project name="${escapeXml(project.name)}_Vorschnitt">
        <sequence format="r1" duration="${totalNetFrames}/${fps}s" tcStart="0/${fps}s" tcFormat="NDF">
          <spine>
${clipNodes}
          </spine>
        </sequence>
      </project>
    </event>
  </library>
</fcpxml>
`;
}

export function buildEdl(project: ProjectState): string {
  const fps = Math.max(1, Math.round(project.fps || 30));
  const keeps = computeKeepIntervals(project.durationSec, project.cuts, project.redZones);
  const lines: string[] = [
    `TITLE: ${project.name.toUpperCase()}`,
    'FCM: NON-DROP FRAME',
    '',
  ];

  let recCursor = 0;
  keeps.forEach((k, idx) => {
    const eventNum = String(idx + 1).padStart(3, '0');
    const dur = k.end - k.start;
    const srcIn = formatTimecode(k.start, fps, true);
    const srcOut = formatTimecode(k.end, fps, true);
    const recIn = formatTimecode(recCursor, fps, true);
    const recOut = formatTimecode(recCursor + dur, fps, true);
    recCursor += dur;
    lines.push(`${eventNum}  AX       AA/V  C        ${srcIn} ${srcOut} ${recIn} ${recOut}`);
    lines.push(`* FROM CLIP NAME: ${project.name}`);
  });

  return lines.join('\n') + '\n';
}
