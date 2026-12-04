import { describe, it, expect } from 'vitest';
import { confirmIssues, type Issue } from '../src/qa.ts';
import { runQa } from '../src/run.ts';
import { loadFixture, memoryFs, NO_SLEEP, recordedHttp, recordedRunner } from './helpers/fixture.ts';

const i = (t_s: number, kind: string, expected: string, heard: string, severity: string): Issue =>
  ({ t_s, kind: kind as Issue['kind'], expected, heard_or_seen: heard, severity: severity as Issue['severity'] });

describe('red first — what the gate does not do yet', () => {
  it('one second-pass issue confirms at most one first-pass issue, nearest in time first', () => {
    const first = [i(10, 'garbled', 'bueno', 'bueno?', 'medium'), i(20, 'garbled', 'muy bien', 'muy bien?', 'medium')];
    const second = [i(12, 'garbled', 'bueno', 'bueno?', 'medium')];
    const r = confirmIssues(first, second);
    expect(r.confirmed.map((x) => x.t_s)).toEqual([10]);
    expect(r.unconfirmed.map((x) => x.t_s)).toEqual([20]); // the 12 s answer is 2 s from the first and 8 s from the second — it cannot count twice
  });

  it('a timestamp outside the measured file cannot be a defect in it', async () => {
    const f = loadFixture('out-of-range');
    const fs = memoryFs({ 'lesson.mp4': 'bytes', 'script.json': JSON.stringify({ language: 'es', segments: [{ id: 's1', narration: 'bueno' }] }) });
    const http = recordedHttp(f);
    const rr = recordedRunner(f);
    const report = await runQa({
      videoPath: 'lesson.mp4', scriptPath: 'script.json', key: 'k', model: 'test-model',
      fetcher: http.fetcher, fs, run: rr.run, sleep: NO_SLEEP, maxPolls: 90,
    });
    expect(report.verdict).toBe('PASS');                                   // red: it is FLAG because an invented timestamp counted
    expect(report.out_of_range).toHaveLength(1);                          // red: the answer is not recorded anywhere
    expect(report.out_of_range[0].reason).toContain('outside the measured duration');
    expect(report.issues).toHaveLength(0);
    expect(report.unconfirmed).toHaveLength(0);
  });
});
