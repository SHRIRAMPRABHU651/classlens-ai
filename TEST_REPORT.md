# Test Report

Executed on **2026-12-02** against the final codebase (`17/17` automated tests passing):

- **Unit & Integration Suite (`npm test` -> `node --test tests/*.test.ts`)**: **17/17 Passed, 0 Failed**
  - `tests/ffmpeg.test.ts` (2/2): Verified real `ffprobe` metadata, 2-second dense audit frame extraction, 4x3 contact sheet generation, mono 16kHz audio extraction, 5s audio clip extraction, corrupted media rejection, and 90-minute (5400s) chunk planning.
  - `tests/jobs.test.ts` (2/2): Verified durable job creation, idempotency deduplication, atomic job claiming, cancellation, deletion, and HMAC-signed private asset token validation/expiry.
  - `tests/contradictions.test.ts` (2/2): Verified B441-style face visibility contradiction, attendance/rapport conflation, unsupported homework, tournament/recap conflation, and provisional low-coverage warning.
  - `tests/scoring.test.ts` (6/6): Verified 100-point rubric weights, 4-class thresholds, score clamping, unassessable normalization, insufficient coverage, and evidence deduplication.
  - `tests/security.test.ts` (3/3): Verified SSRF private/loopback/link-local/cloud-metadata IP blocking, HTTPS enforcement, and Google Drive link normalization.
  - `tests/assessment.test.ts` (2/2): Verified VTT cleaning with Malayalam Unicode, malformed JSON rejection, and deterministic report assembly.
- **Type Check (`npx tsc --noEmit`)**: **Passed** (exit code 0).
- **Production Build (`npm run build`)**: **Passed** (Next.js 16.4.6 Turbopack; all 9 routes compiled).
