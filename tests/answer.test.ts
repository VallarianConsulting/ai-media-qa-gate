import { describe, it, expect } from 'vitest';
import { confirmIssues, parseAnswer, verdictFromIssues, type Issue } from '../src/qa.ts';

const i = (t_s: number, kind: string, expected: string, heard: string, severity: string): Issue =>
  ({ t_s, kind: kind as Issue['kind'], expected, heard_or_seen: heard, severity: severity as Issue['severity'] });

describe('the verdict is computed here, not taken from the model', () => {
  it('an answer that only says it is fine is not a pass; the issues are what decide', () => {
    const a = parseAnswer('{"issues":[{"t_s":12,"kind":"garbled","expected":"bueno","heard_or_seen":"bono","severity":"medium"}],"summary":"looks fine"}');
    expect(verdictFromIssues(a.issues)).toBe('FLAG');
  });

  it('a low issue is recorded and does not block', () => {
    const a = parseAnswer('{"issues":[{"t_s":45,"kind":"spelled_letters","expected":"M E N","heard_or_seen":"M E N (soft)","severity":"low"}],"summary":"fine"}');
    expect(verdictFromIssues(a.issues)).toBe('PASS');
  });

  it('an unparseable answer throws; it never becomes a PASS', () => {
    expect(() => parseAnswer('the video looks good to me')).toThrow(/not JSON/);
    expect(() => parseAnswer('{"summary":"fine"}')).toThrow(/no issues array/);
  });

  it('every field is checked before it can count', () => {
    expect(() => parseAnswer('{"issues":[{"t_s":"12","kind":"garbled","expected":"a","heard_or_seen":"b","severity":"medium"}],"summary":""}')).toThrow(/malformed/);
    expect(() => parseAnswer('{"issues":[{"t_s":12,"kind":"misspelling","expected":"a","heard_or_seen":"b","severity":"medium"}],"summary":""}')).toThrow(/malformed/);
    expect(() => parseAnswer('{"issues":[{"t_s":12,"kind":"garbled","expected":"a","heard_or_seen":"b","severity":"critical"}],"summary":""}')).toThrow(/malformed/);
  });

  it('controls for the confirmation rule', () => {
    // The window still applies: 20 s away is not a confirmation.
    const r = confirmIssues([i(10, 'garbled', 'a', 'b', 'medium')], [i(30, 'garbled', 'a', 'b', 'medium')]);
    expect(r.unconfirmed).toHaveLength(1);

    // The kind must match: the same time with a different kind is a different claim.
    const r2 = confirmIssues([i(10, 'garbled', 'a', 'b', 'medium')], [i(10, 'changed_word', 'a', 'b', 'medium')]);
    expect(r2.unconfirmed).toHaveLength(1);

    // Two defects, two answers: both confirm, and each answer is used once.
    const r3 = confirmIssues([i(10, 'garbled', 'a', 'b', 'medium'), i(40, 'wrong_language', 'c', 'd', 'high')], [i(12, 'garbled', 'a', 'b', 'medium'), i(38, 'wrong_language', 'c', 'd', 'high')]);
    expect(r3.confirmed).toHaveLength(2);
    expect(r3.unconfirmed).toHaveLength(0);

    // Non-blocking issues are recorded as reported; they were never waiting for a confirmation.
    const r4 = confirmIssues([i(10, 'spelled_letters', 'a', 'b', 'low')], []);
    expect(r4.confirmed).toHaveLength(1);
    expect(r4.unconfirmed).toHaveLength(0);
  });
});
