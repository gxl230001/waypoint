/**
 * Frame streaming settings. Override with EXPO_PUBLIC_VISION_* variables in
 * apps/mobile/.env (restart Expo after changing them).
 */
function envNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  const n = value === undefined || value.trim() === "" ? NaN : Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export type VisionStreamConfig = {
  /** Upper bound on frames sent per second. Real rate adapts to round trips. */
  targetFps: number;
  /** Preferred capture width in pixels; the closest camera size at or above it is used. */
  captureWidth: number;
  /** JPEG quality 0..1. */
  jpegQuality: number;
  /** Give up waiting for a frame's result after this long and send a new one. */
  responseTimeoutMs: number;
  /** Results older than this (capture to arrival) are not announced. */
  maxResultAgeMs: number;
  reconnectMinMs: number;
  reconnectMaxMs: number;
};

export const VISION_CONFIG: VisionStreamConfig = {
  targetFps: envNumber(process.env.EXPO_PUBLIC_VISION_FPS, 5, 0.5, 15),
  captureWidth: envNumber(process.env.EXPO_PUBLIC_VISION_WIDTH, 640, 320, 1920),
  jpegQuality: envNumber(process.env.EXPO_PUBLIC_VISION_JPEG_QUALITY, 0.5, 0.1, 1),
  responseTimeoutMs: 3000,
  maxResultAgeMs: 1500,
  reconnectMinMs: 500,
  reconnectMaxMs: 8000,
};

/**
 * Picks a camera picture size: the smallest "WxH" whose long side is at least
 * the target, else the largest available. Named presets are ignored.
 */
export function choosePictureSize(sizes: readonly string[], targetWidth: number): string | undefined {
  const parsed = sizes
    .map((s) => {
      const m = /^(\d+)x(\d+)$/.exec(s);
      return m ? { s, long: Math.max(Number(m[1]), Number(m[2])) } : null;
    })
    .filter((v): v is { s: string; long: number } => v !== null)
    .sort((a, b) => a.long - b.long);
  if (parsed.length === 0) return undefined;
  return (parsed.find((p) => p.long >= targetWidth) ?? parsed[parsed.length - 1]).s;
}
