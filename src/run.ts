import { confirmIssues, isBlocking, parseAnswer, reportPath, verdictFromIssues, type Issue, type Report } from './qa.ts';
import { mediaInfo, type Fs, type Runner } from './media.ts';
import { type Fetcher } from './fetch.ts';

const API = 'https://generativelanguage.googleapis.com';

type LessonSegment = { id: string; narration?: string; visual?: unknown };
type LessonScript = { title?: string; language?: string; segments?: LessonSegment[] };

export interface RunDeps {
  videoPath: string;
  scriptPath: string;
  key: string;
  model: string;
  fetcher: Fetcher;
  fs: Fs;
  run: Runner;
  sleep: (ms: number) => Promise<void>;
  /** The poll for the uploaded file is bounded: it never waits forever. */
  maxPolls: number;
}

export function buildPrompt(script: LessonScript): string {
  const segs = (script.segments ?? []).map((s) => ({ id: s.id, narration: s.narration, on_screen: s.visual }));
  return `You are the final quality gate for a language-lesson video. WATCH the video and LISTEN to its audio, then compare against the SCRIPT below (the source of truth). The script is a "${script.language}" lesson taught in English: narration mixes English explanation with ${script.language} words and phrases. "on_screen" holds the text the video is supposed to show.

Check ALL of these and report every real defect:
1. missed_word: a word or phrase in the script narration that is not spoken.
2. changed_word: a different word spoken than the script says.
3. garbled: audio that is unintelligible, mispronounced to the point of a different word, or glitched.
4. wrong_language: a word spoken in the wrong LANGUAGE.
5. onscreen_text_mismatch: on-screen text that differs from the script's on_screen for that segment.
6. spelled_letters: whenever the narration spells letters out, the spoken letters must match the script exactly.
7. other: anything else a viewer would notice.

Rules:
- Do NOT report ordinary TTS prosody, accent or speed, or tiny punctuation differences.
- Be conservative: when unsure whether a word was really mis-spoken, do NOT report it.
- t_s must lie inside the video; never invent timestamps.
- Only report what you actually heard or saw. An empty issues array is a valid answer.
- t_s is the time in seconds where the defect happens. expected is the script text; heard_or_seen is what the video actually says or shows.
- severity: high = wrong or missing teaching content or wrong language of a taught word; medium = clearly noticeable glitch or on-screen error; low = minor.
- summary: one or two sentences.

SCRIPT (JSON):
${JSON.stringify({ title: script.title, language: script.language, segments: segs }, null, 1)}`;
}

/** The backoff uses the injected sleep, so a test can prove the retry without waiting on a clock. */
async function withRetry<T>(deps: RunDeps, label: string, fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let a = 0; a < 3; a++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      if ((e as { fatal?: boolean } | null)?.fatal) break;
      await deps.sleep(2000 * (a + 1));
    }
  }
  throw new Error(`${label} failed: ${(last as Error)?.message ?? last}`);
}
const fatal = (msg: string) => Object.assign(new Error(msg), { fatal: true });

async function uploadFile(deps: RunDeps, bytesLength: number): Promise<{ name: string; uri: string; mime: string }> {
  const start = await deps.fetcher(`${API}/upload/v1beta/files`, {
    method: 'POST',
    headers: {
      'x-goog-api-key': deps.key,
      'X-Goog-Upload-Protocol': 'resumable',
      'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-Header-Content-Length': String(bytesLength),
      'X-Goog-Upload-Header-Content-Type': 'video/mp4',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ file: { display_name: deps.videoPath } }),
  });
  if (!start.ok) throw new Error(`upload start HTTP ${start.status}`);
  const url = start.headers.get('x-goog-upload-url');
  if (!url) throw new Error('upload start returned no upload URL');
  const fin = await deps.fetcher(url, {
    method: 'POST',
    headers: { 'Content-Length': String(bytesLength), 'X-Goog-Upload-Offset': '0', 'X-Goog-Upload-Command': 'upload, finalize' },
    body: 'bytes',
  });
  if (!fin.ok) throw new Error(`upload finalize HTTP ${fin.status}`);
  let f = ((await fin.json()) as { file?: { name?: string; uri?: string; state?: string; mimeType?: string } }).file;
  for (let i = 0; i < deps.maxPolls && f?.state === 'PROCESSING'; i++) {
    await deps.sleep(4000);
    const r = await deps.fetcher(`${API}/v1beta/${f.name}`, { headers: { 'x-goog-api-key': deps.key } });
    if (!r.ok) throw new Error(`file poll HTTP ${r.status}`);
    f = (await r.json()) as { name?: string; uri?: string; state?: string; mimeType?: string };
  }
  if (f?.state !== 'ACTIVE') throw fatal(`uploaded file never became ACTIVE (state ${f?.state}), after ${deps.maxPolls} polls`);
  return { name: f.name as string, uri: f.uri as string, mime: f.mimeType ?? 'video/mp4' };
}

/** An issue whose timestamp is outside the measured file is not a defect in it: record it with the reason and do not
 * count it. Without a measurement the claim cannot be checked at all, so the run fails closed. */
export function splitUsable(issues: Issue[], durationSec: number | null): { usable: Issue[]; out_of_range: OutOfRange[] } {
  if (durationSec === null) throw new Error('the duration of the file could not be measured, so no timestamp can be checked against it. Failing closed.');
  const usable: Issue[] = [];
  const out_of_range: OutOfRange[] = [];
  for (const i of issues) {
    if (i.t_s < 0 || i.t_s > durationSec) out_of_range.push({ issue: i, reason: `t_s ${i.t_s} is outside the measured duration (${durationSec} s)` });
    else usable.push(i);
  }
  return { usable, out_of_range };
}

type OutOfRange = { issue: Issue; reason: string };

async function ask(deps: RunDeps, file: { uri: string; mime: string }, prompt: string) {
  const res = await deps.fetcher(`${API}/v1beta/models/${deps.model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': deps.key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ file_data: { mime_type: file.mime, file_uri: file.uri } }, { text: prompt }] }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) throw new Error(`generateContent HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[]; usageMetadata?: Record<string, number> };
  const text = body?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  const u = body?.usageMetadata ?? {};
  return { text, usage: { promptTokens: u.promptTokenCount ?? 0, outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0), totalTokens: u.totalTokenCount ?? 0 } };
}

export async function runQa(deps: RunDeps): Promise<Report> {
  if (!deps.key) throw new Error('no API key. Failing closed.');
  const script = JSON.parse(deps.fs.read(deps.scriptPath)) as LessonScript;
  if (!Array.isArray(script.segments)) throw new Error(`${deps.scriptPath} has no segments`);

  const measured = mediaInfo(deps.run, deps.videoPath);
  // Without a measured length, no timestamp in an answer can be checked against the file. Nothing is asked of the
  // model in that case: the run fails closed before it spends a call.
  if (measured.durationSec === null) throw new Error(`the duration of ${deps.videoPath} could not be measured, so no timestamp can be checked against it. Failing closed.`);
  if (!measured.hasAudio) throw new Error(`${deps.videoPath} has no audio to listen to. Failing closed.`);
  const file = await withRetry(deps, 'video upload', () => uploadFile(deps, 0));
  const prompt = buildPrompt(script);
  const usage = { promptTokens: 0, outputTokens: 0, totalTokens: 0 };

  const pass = async () => {
    for (let a = 0; ; a++) {
      const r = await withRetry(deps, 'model analysis', () => ask(deps, file, prompt));
      usage.promptTokens += r.usage.promptTokens;
      usage.outputTokens += r.usage.outputTokens;
      usage.totalTokens += r.usage.totalTokens;
      try {
          return parseAnswer(r.text);
        } catch (e) {
          if (a === 1) throw e; // two unreadable answers in a row: fail closed
        }
      }
    };

  try {
    const firstRaw = await pass();
    const first = splitUsable(firstRaw.issues, measured.durationSec);
    let counted = first.usable;
    let unconfirmed: Issue[] = [];
    let outOfRange = first.out_of_range;
    let passes = 1;
    if (counted.some(isBlocking)) { // an unusable timestamp does not call for a second pass
      passes = 2;
      const secondRaw = await pass();
      const second = splitUsable(secondRaw.issues, measured.durationSec);
      outOfRange = [...outOfRange, ...second.out_of_range];
      ({ confirmed: counted, unconfirmed } = confirmIssues(first.usable, second.usable));
    }

    const report: Report = {
      version: 1,
      video: deps.videoPath,
      sha256: deps.fs.sha256(deps.videoPath),
      script: deps.scriptPath,
      model: deps.model,
      verdict: verdictFromIssues(counted),
      issues: counted,
      unconfirmed,
      out_of_range: outOfRange,
      passes,
      summary: firstRaw.summary,
      usage,
      createdAt: new Date().toISOString(),
    };
    return report;
    } finally {
    // The uploaded file is released after both passes, whatever the verdict was.
    await deps.fetcher(`${API}/v1beta/${file.name}`, { method: 'DELETE', headers: { 'x-goog-api-key': deps.key } }).catch(() => {});
  }
}

/** A failed run must not leave a PASS report behind: the stale report is removed before the run, and nothing is
 * written unless the run produced one. The reason for a failure is returned, not swallowed. */
export async function runAndRecord(deps: RunDeps): Promise<{ report: Report | null; wrote: boolean; reason?: string }> {
  const p = reportPath(deps.videoPath);
  deps.fs.remove(p);
  try {
    const report = await runQa(deps);
    deps.fs.write(p, JSON.stringify(report, null, 2));
    return { report, wrote: true };
  } catch (e) {
    return { report: null, wrote: false, reason: (e as Error).message };
  }
}

export function writeReport(deps: RunDeps, report: Report): string {
  const p = reportPath(deps.videoPath);
  deps.fs.write(p, JSON.stringify(report, null, 2));
  return p;
}
