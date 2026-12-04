import { loudnessProblems, loudnormFilter, MASTERING, parseLoudnormJson, trimFilter, type Loudness, type Mastering } from './rules.ts';
import { mediaInfo, measureLoudness, videoHash, type Fs, type Runner } from './media.ts';

export interface NormalizeResult {
  before: Loudness;
  after: Loudness;
  videoHashBefore: string;
  videoHashAfter: string;
  /** What the two passes actually asked ffmpeg for, in order. Recorded so the order is provable. */
  calls: string[][];
  problems: string[];
  lines: string[];
}

const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : String(x));

/** Two passes: pass 1 measures, pass 2 applies the measured values. The video stream is copied, never re-encoded,
 * and its hash is compared before and after. Throws only for a file that cannot be measured; an off-target result
 * comes back in `problems`, with the reason. */
export function normalizeLoudness(o: { run: Runner, fs: Fs, input: string, output: string, cfg?: Mastering }): NormalizeResult {
  const cfg = o.cfg ?? MASTERING;
  const { run, fs, input, output } = o;
  const info = mediaInfo(run, input);
  if (!info.hasAudio) throw new Error(`${input} has no audio stream to normalise`);
  const work = `${input}.work.wav`;
  const calls: string[][] = [];
  const call = (args: string[]) => { calls.push(args); return run(args); };

  const before = measureLoudness(run, input);
  if (!before || !Number.isFinite(before.integrated) || before.integrated <= -69) throw new Error(`${input} is silent (loudness could not be measured)`);
  const videoHashBefore = videoHash(run, input);

  const measured = parseLoudnormJson(call(['-i', input, '-map', '0:a:0', '-af', loudnormFilter(cfg), '-f', 'null', '-']).stderr);
  if (!measured || !Number.isFinite(Number(measured.input_i))) throw new Error(`loudnorm pass 1 gave no measurement for ${input} (silent or unreadable audio)`);
  call(['-i', input, '-map', '0:a:0', '-af', loudnormFilter(cfg, measured), '-c:a', 'pcm_f32le', '-ar', String(cfg.sampleRate), work]);
  fs.write(work, 'wav');

  // loudnorm can land under target when peaks force it dynamic: the last fraction goes behind a limiter.
  const landed = measureLoudness(run, work);
  const af = trimFilter(landed ? cfg.loudness.targetLufs - landed.integrated : 0, cfg);
  call(['-i', input, '-i', work, '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-af', af, '-ar', String(cfg.sampleRate), '-c:a', 'aac', '-b:a', cfg.aacBitrate, '-movflags', '+faststart', output]);
  fs.write(output, 'mp4');

  const after = measureLoudness(run, output);
  const videoHashAfter = videoHash(run, output);
  const problems = after ? loudnessProblems(after, cfg) : ['the finished file has no audio to measure'];
  if (videoHashBefore !== videoHashAfter) problems.push(`the video stream changed (md5 ${videoHashBefore} -> ${videoHashAfter})`);
  const a = after ?? { integrated: NaN, truePeak: NaN, lra: NaN };
  const lines = [
    `normalised ${input} -> ${output}`,
    `  before: ${f1(before.integrated)} LUFS integrated, ${f1(before.truePeak)} dBTP`,
    `  after:  ${f1(a.integrated)} LUFS integrated, ${f1(a.truePeak)} dBTP, LRA ${f1(a.lra)} LU (target ${cfg.loudness.targetLufs} +/- ${cfg.loudness.toleranceLu} LU, ceiling ${cfg.loudness.truePeakDb} dBTP)`,
    `  video md5: ${videoHashBefore} -> ${videoHashAfter} (${videoHashBefore === videoHashAfter ? 'unchanged' : 'CHANGED'})`,
    ...problems.map((p) => `  FAILED: ${p}`),
  ];
  return { before, after: a, videoHashBefore, videoHashAfter, calls, problems, lines };
}

/** Normalise a file where it is: write beside it, and swap only when the result is on target. */
export function normalizeInPlace(o: { run: Runner, fs: Fs, file: string }): { kept: boolean; problems: string[] } {
  const tmp = `${o.file}.loudnorm.mp4`;
  const r = normalizeLoudness({ run: o.run, fs: o.fs, input: o.file, output: tmp });
  if (r.problems.length > 0) return { kept: false, problems: r.problems };
  o.fs.write(o.file, o.fs.read(tmp));
  return { kept: true, problems: [] };
}
