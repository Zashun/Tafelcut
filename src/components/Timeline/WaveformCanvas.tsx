import { useEffect, useMemo, useRef } from 'react';
import type { EffectiveCutInterval } from '../../utils/timelineMath';
import type { CompactTimelineLayout } from '../../utils/rippleTimeline';
import type { RedZone } from '../../types/project';

interface WaveformCanvasProps {
  peaks: number[];
  sampleRateHz: number;
  durationSec: number;
  zoomPxPerSec: number;
  scrollLeft: number;
  viewportWidth: number;
  height: number;
  viewMode: 'compact' | 'source';
  compactLayout?: CompactTimelineLayout;
  audioSourceMode: 'original' | 'vocals';
  effectiveCuts: EffectiveCutInterval[];
  redZones: RedZone[];
}

export function WaveformCanvas({
  peaks,
  sampleRateHz,
  durationSec,
  zoomPxPerSec,
  scrollLeft,
  viewportWidth,
  height,
  viewMode,
  compactLayout,
  audioSourceMode,
  effectiveCuts,
  redZones,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Dynamic 96th-percentile peak normalization so even quiet (-18 dB) mic tracks look rich & full
  const referencePeak = useMemo(() => {
    if (peaks.length === 0) return 1.0;
    const stride = Math.max(1, Math.floor(peaks.length / 4500));
    const sample: number[] = [];
    for (let i = 0; i < peaks.length; i += stride) {
      if (peaks[i] > 0.002) sample.push(peaks[i]);
    }
    if (sample.length === 0) return 0.1;
    sample.sort((a, b) => a - b);
    const p96 = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.96))];
    return Math.max(0.04, p96);
  }, [peaks]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = Math.min(4096, Math.max(100, Math.floor(viewportWidth)));
    const h = Math.min(512, Math.max(56, Math.floor(height)));
    const dpr = Math.min(1.5, window.devicePixelRatio || 1);

    const targetW = Math.max(1, Math.floor(width * dpr));
    const targetH = Math.max(1, Math.floor(h * dpr));
    if (canvas.width !== targetW) canvas.width = targetW;
    if (canvas.height !== targetH) canvas.height = targetH;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${h}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, h);

    if (peaks.length === 0 || durationSec <= 0) return;

    const padTop = 8;
    const padBottom = 6;
    const usableH = Math.max(20, h - padTop - padBottom);
    const baselineY = h - padBottom;

    // Rich CapCut-style vertical gradient fill (bottom-anchored for maximum readability!)
    const mainGrad = ctx.createLinearGradient(0, padTop, 0, baselineY);
    if (audioSourceMode === 'vocals') {
      mainGrad.addColorStop(0, '#e879f9');
      mainGrad.addColorStop(0.45, '#a855f7');
      mainGrad.addColorStop(1, 'rgba(139, 92, 246, 0.35)');
    } else {
      mainGrad.addColorStop(0, '#67e8f9');
      mainGrad.addColorStop(0.45, '#38bdf8');
      mainGrad.addColorStop(1, 'rgba(14, 165, 233, 0.32)');
    }

    const rzGrad = ctx.createLinearGradient(0, padTop, 0, baselineY);
    rzGrad.addColorStop(0, '#6ee7b7');
    rzGrad.addColorStop(0.5, '#10b981');
    rzGrad.addColorStop(1, 'rgba(16, 185, 129, 0.32)');

    const cutGrad = ctx.createLinearGradient(0, padTop, 0, baselineY);
    cutGrad.addColorStop(0, 'rgba(248, 113, 113, 0.55)');
    cutGrad.addColorStop(1, 'rgba(239, 68, 68, 0.18)');

    const samplePeakRange = (t0: number, t1: number): number => {
      const idxStart = Math.max(0, Math.floor(t0 * sampleRateHz));
      const idxEnd = Math.min(peaks.length - 1, Math.max(idxStart, Math.floor(t1 * sampleRateHz)));
      let maxAmp = 0;
      for (let i = idxStart; i <= idxEnd; i++) {
        if (peaks[i] > maxAmp) maxAmp = peaks[i];
      }
      const norm = Math.min(1, maxAmp / referencePeak);
      return Math.pow(norm, 0.58);
    };

    const barStep = 2.5;
    const barW = 2;

    if (viewMode === 'compact' && compactLayout) {
      const visStart = scrollLeft / zoomPxPerSec;
      const visEnd = (scrollLeft + width) / zoomPxPerSec;

      for (const clip of compactLayout.clips) {
        if (clip.compactEnd < visStart || clip.compactStart > visEnd) continue;
        const xLeft = Math.max(0, clip.compactStart * zoomPxPerSec - scrollLeft);
        const xRight = Math.min(width, clip.compactEnd * zoomPxPerSec - scrollLeft);
        if (xRight - xLeft < 1) continue;

        // Subtle CapCut-style clip card interior background
        ctx.fillStyle = 'rgba(26, 35, 52, 0.55)';
        ctx.fillRect(xLeft + 1, 3, Math.max(0, xRight - xLeft - 2), h - 6);

        // Draw rich bottom-anchored waveform inside this clip
        for (let x = Math.floor(xLeft); x < xRight; x += barStep) {
          const compactT0 = (scrollLeft + x) / zoomPxPerSec;
          const compactT1 = (scrollLeft + x + barStep) / zoomPxPerSec;
          const srcT0 = clip.sourceStart + Math.max(0, compactT0 - clip.compactStart);
          const srcT1 = Math.min(
            clip.sourceEnd,
            clip.sourceStart + Math.max(0, compactT1 - clip.compactStart)
          );
          if (srcT1 <= srcT0) continue;

          const amp = samplePeakRange(srcT0, srcT1);
          const tMid = (srcT0 + srcT1) * 0.5;
          const inRz = redZones.some((rz) => tMid >= rz.start && tMid <= rz.end);
          const barH = Math.max(2, amp * usableH * 0.94);

          ctx.fillStyle = inRz ? rzGrad : mainGrad;
          ctx.fillRect(x, baselineY - barH, barW, barH);
        }
      }
    } else {
      // Source (full) mode
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, baselineY);
      ctx.lineTo(width, baselineY);
      ctx.stroke();

      for (let x = 0; x < width; x += barStep) {
        const tStart = (scrollLeft + x) / zoomPxPerSec;
        const tEnd = (scrollLeft + x + barStep) / zoomPxPerSec;
        if (tStart > durationSec) break;
        if (tEnd < 0) continue;

        const amp = samplePeakRange(tStart, tEnd);
        const tMid = (tStart + tEnd) * 0.5;
        const inCut = effectiveCuts.some((c) => tMid >= c.start && tMid <= c.end);
        const inRz = redZones.some((rz) => tMid >= rz.start && tMid <= rz.end);

        ctx.fillStyle = inRz ? rzGrad : inCut ? cutGrad : mainGrad;
        const barH = Math.max(2, amp * usableH * 0.94);
        ctx.fillRect(x, baselineY - barH, barW, barH);
      }
    }
  }, [
    audioSourceMode,
    compactLayout,
    durationSec,
    effectiveCuts,
    height,
    peaks,
    redZones,
    referencePeak,
    sampleRateHz,
    scrollLeft,
    viewMode,
    viewportWidth,
    zoomPxPerSec,
  ]);

  return (
    <canvas
      ref={canvasRef}
      className="block pointer-events-none"
      style={{
        position: 'sticky',
        left: 0,
        height,
      }}
    />
  );
}
