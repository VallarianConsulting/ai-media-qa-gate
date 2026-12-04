import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { type Fetcher, type ResponseLike } from '../../src/fetch.ts';
import { type Fs, type Runner } from '../../src/media.ts';

export interface HttpCall { url: string; method?: string; status: number; body?: unknown; headers?: Record<string, string> }
export interface FfmpegCall { args: string[]; stdout?: string; stderr: string }
export interface Fixture { name: string; note: string; http?: HttpCall[]; ffmpeg?: FfmpegCall[] }

export function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../../fixtures/${name}.json`, import.meta.url)), 'utf-8')) as Fixture;
}

/** Answers the recorded responses in order and records what was asked for, in order. */
export function recordedHttp(fixture: Fixture): { fetcher: Fetcher; calls: Array<{ url: string; method: string }> } {
  const calls: Array<{ url: string; method: string }> = [];
  let i = 0;
  const fetcher: Fetcher = async (url, init) => {
    const c = (fixture.http ?? [])[i++];
    if (!c) throw new Error(`fixture ${fixture.name}: unexpected call ${url}`);
    calls.push({ url, method: init?.method ?? 'GET' });
    return {
      ok: c.status >= 200 && c.status < 300,
      status: c.status,
      json: async () => c.body,
      text: async () => (typeof c.body === 'string' ? c.body : JSON.stringify(c.body)),
      headers: { get: (n: string) => (c.headers ?? {})[n] ?? null },
    };
  };
  return { fetcher, calls };
}

/** Same for ffmpeg: recorded output per call, in order, and the args are recorded. */
export function recordedRunner(fixture: Fixture): { run: Runner; calls: string[][] } {
  const calls: string[][] = [];
  let i = 0;
  const run: Runner = (args) => {
    const c = (fixture.ffmpeg ?? [])[i++];
    if (!c) throw new Error(`fixture ${fixture.name}: unexpected ffmpeg call ${args.join(' ')}`);
    calls.push(args);
    if (c.stdout === undefined && c.stderr.startsWith('ffmpeg failed')) throw new Error(c.stderr);
    return { stdout: c.stdout ?? '', stderr: c.stderr };
  };
  return { run, calls };
}

/** The file contract, over a map. Nothing here touches a real file. */
export function memoryFs(seed: Record<string, string> = {}): Fs & { files: Map<string, string> } {
  const files = new Map(Object.entries(seed));
  const hash = (p: string) => {
    let h = 0xcbf29ce484222325n;
    for (const ch of files.get(p) ?? '') { h = ((h << 5n) ^ BigInt(ch.charCodeAt(0))) & 0xffffffffffffffffn; }
    return h.toString(16).padStart(16, '0').repeat(2);
  };
  return {
    files,
    exists: (p) => files.has(p),
    read: (p) => {
      if (!files.has(p)) throw new Error(`no such file: ${p}`);
      return files.get(p) as string;
    },
    write: (p, d) => { files.set(p, d); },
    remove: (p) => { files.delete(p); },
    sha256: (p) => hash(p),
  };
}

export function sameHttpCalls(calls: Array<{ url: string; method: string }>, fixture: Fixture): boolean {
  const f = fixture.http ?? [];
  if (calls.length !== f.length) return false;
  return calls.every((c, i) => c.url === f[i].url && c.method === (f[i].method ?? 'GET'));
}

export function sameFfmpegCalls(calls: string[][], fixture: Fixture): boolean {
  const f = fixture.ffmpeg ?? [];
  if (calls.length !== f.length) return false;
  return calls.every((c, i) => f[i].args.join(' ') === '*' || c.join(' ') === f[i].args.join(' '));
}

export const NO_SLEEP = async () => {};
