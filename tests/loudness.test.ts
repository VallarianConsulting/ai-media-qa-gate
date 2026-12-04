import { describe, it, expect } from 'vitest';
import { normalizeLoudness, normalizeInPlace } from '../src/loudness.ts';
import { loadFixture, memoryFs, recordedRunner, sameFfmpegCalls } from './helpers/fixture.ts';

function run(f: ReturnType<typeof loadFixture>) {
  const r = recordedRunner(f);
  const fs = memoryFs();
  return { r, fs, call: () => normalizeLoudness({ run: r.run, fs, input: 'in.mp4', output: 'out.mp4' }) };
}

describe('the loudness step measures before it claims', () => {
  it('two passes in the right order, and the second one uses the values the first measured', () => {
    const f = loadFixture('loudness-on-target');
    const { r, fs, call } = run(f);
    const res = call();
    expect(sameFfmpegCalls(r.calls, f)).toBe(true);
    expect(res.problems).toEqual([]);
    const pass1 = r.calls[3].join(' ');
    const pass2 = r.calls[4].join(' ');
    expect(pass1).toContain('print_format=json');            // pass 1 only prints
    expect(pass2).toContain('measured_I=-16.00');            // pass 2 applies what pass 1 measured
    expect(pass2).toContain('linear=true');
    expect(r.calls[6].join(' ')).toContain('volume=0.2dB'); // the 0.2 dB loudnorm left behind
    expect(r.calls[6].join(' ')).toContain('-c:v copy');     // the picture is copied, never re-encoded
    expect(fs.exists('out.mp4')).toBe(true);
  });

  it('a trim larger than the cap is capped, and an off-target file is reported, not called mastered', () => {
    const f = loadFixture('loudness-off-target');
    const { r, call } = run(f);
    const res = call();
    expect(r.calls[6].join(' ')).toContain('volume=3dB'); // asked for 5 dB, capped at 3
    expect(res.problems.some((p) => p.includes('not within 1 LU of -14'))).toBe(true);
  });

  it('a file with no audio is refused, not treated as quiet-but-fine', () => {
    const f = loadFixture('loudness-no-audio');
    const { r, call } = run(f);
    expect(() => call()).toThrow(/no audio stream/);
    expect(r.calls.length).toBe(1); // nothing was asked after the file was read
  });

  it('on target but with a changed picture still fails: the file is not the one that was watched', () => {
    const f = loadFixture('loudness-video-changed');
    const { call } = run(f);
    const res = call();
    expect(res.problems.some((p) => p.includes('the video stream changed'))).toBe(true);
  });

  it('in place: nothing is swapped when the result is off target', () => {
    const f = loadFixture('loudness-off-target');
    const r = recordedRunner(f);
    const fs = memoryFs({ 'in.mp4': 'original' });
    const out = normalizeInPlace({ run: r.run, fs, file: 'in.mp4' });
    expect(out.kept).toBe(false);
    expect(fs.read('in.mp4')).toBe('original'); // the file on disk is still the one that was measured off
  });

  it('in place: the swap happens only after the finished file is measured on target', () => {
    const f = loadFixture('loudness-on-target');
    const r = recordedRunner(f);
    const fs = memoryFs({ 'in.mp4': 'original' });
    const out = normalizeInPlace({ run: r.run, fs, file: 'in.mp4' });
    expect(out.kept).toBe(true);
    expect(fs.read('in.mp4')).toBe(fs.read('in.mp4.loudnorm.mp4')); // the swapped file is what was measured, not the original
  });
});
