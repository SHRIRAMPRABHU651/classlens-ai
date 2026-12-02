import assert from "node:assert/strict";
import test from "node:test";
import { validateContradictions } from "../lib/contradictions.ts";
import { computeAssessmentResult, type EvidenceItem, type RawDimensionInput } from "../lib/scoring.ts";

test("contradiction validator flags B441-style face visibility conflict and attendance conflation", () => {
  const dims: RawDimensionInput[] = [
    { id: "opening_rapport", assessable: true, score: 13, explanation: "Checked attendance.", supportingEvidence: "00:20", recommendation: "Build rapport.", confidence: "Medium" },
    { id: "facilitation_individual", assessable: true, score: 18, explanation: "Asked questions.", supportingEvidence: "05:00", recommendation: "Keep up.", confidence: "Medium" },
    { id: "teaching_clarity", assessable: true, score: 14, explanation: "Clear.", supportingEvidence: "08:00", recommendation: "None.", confidence: "Medium" },
    { id: "engagement_communication", assessable: true, score: 9, explanation: "Flat tone.", supportingEvidence: "10:00", recommendation: "More warmth.", confidence: "Medium" },
    { id: "visual_technical", assessable: true, score: 5, explanation: "Face not visible.", supportingEvidence: "01:00", recommendation: "Adjust camera.", confidence: "High" },
    { id: "homework_closure", assessable: true, score: 8, explanation: "Tournament only.", supportingEvidence: "25:00", recommendation: "Assign HW.", confidence: "Medium" },
  ];
  const ev: EvidenceItem[] = [
    { id: "e1", dimension: "visual_technical", timestamp: "01:00", observation: "Tutor face not visible in frame despite virtual background.", source: "video", impact: "Missing visual presence", sentiment: "negative", confidence: "high" },
    { id: "e2", dimension: "opening_rapport", timestamp: "00:20", observation: "Only attendance confirmation occurred.", source: "audio", impact: "No rapport", sentiment: "negative", confidence: "medium" },
    { id: "e3", dimension: "homework_closure", timestamp: "25:00", observation: "Class ended after tournament match.", source: "audio", impact: "No HW", sentiment: "negative", confidence: "medium" },
  ];

  const scored = computeAssessmentResult(dims, ev, "Medium");
  const flags = validateContradictions({
    summary: "Tutor face not visible during the lesson.",
    dimensions: scored.dimensions,
    evidence: ev,
    checklist: [
      { key: "virtual_background", label: "Virtual background and setup", status: "Observed", detail: "Present" },
      { key: "camera_face", label: "Camera on and face visible", status: "Observed", detail: "Claimed visible" },
      { key: "rapport_intro", label: "Rapport and new-joiner welcome", status: "Missing", detail: "Skipped" },
      { key: "individual_checkins", label: "Individual student check-ins", status: "Observed", detail: "Present" },
      { key: "homework_closure", label: "Homework and lesson closure", status: "Observed", detail: "Claimed observed" },
    ],
    evidenceCoverage: scored.evidenceCoverage,
  });

  const codes = flags.map((f) => f.code);
  assert.equal(codes.includes("FACE_VISIBILITY_CONTRADICTION"), true);
  assert.equal(codes.includes("RAPPORT_ATTENDANCE_CONFLATION"), true);
  assert.equal(codes.includes("HOMEWORK_UNSUPPORTED"), true);
  assert.equal(codes.includes("TOURNAMENT_NOT_RECAP_OR_HW"), true);
});

test("minimum evidence coverage threshold marks low-coverage scores as provisional", () => {
  const dims: RawDimensionInput[] = [
    { id: "opening_rapport", assessable: true, score: 15, explanation: "Great start.", supportingEvidence: "00:10", recommendation: "None", confidence: "High" },
    { id: "facilitation_individual", assessable: false, score: null, explanation: "Missing.", supportingEvidence: "None", recommendation: "None", confidence: "Low" },
    { id: "teaching_clarity", assessable: false, score: null, explanation: "Missing.", supportingEvidence: "None", recommendation: "None", confidence: "Low" },
    { id: "engagement_communication", assessable: false, score: null, explanation: "Missing.", supportingEvidence: "None", recommendation: "None", confidence: "Low" },
    { id: "visual_technical", assessable: false, score: null, explanation: "Missing.", supportingEvidence: "None", recommendation: "None", confidence: "Low" },
    { id: "homework_closure", assessable: false, score: null, explanation: "Missing.", supportingEvidence: "None", recommendation: "None", confidence: "Low" },
  ];
  const res = computeAssessmentResult(dims, [], "High");
  assert.equal(res.evidenceCoveragePercent, 15);
  assert.equal(res.isProvisional, true);
  assert.equal(res.confidence, "Low");
});
