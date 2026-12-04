import { describe, it, expect } from 'vitest';
import { buildPrompt } from '../src/run.ts';

const SCRIPT = { title: 'Lesson 4', language: 'es', segments: [{ id: 's1', narration: 'bueno', visual: 'BUENO' }] };

describe('the prompt carries the script, and the rules that keep a guess from becoming a defect', () => {
  it('the script text and the on-screen text are both in what the model is asked to compare against', () => {
    const p = buildPrompt(SCRIPT);
    expect(p).toContain('"narration": "bueno"');
    expect(p).toContain('"on_screen": "BUENO"');
    expect(p).toContain('"language": "es"');
  });

  it('the prompt says plainly that a timestamp must lie inside the video — which is why an outside one cannot count', () => {
    const p = buildPrompt(SCRIPT);
    expect(p).toContain('never invent timestamps');
    expect(p).toContain('An empty issues array is a valid answer');
  });

  it('an empty script still produces a prompt, not a crash', () => {
    const p = buildPrompt({ language: 'fr' });
    expect(p).toContain('segments": []');
  });
});
