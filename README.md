# ai-media-qa-gate

The last gate before a rendered lesson video goes out. It answers two questions, and it is careful about both:

- **Is this video actually OK?** The answer is only as good as the claim, so a claim is checked twice, and a
  timestamp that is not inside the file is not a defect in it.
- **Is this the file that was checked?** A report that says PASS is worthless if the file changed after it was
  written, or if the picture was re-encoded while the audio was being fixed.

Nothing here calls a model or runs ffmpeg in the tests. Every test answers from recorded synthetic fixtures.

## How it works

1. Read the file: its length and whether it has audio. Without a length, a timestamp in an answer cannot be
   checked against anything, so the run stops before it spends a call.
2. Upload the file (resumable), poll until it is ready — bounded, and it says so when the bound is reached.
3. Ask the model to watch and listen against the script. The answer is validated field by field; anything
   malformed is an error, not a pass.
4. The verdict is computed here from the issues: any high or medium issue is a FLAG. A summary that says the
   video is fine does not make it fine. Low issues are recorded but never block.
5. A blocking claim is confirmed by a second independent pass, only when there is a blocking claim to confirm.
   The confirmation is one-to-one and nearest-in-time first: one answer can confirm one claim, so two defects
   close together cannot both be confirmed by the same answer. Anything not confirmed is listed, not counted.
6. Write the report next to the video. `assertQaPass` is what an upload step calls: it passes only when a
   report exists, says PASS, and its hash is the hash of the bytes being uploaded.

The loudness step is separate and is measured, not assumed: pass 1 measures, pass 2 applies what pass 1
measured, the last fraction is trimmed behind a limiter (capped), and then the finished file is measured
again. The video stream is copied and its hash is compared before and after — if the picture changed, the
file is not the one that was watched, and that is a failure, not a warning.

## What this handles that a simple check does not

- **A claim that cannot be checked.** A timestamp outside the measured file is recorded with the reason and
  never counted. If the file's length cannot be read at all, the run fails closed rather than accepting
  timestamps on trust.
- **Confirmation that counts twice.** The match is one-to-one, nearest in time first.
- **Fail closed, in words.** No key, an unreadable answer twice, no audio, a bound reached: each says what
  happened and exits non-zero. A failed run removes any stale PASS report before it starts, so a PASS from an
  earlier run cannot let an upload go.
- **Bounded waits.** The readiness poll has a stated number of polls.
- **The trim is capped.** If loudnorm landed more than 3 dB from target, the run reports that as a problem
  instead of moving the level by whatever it was asked to.

## Run it

```bash
npm install
cp .env.example .env      # the key is required; nothing is asked without it
npm test                  # vitest, capped at 2 workers
npm run typecheck
```

The tests need no network and no ffmpeg: the model client takes `fetch` as a parameter, the ffmpeg step takes
a runner as a parameter, and the file contract is an interface with an in-memory implementation.

## Test results

```
Test Files  6 passed (6)
     Tests  28 passed (28)
```

`npx tsc --noEmit` is clean, and `npm ci` works from a fresh clone (the lockfile is committed). The identifier
scan is empty; the scan pattern is kept out of this README on purpose, because pasting it here would itself
name the internal boxes the scan is looking for. The secret scan finds nothing.

The red-first order is in `tests/red-first.test.ts`. Both cases were run red against the behaviour as it
was written (`2 failed | 0 passed`): `expected [10, 20] to equal [10]` (one second-pass answer confirming two
first-pass claims) and `expected 'FLAG' to be 'PASS'` (an invented timestamp at 120 s in a 90 s file). Then the
two rules were implemented and both cases pass.

## Live versus fixtures

Nothing in this repository was exercised against a real model or a real ffmpeg run. Every test here answers
from recorded synthetic fixtures in `fixtures/`, and the sample script in `fixtures/library-script.json` is
synthetic. The rules — the -14 LUFS target, the -1 dBTP ceiling, the 3 dB trim cap, the 15 s confirmation
window — are the ones the original pipeline used; the tests prove the code follows them, not that a real
render was ever measured.

## What this is not

It is not a renderer, not a scheduler, and it does not fetch the model's answer for you: it is the decision
layer — what may be trusted, what may be counted as a defect, and what may be uploaded.

MIT licensed.
