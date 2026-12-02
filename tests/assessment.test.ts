import assert from "node:assert/strict";
import test from "node:test";
import { buildFinalReport, modelOutputSchema, prepareTranscriptContext } from "../lib/assessment.ts";

test("prepareTranscriptContext cleans VTT headers and preserves multilingual text", () => {
  const vtt = `WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHello everyone, നമസ്കാരം!\n\n00:00:05.000 --> 00:00:08.000\nToday we learn chess.`;
  const cleaned = prepareTranscriptContext(vtt);
  assert.equal(cleaned.includes("WEBVTT"), false);
  assert.equal(cleaned.includes("നമസ്കാരം"), true);
});

test("modelOutputSchema rejects malformed output and buildFinalReport computes deterministic totals", () => {
  const bad = modelOutputSchema.safeParse({ confidence: "High" });
  assert.equal(bad.success, false);

  const validSample = {
    confidence: "Medium" as const,
    detectedLanguage: "English",
    recordingDuration: "28:00",
    summary: "The tutor delivered a structured chess lesson with individual questions and clear explanations.",
    dimensions: [
      { id: "opening_rapport" as const, assessable: true, score: 11, explanation: "Brief greeting before revision.", supportingEvidence: "00:30", recommendation: "Add new-joiner intro.", confidence: "Medium" as const },
      { id: "facilitation_individual" as const, assessable: true, score: 20, explanation: "Called students individually.", supportingEvidence: "08:00", recommendation: "Keep distributing turns.", confidence: "High" as const },
      { id: "teaching_clarity" as const, assessable: true, score: 16, explanation: "Step-by-step board examples.", supportingEvidence: "12:00", recommendation: "Add mid-lesson recap.", confidence: "High" as const },
      { id: "engagement_communication" as const, assessable: true, score: 10, explanation: "Calm tone, some passive video.", supportingEvidence: "15:00", recommendation: "Increase vocal energy.", confidence: "Medium" as const },
      { id: "visual_technical" as const, assessable: true, score: 8, explanation: "8x8 background present; cam off during share.", supportingEvidence: "04:00", recommendation: "Check lighting.", confidence: "High" as const },
      { id: "homework_closure" as const, assessable: true, score: 7, explanation: "Recapped lesson; no HW observed.", supportingEvidence: "27:30", recommendation: "Assign explicit HW.", confidence: "High" as const },
    ],
    evidence: [
      { id: "EV-1", dimension: "opening_rapport" as const, timestamp: "00:30", observation: "Greeted class briefly.", source: "audio" as const, impact: "Warm start", sentiment: "positive" as const, confidence: "medium" as const },
      { id: "EV-2", dimension: "facilitation_individual" as const, timestamp: "08:00", observation: "Asked individual questions.", source: "multiple" as const, impact: "Active participation", sentiment: "positive" as const, confidence: "high" as const },
      { id: "EV-3", dimension: "homework_closure" as const, timestamp: "27:30", observation: "Ended without homework.", source: "audio" as const, impact: "Missed practice", sentiment: "negative" as const, confidence: "high" as const },
    ],
    checklist: [
      { key: "virtual_background", label: "Virtual background and setup", status: "Observed" as const, detail: "8x8 background visible." },
      { key: "camera_face", label: "Camera on and face visible", status: "Partial" as const, detail: "Camera off during screen share." },
      { key: "rapport_intro", label: "Rapport and new-joiner welcome", status: "Partial" as const, detail: "Brief greeting only." },
      { key: "individual_checkins", label: "Individual student check-ins", status: "Observed" as const, detail: "Called learners individually." },
      { key: "homework_closure", label: "Homework and lesson closure", status: "Missing" as const, detail: "No HW assigned." },
    ],
    timeline: [
      { timestamp: "00:30", event: "Lesson Opening", indicator: "Positive" as const, observation: "Greeted students.", whyItMatters: "Sets welcoming tone." },
      { timestamp: "27:30", event: "Lesson Closure", indicator: "Improvement" as const, observation: "Wrapped up without HW.", whyItMatters: "HW reinforces concepts." },
    ],
    strengths: ["Individual student check-ins", "Clear step-by-step board explanations"],
    priorities: [
      { title: "Assign explicit homework", whatHappened: "No HW given at closure.", whyItMatters: "Reinforces independent practice.", action: "Share 2-3 practice puzzles at the end.", example: "Solve puzzles 1-3 before next class." },
    ],
    coachingNote: "Good individual check-ins and clear board explanations. Next time, bring more energy and assign explicit homework at the end.",
    safeguards: [],
    limitations: ["Off-camera student engagement cannot be verified from video alone."],
  };

  const parsed = modelOutputSchema.safeParse(validSample);
  assert.equal(parsed.success, true);
  if (parsed.success) {
    const report = buildFinalReport(parsed.data, true);
    assert.equal(report.overallScore, 72);
    assert.equal(report.overallLabel, "Good");
    assert.equal(report.transcriptSupplied, true);
  }
});
