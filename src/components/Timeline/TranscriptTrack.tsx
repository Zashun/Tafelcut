import type { TranscriptSegment } from '../../types/project';
import {
  sourceToCompact,
  type CompactTimelineLayout,
} from '../../utils/rippleTimeline';

interface TranscriptTrackProps {
  transcript: TranscriptSegment[];
  zoomPxPerSec: number;
  scrollLeft: number;
  viewportWidth: number;
  playheadSec: number;
  viewMode: 'compact' | 'source';
  compactLayout?: CompactTimelineLayout;
  onSeek: (sec: number) => void;
}

export function TranscriptTrack({
  transcript,
  zoomPxPerSec,
  scrollLeft,
  viewportWidth,
  playheadSec,
  viewMode,
  compactLayout,
  onSeek,
}: TranscriptTrackProps) {
  const startVisiblePx = Math.max(0, scrollLeft - 220);
  const endVisiblePx = scrollLeft + viewportWidth + 220;
  const showWordChips = zoomPxPerSec >= 18;

  const items: Array<{ seg: TranscriptSegment; left: number; width: number }> = [];

  if (viewMode === 'compact' && compactLayout) {
    const visStartCompact = startVisiblePx / zoomPxPerSec;
    const visEndCompact = endVisiblePx / zoomPxPerSec;

    for (const seg of transcript) {
      const cStart = sourceToCompact(seg.start, compactLayout);
      const cEnd = sourceToCompact(seg.end, compactLayout);
      // Skip segments that were completely cut out in compact view
      if (cEnd - cStart < 0.08) continue;
      if (cEnd < visStartCompact || cStart > visEndCompact) continue;
      items.push({
        seg,
        left: cStart * zoomPxPerSec - scrollLeft,
        width: Math.max(26, (cEnd - cStart) * zoomPxPerSec),
      });
    }
  } else {
    const startSec = startVisiblePx / zoomPxPerSec;
    const endSec = endVisiblePx / zoomPxPerSec;
    for (const seg of transcript) {
      if (seg.end < startSec || seg.start > endSec) continue;
      items.push({
        seg,
        left: seg.start * zoomPxPerSec - scrollLeft,
        width: Math.max(28, (seg.end - seg.start) * zoomPxPerSec),
      });
    }
  }

  return (
    <div className="relative h-11 w-full bg-[#0d1017] overflow-hidden">
      {items.map(({ seg, left, width }) => {
        const isActive = playheadSec >= seg.start && playheadSec <= seg.end;
        return (
          <div
            key={seg.id}
            onClick={(e) => {
              e.stopPropagation();
              onSeek(seg.start);
            }}
            title={`${seg.text} (${seg.rmsDb.toFixed(1)} dBFS)`}
            style={{ left, width }}
            className={`absolute top-1.5 h-8 rounded px-1.5 py-0.5 text-[10px] leading-tight overflow-hidden border transition-colors cursor-pointer ${
              isActive
                ? 'bg-sky-500/20 border-sky-400/60 text-sky-100'
                : 'bg-[#151a25] border-[#262f42] text-slate-300 hover:border-slate-500'
            }`}
          >
            {showWordChips && seg.words.length > 0 ? (
              <div className="flex items-center gap-1 h-full overflow-hidden whitespace-nowrap">
                {seg.words.map((w, idx) => {
                  const wordActive = playheadSec >= w.start && playheadSec <= w.end;
                  return (
                    <span
                      key={`${seg.id}-w-${idx}`}
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onSeek(w.start);
                      }}
                      className={`px-1 rounded ${
                        wordActive ? 'bg-sky-500 text-white font-semibold' : 'text-slate-300'
                      }`}
                    >
                      {w.word}
                    </span>
                  );
                })}
              </div>
            ) : (
              <div className="truncate leading-6">{seg.text}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
