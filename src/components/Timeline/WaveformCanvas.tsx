import { useEffect, useMemo, useRef } from 'react';
import type { EffectiveCutInterval } from '../../utils/timelineMath';
import type { RedZone } from '../../types/project';

interface WaveformCanvasProps {
  peaks: number[];
  sampleRateHz: number;
  durationSec: number;
  zoomPxPerSec: number;
  scrollLeft: number;
  viewportWidth: number;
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
  audioSourceMode,
  effectiveCuts,
  redZones,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Dynamic 98th-percentile peak normalization so even quiet (-18 dB) mic tracks fill ~88% height
  const referencePeak = useMemo(() => {
    if (peaks.length === 0) return 1.0;
    const stride = Math.max(1, Math.floor(peaks.length / 4000));
    const sample: number[] = [];
    for (let i = 0; i < peaks.length; i += stride) {
      if (peaks[i] > 0.002) sample.push(peaks[i]);
    }
    if (sample.length === 0) return 0.1;
    sample.sort((a, b) => a - b);
    const p98 = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.98))];
    return Math.max(0.05, p98);
  }, [peaks]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = Math.max(100, Math.floor(viewportWidth));
    const height = 56;
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    if (peaks.length === 0 || durationSec <= 0) return;

    const barStep = 2;
    const maxDrawHeight = (height - 6) * 0.9;
    const baseColor = audioSourceMode === 'vocals' ? '#a855f7' : '#38bdf8';
    const cutColor = 'rgba(239, 68, 68, 0.45)';
    const rzColor = 'rgba(16, 185, 129, 0.9)';

    for (let x = 0; x < width; x += barStep) {
      const tStart = (scrollLeft + x) / zoomPxPerSec;
      const tEnd = (scrollLeft + x + barStep) / zoomPxPerSec;
      if (tStart > durationSec) break;
      if (tEnd < 0) continue;

      const idxStart = Math.max(0, Math.floor(tStart * sampleRateHz));
      const idxEnd = Math.min(peaks.length - 1, Math.max(idxStart, Math.floor(tEnd * sampleRateHz)));
      let maxAmp = 0;
      for (let i = idxStart; i <= idxEnd; i++) {
        if (peaks[i] > maxAmp) maxAmp = peaks[i];
      }

      const tMid = (tStart + tEnd) * 0.5;
      const inCut = effectiveCuts.some((c) => tMid >= c.start && tMid <= c.end);
      const inRz = redZones.some((rz) => tMid >= rz.start && tMid <= rz.end);

      // Perceptual sqrt-like boost makes quiet voices clearly readable without clipping peaks
      const normalized = Math.min(1, maxAmp / referencePeak);
      const visualAmp = Math.pow(normalized, 0.62);

      ctx.fillStyle = inRz ? rzColor : inCut ? cutColor : baseColor;
      const barH = Math.max(2, visualAmp * maxDrawHeight);
      ctx.fillRect(x, midY - barH / 2, 1.5, barH);
    }
  }, [
    audioSourceMode,
    durationSec,
    effectiveCuts,
    peaks,
    redZones,
    referencePeak,
    sampleRateHz,
    scrollLeft,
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
        height: 56,
      }}
    />
  );
}
