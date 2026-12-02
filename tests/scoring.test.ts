import assert from "node:assert/strict";
import test from "node:test";
import {
  computeAssessmentResult,
  deduplicateEvidence,
  isValidTimestamp,
  labelFromScore,
  RUBRIC_DIMENSIONS,
  type EvidenceItem,
  type RawDimensionInput,
} from "../lib/scoring.ts";

test("rubric weights sum to exactly 100", () => {
  const total = RUBRIC_DIMENSIONS.reduce((sum, d) => sum + d.weight, 0);
  assert.equal(total, 100);
  assert.equal(RUBRIC_DIMENSIONS.length, 6);
});

test("classification boundaries map accurately", () => {
  assert.equal(labelFromScore(0), "Poor");
  assert.equal(labelFromScore(39), "Poor");
  assert.equal(labelFromScore(40), "Average");
  assert.equal(labelFromScore(59), "Average");
  assert.equal(labelFromScore(60), "Good");
  assert.equal(labelFromScore(79), "Good");
  assert.equal(labelFromScore(80), "Excellent");
  assert.equal(labelFromScore(100), "Excellent");
});

test("computeAssessmentResult sums weighted scores and clamps bounds", () => {
  const dims: RawDimensionInput[] = [
    { id: "opening_rapport", assessable: true, score: 13, explanation: "Warm greeting.", supportingEvidence: "00:20", recommendation: "None", confidence: "High" },
    { id: "facilitation_individual", assessable: true, score: 22, explanation: "Called everyone.", supportingEvidence: "05:00", recommendation: "Keep up", confidence: "High" },
    { id: "teaching_clarity", assessable: true, score: 18, explanation: "Clear steps.", supportingEvidence: "10:00", recommendation: "None", confidence: "High" },
    { id: "engagement_communication", assessable: true, score: 13, explanation: "Energetic.", supportingEvidence: "12:00", recommendation: "None", confidence: "High" },
    { id: "visual_technical", assessable: true, score: 9, explanation: "Clear cam.", supportingEvidence: "01:00", recommendation: "None", confidence: "High" },
    { id: "homework_closure", assessable: true, score: 12, explanation: "Recap + HW.", supportingEvidence: "25:00", recommendation: "None", confidence: "High" },
  ];
  const ev: EvidenceItem[] = [
    { id: "EV-1", dimension: "opening_rapport", timestamp: "00:20", observation: "Warm greeting", source: "multiple", impact: "Good start", sentiment: "positive", confidence: "high" },
  ];
  const res = computeAssessmentResult(dims, ev, "High");
  assert.equal(res.overallScore, 87);
  assert.equal(res.overallLabel, "Excellent");
  assert.equal(res.evidenceCoverage, "Full");
  assert.equal(res.unassessableDimensions.length, 0);
});

test("unassessable dimensions are normalized rather than penalized as zero", () => {
  const dims: RawDimensionInput[] = [
    { id: "opening_rapport", assessable: true, score: 12, explanation: "Good intro.", supportingEvidence: "00:10", recommendation: "None", confidence: "High" },
    { id: "facilitation_individual", assessable: true, score: 20, explanation: "Good checks.", supportingEvidence: "04:00", recommendation: "None", confidence: "High" },
    { id: "teaching_clarity", assessable: true, score: 16, explanation: "Clear.", supportingEvidence: "08:00", recommendation: "None", confidence: "High" },
    { id: "engagement_communication", assessable: true, score: 12, explanation: "Warm.", supportingEvidence: "10:00", recommendation: "None", confidence: "High" },
    { id: "visual_technical", assessable: true, score: 8, explanation: "Clear.", supportingEvidence: "01:00", recommendation: "None", confidence: "High" },
    // Recording cut off before closure -> 15 points not assessable (85 assessable max, 68 earned = 80%)
    { id: "homework_closure", assessable: false, score: null, explanation: "Video ended early.", supportingEvidence: "Not observed", recommendation: "Upload full video.", confidence: "Low" },
  ];
  const res = computeAssessmentResult(dims, [], "High");
  assert.equal(res.overallScore, 80);
  assert.equal(res.overallLabel, "Excellent");
  assert.equal(res.evidenceCoverage, "Partial");
  assert.equal(res.confidence, "Medium");
  assert.deepEqual(res.unassessableDimensions, ["Homework and lesson closure"]);
});

test("all unassessable dimensions yields Insufficient coverage and Low confidence", () => {
  const dims: RawDimensionInput[] = RUBRIC_DIMENSIONS.map((d) => ({
    id: d.id,
    assessable: false,
    score: null,
    explanation: "Corrupted media.",
    supportingEvidence: "None",
    recommendation: "Re-upload",
    confidence: "Low",
  }));
  const res = computeAssessmentResult(dims, [], "High");
  assert.equal(res.overallScore, 0);
  assert.equal(res.evidenceCoverage, "Insufficient");
  assert.equal(res.confidence, "Low");
});

test("deduplicateEvidence removes duplicates and validates timestamps", () => {
  assert.equal(isValidTimestamp("04:12"), true);
  assert.equal(isValidTimestamp("around 12:30"), true);
  assert.equal(isValidTimestamp("01:00-02:30"), true);
  assert.equal(isValidTimestamp("early in class"), false);

  const items: EvidenceItem[] = [
    { id: "1", dimension: "opening_rapport", timestamp: "00:30", observation: "Greeted students warmly.", source: "audio", impact: "Positive", sentiment: "positive", confidence: "high" },
    { id: "2", dimension: "opening_rapport", timestamp: "00:30", observation: "Greeted students warmly", source: "audio", impact: "Positive", sentiment: "positive", confidence: "high" },
    { id: "3", dimension: "teaching_clarity", timestamp: "invalid ts", observation: "Explained concept step by step.", source: "video", impact: "Clear", sentiment: "positive", confidence: "medium" },
  ];
  const deduped = deduplicateEvidence(items);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[1].timestamp, "Not timestamped");
});
