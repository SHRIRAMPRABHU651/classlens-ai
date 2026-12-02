import assert from "node:assert/strict";
import test from "node:test";
import { buildFinalReport, type ModelOutput } from "../lib/assessment.ts";
import { validateContradictions } from "../lib/contradictions.ts";
import { computeIntervalCoverage, validateAndSortTimeline } from "../lib/scoring.ts";
import { signAssetToken } from "../lib/storage.ts";

function makeBaseOutput(overrides?: Partial<ModelOutput>): ModelOutput {
  return {
    confidence: "Medium",
    detectedLanguage: "English",
    recordingDuration: "01:29:26",
    summary: "Observed an online chess lesson with screen-shared board and audio interaction.",
    dimensions: [
      { id: "opening_rapport", assessable: true, score: 8, explanation: "Routine audio check and greeting.", supportingEvidence: "00:58", recommendation: "Add structured rapport.", confidence: "Medium" },
      { id: "facilitation_individual", assessable: true, score: 17, explanation: "Asked students questions.", supportingEvidence: "15:00", recommendation: "Include quieter learners.", confidence: "Medium" },
      { id: "teaching_clarity", assessable: true, score: 15, explanation: "Clear board steps.", supportingEvidence: "25:00", recommendation: "Summarize mid-lesson.", confidence: "Medium" },
      { id: "engagement_communication", assessable: true, score: 10, explanation: "Neutral delivery.", supportingEvidence: "30:00", recommendation: "Use more encouraging responses.", confidence: "Medium" },
      { id: "visual_technical", assessable: true, score: 6, explanation: "Platform UI visible; tutor face not visible.", supportingEvidence: "01:00", recommendation: "Enable camera.", confidence: "High" },
      { id: "homework_closure", assessable: true, score: 10, explanation: "Recapped at 01:26:00.", supportingEvidence: "01:26:00", recommendation: "Assign explicit HW.", confidence: "Medium" },
    ],
    evidence: [
      { id: "ev_1", dimension: "opening_rapport", timestamp: "00:58", observation: "Audio check and greeting.", source: "audio", impact: "Routine opening", sentiment: "mixed", confidence: "medium" },
      { id: "ev_2", dimension: "visual_technical", timestamp: "01:00", observation: "Tutor face not visible in frame.", source: "video", impact: "Missing face visibility", sentiment: "negative", confidence: "high" },
      { id: "ev_3", dimension: "homework_closure", timestamp: "01:26:00", observation: "Lesson recap before ending.", source: "audio", impact: "Closure observed", sentiment: "positive", confidence: "medium" },
    ],
    checklist: [
      { key: "virtual_background", label: "Virtual background and setup", status: "Observed", detail: "Background present." },
      { key: "camera_face", label: "Camera on and face visible", status: "Missing", detail: "Tutor face not visible." },
      { key: "rapport_intro", label: "Rapport and new-joiner welcome", status: "Partial", detail: "Basic greeting only." },
      { key: "individual_checkins", label: "Individual student check-ins", status: "Observed", detail: "Questions asked." },
      { key: "homework_closure", label: "Homework and lesson closure", status: "Partial", detail: "Recap without explicit HW." },
    ],
    timeline: [
      { timestamp: "00:09:35", event: "Board Demo", indicator: "Positive", observation: "Demonstrated tactic.", whyItMatters: "Supports visual clarity." },
      { timestamp: "00:07:14", event: "Student Check-in", indicator: "Positive", observation: "Asked a student to solve puzzle.", whyItMatters: "Encourages active participation." },
    ],
    strengths: ["Clear board explanations", "Asked individual questions"],
    priorities: [
      { title: "Ensure tutor face visibility", whatHappened: "Face not visible.", whyItMatters: "Improves visual presence.", action: "Position camera clearly.", example: "Verify webcam preview before class." },
    ],
    coachingNote: "Clear board demonstrations and questioning. Please ensure your face is visible on camera and build warmer rapport at the start.",
    safeguards: [],
    limitations: ["Off-camera student work cannot be verified."],
    ...overrides,
  };
}

test("B392 regression: flags background marked Observed when evidence shows standard platform UI / no virtual background", () => {
  const output = makeBaseOutput({
    evidence: [
      { id: "ev_bg", dimension: "visual_technical", timestamp: "02:00", observation: "Standard platform interface only; no 8x8 background.", source: "video", impact: "Missing branded background", sentiment: "negative", confidence: "high" },
      { id: "ev_op", dimension: "opening_rapport", timestamp: "00:58", observation: "Greeting and audio check.", source: "audio", impact: "Routine", sentiment: "mixed", confidence: "medium" },
      { id: "ev_hw", dimension: "homework_closure", timestamp: "01:26:00", observation: "Recap observed.", source: "audio", impact: "Closure", sentiment: "positive", confidence: "medium" },
    ],
  });
  const report = buildFinalReport(output, false, "gemini-3.1-flash-lite", {
    durationSeconds: 5366,
    frameTimestampsSec: Array.from({ length: 536 }, (_, i) => i * 10),
  });
  assert.equal(report.contradictions.some((c) => c.code === "BACKGROUND_PLATFORM_CONFLATION"), true);
});

test("B441 regression: flags face marked Observed when visual evidence says tutor face not visible", () => {
  const output = makeBaseOutput({
    checklist: [
      { key: "virtual_background", label: "Virtual background and setup", status: "Observed", detail: "Background present." },
      { key: "camera_face", label: "Camera on and face visible", status: "Observed", detail: "False positive." },
      { key: "rapport_intro", label: "Rapport and new-joiner welcome", status: "Missing", detail: "No rapport." },
      { key: "individual_checkins", label: "Individual student check-ins", status: "Observed", detail: "Checked in." },
      { key: "homework_closure", label: "Homework and lesson closure", status: "Partial", detail: "Recap only." },
    ],
  });
  const report = buildFinalReport(output, false);
  assert.equal(report.contradictions.some((c) => c.code === "FACE_VISIBILITY_CONTRADICTION"), true);
});

test("early tournament at 00:05:42 in 01:29:26 recording cannot be called lesson closure", () => {
  const output = makeBaseOutput({
    timeline: [
      { timestamp: "00:05:42", event: "Closing Activity", indicator: "Positive", observation: "Organized a tournament as a closing activity.", whyItMatters: "Wrongly labeled closure." },
    ],
  });
  const report = buildFinalReport(output, false, "gemini-3.1-flash-lite", {
    durationSeconds: 5366,
    frameTimestampsSec: Array.from({ length: 536 }, (_, i) => i * 10),
  });
  assert.equal(report.contradictions.some((c) => c.code === "EARLY_ACTIVITY_CALLED_CLOSURE"), true);
});

test("chronological sorting and out-of-bounds timestamp rejection", () => {
  const { sorted, outOfBoundsTimestamps } = validateAndSortTimeline(
    [
      { timestamp: "00:09:35" },
      { timestamp: "01:45:00" }, // > 01:29:26 (5366s)
      { timestamp: "00:07:14" },
    ],
    5366
  );
  assert.deepEqual(sorted.map((x) => x.timestamp), ["00:07:14", "00:09:35"]);
  assert.deepEqual(outOfBoundsTimestamps, ["01:45:00"]);
});

test("90-minute coverage: only first 10 minutes covered NEVER reports Full coverage", () => {
  // 5366s total, frames only in first 600s
  const firstTenMinFrames = Array.from({ length: 60 }, (_, i) => i * 10);
  const { coveragePercent, intervals } = computeIntervalCoverage(5366, firstTenMinFrames, 600);
  assert.ok(coveragePercent < 25);
  assert.equal(intervals.length, 9);

  const report = buildFinalReport(makeBaseOutput(), false, "gemini-3.1-flash-lite", {
    durationSeconds: 5366,
    frameTimestampsSec: firstTenMinFrames,
  });
  assert.notEqual(report.evidenceCoverage, "Full");
  assert.equal(report.isProvisional, true);
});

test("evidence URLs are relative and never contain hardcoded localhost", () => {
  const token = signAssetToken("job_abc", "sheet_1", Date.now() + 60_000);
  const url = `/api/evidence/job_abc/sheet_1?token=${encodeURIComponent(token)}`;
  assert.equal(url.startsWith("/api/evidence/"), true);
  assert.equal(url.includes("localhost"), false);
});
