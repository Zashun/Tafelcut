import type { TranscriptSegment } from '../../types/project';

interface TranscriptTrackProps {
  transcript: TranscriptSegment[];
  zoomPxPerSec: number;
  scrollLeft: number;
  viewportWidth: number;
  playheadSec: number;
  onSeek: (sec: number) => void;
}

export function TranscriptTrack({
  transcript,
  zoomPxPerSec,
  scrollLeft,
  viewportWidth,
  playheadSec,
  onSeek,
}: TranscriptTrackProps) {
  const startVisibleSec = Math.max(0, (scrollLeft - 200) / zoomPxPerSec);
  const endVisibleSec = (scrollLeft + viewportWidth + 200) / zoomPxPerSec;

  const visibleSegments = transcript.filter(
    (seg) => seg.end >= startVisibleSec && seg.start <= endVisibleSec
  );

  const showWordChips = zoomPxPerSec >= 18;

  return (
    <div className="relative h-12 w-full bg-[#0f1218] overflow-hidden">
      {visibleSegments.map((seg) => {
        const left = seg.start * zoomPxPerSec;
        const width = Math.max(28, (seg.end - seg.start) * zoomPxPerSec);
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
            className={`absolute top-1.5 h-9 rounded px-1.5 py-0.5 text-[10px] leading-tight overflow-hidden border transition-colors cursor-pointer ${
              isActive
                ? 'bg-sky-500/20 border-sky-400/60 text-sky-100'
                : 'bg-[#171c27] border-[#293145] text-slate-300 hover:border-slate-500'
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
              <div className="truncate leading-7">{seg.text}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}
