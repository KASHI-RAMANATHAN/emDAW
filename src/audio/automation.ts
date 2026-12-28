import { AutomationPoint } from '../types/daw';

/**
 * Keeps automation breakpoints sorted chronologically, finite, clamped, and deduplicated
 * within 5ms so AudioParam scheduling never throws on non-monotonic timestamps.
 */
export function normalizeAutomationPoints(
  points: AutomationPoint[],
  minVal: number,
  maxVal: number
): AutomationPoint[] {
  const cleaned = points
    .filter((p) => Number.isFinite(p.timeSec) && Number.isFinite(p.value))
    .map((p) => ({
      timeSec: Math.max(0, p.timeSec),
      value: Math.max(minVal, Math.min(maxVal, p.value)),
    }))
    .sort((a, b) => a.timeSec - b.timeSec);

  const out: AutomationPoint[] = [];
  for (const pt of cleaned) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(pt.timeSec - prev.timeSec) < 0.005) {
      out[out.length - 1] = pt;
    } else {
      out.push(pt);
    }
  }
  return out;
}

/**
 * Linearly interpolates a track automation curve at an arbitrary timeline timestamp.
 */
export function evaluateAutomation(
  points: AutomationPoint[] | undefined,
  timeSec: number,
  fallback: number
): number {
  if (!points || points.length === 0) return fallback;
  if (points.length === 1 || timeSec <= points[0].timeSec) {
    return points[0].value;
  }
  const last = points[points.length - 1];
  if (timeSec >= last.timeSec) {
    return last.value;
  }
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (timeSec >= a.timeSec && timeSec <= b.timeSec) {
      const span = b.timeSec - a.timeSec;
      if (span <= 1e-6) return b.value;
      const t = (timeSec - a.timeSec) / span;
      return a.value + (b.value - a.value) * t;
    }
  }
  return fallback;
}

export function upsertAutomationPoint(
  points: AutomationPoint[] | undefined,
  timeSec: number,
  value: number,
  minVal: number,
  maxVal: number
): AutomationPoint[] {
  const next = [...(points ?? []), { timeSec, value }];
  return normalizeAutomationPoints(next, minVal, maxVal);
}

export function removeAutomationPoint(
  points: AutomationPoint[] | undefined,
  index: number
): AutomationPoint[] {
  if (!points) return [];
  return points.filter((_, i) => i !== index);
}

/**
 * Schedules sorted automation breakpoints onto an AudioParam starting at `originSec`.
 * Scales each breakpoint by `multiplier` (e.g. 0 when track is muted/non-soloed).
 */
export function scheduleParamAutomation(
  param: AudioParam,
  points: AutomationPoint[] | undefined,
  originCtxTime: number,
  originSec: number,
  fallbackValue: number,
  multiplier = 1
): boolean {
  if (!points || points.length === 0) return false;
  param.cancelScheduledValues(originCtxTime);

  const startVal = evaluateAutomation(points, originSec, fallbackValue) * multiplier;
  param.setValueAtTime(startVal, originCtxTime);

  for (const pt of points) {
    if (pt.timeSec <= originSec) continue;
    const when = originCtxTime + (pt.timeSec - originSec);
    param.linearRampToValueAtTime(pt.value * multiplier, when);
  }
  return true;
}
