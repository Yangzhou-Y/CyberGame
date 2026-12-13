import type { GamePoint } from './api';

export type TrendPoint = GamePoint & { maxGapMs?: number; gapAfter?: boolean; period?: number };

export function withSamplingGaps(points: TrendPoint[], maxGapMs: number): GamePoint[] {
  return points.flatMap((point, index) => {
    const previous = points[index - 1];
    if (!previous) return [point];
    const limit = Math.max(previous.maxGapMs ?? maxGapMs, point.maxGapMs ?? maxGapMs);
    if (!previous.gapAfter && !point.gap_before && point.at - previous.at <= limit) return [point];

    const gap: GamePoint = {
      at: previous.at + Math.floor((point.at - previous.at) / 2),
      cpu: null,
      memory: null,
    };
    return [gap, point];
  });
}
