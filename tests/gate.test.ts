import { describe, it, expect } from 'vitest';
import { assertQaPass, reportPath, type Report } from '../src/qa.ts';
import { runAndRecord } from '../src/run.ts';
import { memoryFs } from './helpers/fixture.ts';

const pass = (sha: string): Report => ({
  version: 1, video: 'lesson.mp4', sha256: sha, script: 'script.json', model: 'test-model',
  verdict: 'PASS', issues: [], unconfirmed: [], out_of_range: [], passes: 1, summary: '', usage: { promptTokens: 0, outputTokens: 0, totalTokens: 0 },
  createdAt: '2026-12-04T12:00:00.000Z',
});

function seed(report: Report, videoBytes: string) {
  const fs = memoryFs({ 'lesson.mp4': videoBytes });
  const r = { ...report, sha256: fs.sha256('lesson.mp4') }; // the hash the file actually has
  fs.write(reportPath('lesson.mp4'), JSON.stringify(r));
  return { fs, r };
}

describe('the upload gate fails closed', () => {
  it('a PASS report for these exact bytes passes', () => {
    const { fs, r } = seed(pass('aa'), 'aa');
    expect(assertQaPass('lesson.mp4', fs).verdict).toBe('PASS');
    expect(r.sha256).toBe(fs.sha256('lesson.mp4'));
  });

  it('no report at all is not a pass — it is an instruction', () => {
    const fs = memoryFs({ 'lesson.mp4': 'aa' });
    expect(() => assertQaPass('lesson.mp4', fs)).toThrow(/no QA report/);
  });

  it('a report that says FLAG does not pass', () => {
    const r = { ...pass('aa'), verdict: 'FLAG' as const, issues: [{ t_s: 5, kind: 'garbled' as const, expected: 'x', heard_or_seen: 'y', severity: 'medium' as const }] };
    const { fs } = seed(r, 'aa');
    expect(() => assertQaPass('lesson.mp4', fs)).toThrow(/FLAG, not PASS/);
  });

  it('a re-render after the QA pass invalidates the report: the bytes are what the hash is of', () => {
    const r = pass('aa');
    const fs = memoryFs({ 'lesson.mp4': 'bb', [reportPath('lesson.mp4')]: JSON.stringify(r) }); // written for the old bytes
    expect(() => assertQaPass('lesson.mp4', fs)).toThrow(/different file/);
  });

  it('an unreadable report is not read as silence', () => {
    const fs = memoryFs({ 'lesson.mp4': 'aa', [reportPath('lesson.mp4')]: '{ not json' });
    expect(() => assertQaPass('lesson.mp4', fs)).toThrow(/unreadable/);
  });

  it('a stale PASS does not survive a failed run', async () => {
    const fs = memoryFs({ 'lesson.mp4': 'aa', 'script.json': '{"segments":[]}', [reportPath('lesson.mp4')]: JSON.stringify(pass('aa')) });
    const out = await runAndRecord({
      videoPath: 'lesson.mp4', scriptPath: 'script.json', key: '', model: 'test-model',
      fetcher: async () => { throw new Error('no network in tests'); }, fs,
      run: () => ({ stdout: '', stderr: '' }), sleep: async () => {}, maxPolls: 1,
    });
    expect(out.wrote).toBe(false);
    expect(out.reason).toMatch(/Failing closed/);
    expect(fs.exists(reportPath('lesson.mp4'))).toBe(false); // the stale report is gone, so the gate blocks
    expect(() => assertQaPass('lesson.mp4', fs)).toThrow(/no QA report/);
  });
});
