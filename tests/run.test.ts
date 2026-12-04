import { describe, it, expect } from 'vitest';
import { runQa } from '../src/run.ts';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { loadFixture, memoryFs, NO_SLEEP, recordedHttp, recordedRunner, sameHttpCalls } from './helpers/fixture.ts';

const SCRIPT = JSON.parse(readFileSync(fileURLToPath(new URL('../fixtures/library-script.json', import.meta.url)), 'utf-8'));

function deps(f: ReturnType<typeof loadFixture>, opts: { maxPolls?: number; key?: string } = {}) {
  const http = recordedHttp(f);
  const run = recordedRunner(f);
  const fs = memoryFs({ 'lesson.mp4': 'bytes', 'script.json': JSON.stringify(SCRIPT) });
  return { d: {
    videoPath: 'lesson.mp4', scriptPath: 'script.json', key: opts.key ?? 'k', model: 'test-model',
    fetcher: http.fetcher, fs, run: run.run, sleep: NO_SLEEP, maxPolls: opts.maxPolls ?? 3,
  }, http, run, fs };
}

describe('what a run does and does not do', () => {
  it('a blocking claim needs a second pass, and the protocol order is measurable', async () => {
    const f = loadFixture('run-two-pass');
    const { d, http, run } = deps(f);
    const r = await runQa(d);
    expect(r.passes).toBe(2);
    expect(r.verdict).toBe('FLAG');
    expect(r.issues).toHaveLength(1); // the 10 s claim, confirmed by the answer 2 s later
    expect(sameHttpCalls(http.calls, f)).toBe(true);
    // The first thing the run did was read the file itself: the length used later is what that probe printed,
    // not a value the code assumed.
    expect(run.calls[0]).toEqual(['-i', 'lesson.mp4']);
    expect(run.calls.length).toBe(1);
  });

  it('tokens add across passes: 1250 + 1200 is 2450, not the last answer only', async () => {
    const f = loadFixture('run-two-pass');
    const { d } = deps(f);
    const r = await runQa(d);
    expect(r.usage.totalTokens).toBe(2450);
    expect(r.usage.outputTokens).toBe(450); // first answer 200 + thoughts 50, second answer 200
  });

  it('a low-only answer does not call for a second pass — the fixture has exactly one model call', async () => {
    const f = loadFixture('run-low-only');
    const { d, http } = deps(f);
    const r = await runQa(d);
    expect(r.passes).toBe(1);
    expect(r.verdict).toBe('PASS');
    expect(r.issues).toHaveLength(1); // recorded, not counted
    expect(http.calls.filter((c) => c.url.includes('generateContent'))).toHaveLength(1);
  });

  it('the poll is bounded and says so', async () => {
    const f = loadFixture('run-poll-bounded');
    const { d } = deps(f, { maxPolls: 3 });
    await expect(runQa(d)).rejects.toThrow(/after 3 polls/);
  });

  it('no key: nothing is asked, nothing is claimed', async () => {
    const f = loadFixture('run-low-only');
    const { d, http } = deps(f, { key: '' });
    await expect(runQa(d)).rejects.toThrow(/Failing closed/);
    expect(http.calls).toHaveLength(0);
  });

  it('a length that cannot be read cannot be checked against — the run stops before any model call', async () => {
    const f = loadFixture('run-no-duration');
    const { d, http } = deps(f);
    await expect(runQa(d)).rejects.toThrow(/duration.*could not be measured|cannot be checked/);
    expect(http.calls).toHaveLength(0);
  });
});
