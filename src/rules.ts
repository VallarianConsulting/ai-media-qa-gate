/** The loudness rules the gate and the mastering step share: target, ceiling, headroom, and what counts as off-target. */

export const MASTERING = {
  sampleRate: 48000,
  loudness: {
    targetLufs: -14,
    truePeakDb: -1,
    encoderHeadroomDb: 1.5,
    maxTrimDb: 3,
    lra: 11,
    toleranceLu: 1,
  },
  aacBitrate: "256k",
} as const;

export type Mastering = typeof MASTERING;

export interface Loudness { integrated: number; truePeak: number; lra: number }

export interface LoudnormMeasure {
  input_i: string; input_tp: string; input_lra: string; input_thresh: string; target_offset: string;
}

const n = (x: number, d = 4) => String(Number(x.toFixed(d)));
const lin = (db: number) => Math.pow(10, db / 20);

/** Pass 1 of loudnorm prints a JSON block on stderr. null = not found, which is a failed measurement, not a zero. */
export function parseLoudnormJson(stderr: string): LoudnormMeasure | null {
  const at = stderr.lastIndexOf('"input_i"');
  const open = at < 0 ? -1 : stderr.lastIndexOf("{", at);
  const close = open < 0 ? -1 : stderr.indexOf("}", at);
  if (close < 0) return null;
  try {
    const j = JSON.parse(stderr.slice(open, close + 1)) as Record<string, unknown>;
    const keys = ["input_i", "input_tp", "input_lra", "input_thresh", "target_offset"] as const;
    if (!keys.every((k) => typeof j[k] === "string")) return null;
    return j as unknown as LoudnormMeasure;
  } catch {
    return null;
  }
}

/** The ebur128 summary block. null = nothing to measure (no audio), which must not be read as "quiet, so fine". */
export function parseEbur128(stderr: string): Loudness | null {
  const s = stderr.slice(stderr.lastIndexOf("Summary:"));
  if (!s.startsWith("Summary:")) return null;
  const num = (re: RegExp) => {
    const m = re.exec(s);
    return m ? Number(m[1]) : NaN;
  };
  const silent = /I:\s+-inf/.test(s);
  const integrated = silent ? -Infinity : num(/I:\s+(-?[\d.]+)\s+LUFS/);
  if (Number.isNaN(integrated)) return null;
  const truePeak = num(/Peak:\s+(-?[\d.]+)\s+dBFS/);
  const lra = num(/LRA:\s+(-?[\d.]+)\s+LU/);
  return { integrated, truePeak: Number.isNaN(truePeak) ? -Infinity : truePeak, lra: Number.isNaN(lra) ? 0 : lra };
}

export function loudnormFilter(cfg: Mastering = MASTERING, measured?: LoudnormMeasure): string {
  const l = cfg.loudness;
  const base = `loudnorm=I=${n(l.targetLufs)}:TP=${n(l.truePeakDb - l.encoderHeadroomDb)}:LRA=${n(l.lra)}`;
  if (!measured) return `${base}:print_format=json`;
  return `${base}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true,aresample=${cfg.sampleRate}`;
}

/** The last step moves the mix by what loudnorm missed the target by, capped, then limits at the ceiling. */
export function trimFilter(trimDb: number, cfg: Mastering = MASTERING): string {
  const l = cfg.loudness;
  const trim = Number.isFinite(trimDb) ? Math.max(-l.maxTrimDb, Math.min(l.maxTrimDb, trimDb)) : 0;
  return `volume=${n(trim, 2)}dB,alimiter=limit=${n(lin(l.truePeakDb - l.encoderHeadroomDb), 5)}:level=disabled:attack=5:release=50,aresample=${cfg.sampleRate}`;
}

/** Is a finished file on target? Empty means yes. Anything else is the reason, in the words a person can read. */
export function loudnessProblems(m: Loudness, cfg: Mastering = MASTERING): string[] {
  const l = cfg.loudness;
  const out: string[] = [];
  if (!Number.isFinite(m.integrated) || Math.abs(m.integrated - l.targetLufs) > l.toleranceLu) {
    out.push(`integrated loudness is ${m.integrated} LUFS, not within ${l.toleranceLu} LU of ${l.targetLufs}`);
  }
  if (m.truePeak > l.truePeakDb) out.push(`true peak is ${m.truePeak} dBTP, above the ${l.truePeakDb} dBTP ceiling`);
  return out;
}
