import { createHash } from 'crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { parseEbur128, type Loudness } from './rules.ts';

/** One ffmpeg call. It is an interface so the pipeline can be tested against recorded output without ffmpeg. */
export type Runner = (args: string[]) => { stdout: string; stderr: string };

/** The small file contract the gate reads: exists, read, write, hash. Nothing else. */
export interface Fs {
  exists(path: string): boolean;
  read(path: string): string;
  write(path: string, data: string): void;
  remove(path: string): void;
  sha256(path: string): string;
}

export const nodeRunner: Runner = (args) => {
  const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-nostdin', '-y', ...args], {
    encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) {
    throw new Error(`ffmpeg failed (${r.status}): ${args.join(' ')}\n${(r.stderr ?? '').split('\n').slice(-12).join('\n')}`);
  }
  return { stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

export const nodeFs: Fs = {
  exists: (p) => existsSync(p),
  read: (p) => readFileSync(p, 'utf-8'),
  write: (p, d) => writeFileSync(p, d),
  remove: (p) => { if (existsSync(p)) rmSync(p); },
  sha256: (p) => createHash('sha256').update(readFileSync(p)).digest('hex'),
};

export interface MediaInfo { durationSec: number | null; hasAudio: boolean }

/** Duration and the presence of an audio stream, read from ffmpeg's own output. */
export function mediaInfo(run: Runner, file: string): MediaInfo {
  const out = run(['-i', file]);
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(out.stderr);
  const durationSec = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null;
  return { durationSec: durationSec && durationSec > 0 ? durationSec : null, hasAudio: /Stream #\S+.*Audio:/.test(out.stderr) };
}

/** md5 of the video stream's packets, read without decoding. This is what proves the picture was not re-encoded. */
export function videoHash(run: Runner, file: string): string {
  const out = run(['-i', file, '-map', '0:v:0', '-c', 'copy', '-f', 'md5', '-']);
  const m = /MD5=([0-6a-f]{32})/.exec(out.stdout + out.stderr);
  if (!m) throw new Error(`could not hash the video stream of ${file}`);
  return m[1];
}

export function measureLoudness(run: Runner, file: string): Loudness | null {
  const out = run(['-i', file, '-map', '0:a:0', '-af', 'ebur128=peak=true:framelog=verbose', '-f', 'null', '-']);
  return parseEbur128(out.stderr);
}
