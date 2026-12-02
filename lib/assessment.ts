import { Type, type Schema } from "@google/genai";
import { createWriteStream } from "node:fs";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { getConfig } from "./config.ts";
import { validateContradictions, type ContradictionFlag } from "./contradictions.ts";
import {
  computeAssessmentResult,
  computeIntervalCoverage,
  deduplicateEvidence,
  parseTimestampToSeconds,
  RUBRIC_DIMENSIONS,
  validateAndSortTimeline,
  type CoverageInterval,
  type EvidenceItem,
  type RawDimensionInput,
} from "./scoring.ts";
import { normalizeVideoUrl, safeFetchFollowingRedirects } from "./url-security.ts";

export const MAX_VIDEO_BYTES = 500 * 1024 * 1024; // 500 MB
export const MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024; // 2 MB

const dimensionIdEnum = [
  "opening_rapport",
  "facilitation_individual",
  "teaching_clarity",
  "engagement_communication",
  "visual_technical",
  "homework_closure",
] as const;

export const modelOutputSchema = z.object({
  confidence: z.enum(["Low", "Medium", "High"]),
  detectedLanguage: z.string().min(2).max(80),
  recordingDuration: z.string().min(2).max(40),
  summary: z.string().min(25).max(800),
  dimensions: z
    .array(
      z.object({
        id: z.enum(dimensionIdEnum),
        assessable: z.boolean(),
        score: z.number().nullable(),
        explanation: z.string().min(10).max(500),
        supportingEvidence: z.string().min(3).max(400),
        recommendation: z.string().min(4).max(350),
        confidence: z.enum(["Low", "Medium", "High"]),
      })
    )
    .length(6),
  evidence: z
    .array(
      z.object({
        id: z.string().min(2).max(20),
        dimension: z.enum(dimensionIdEnum),
        timestamp: z.string().max(40),
        observation: z.string().min(8).max(350),
        source: z.enum(["video", "audio", "transcript", "multiple"]),
        impact: z.string().min(6).max(260),
        sentiment: z.enum(["positive", "negative", "mixed", "insufficient"]),
        confidence: z.enum(["low", "medium", "high"]),
      })
    )
    .min(3)
    .max(18),
  checklist: z
    .array(
      z.object({
        key: z.string().min(2).max(40),
        label: z.string().min(3).max(80),
        status: z.enum(["Observed", "Partial", "Missing", "Not assessable"]),
        detail: z.string().min(4).max(220),
      })
    )
    .length(5),
  timeline: z
    .array(
      z.object({
        timestamp: z.string().min(2).max(30),
        event: z.string().min(3).max(90),
        indicator: z.enum(["Positive", "Improvement", "Technical"]),
        observation: z.string().min(8).max(280),
        whyItMatters: z.string().min(6).max(220),
      })
    )
    .min(2)
    .max(8),
  strengths: z.array(z.string().min(6).max(260)).min(2).max(5),
  priorities: z
    .array(
      z.object({
        title: z.string().min(4).max(100),
        whatHappened: z.string().min(8).max(260),
        whyItMatters: z.string().min(8).max(240),
        action: z.string().min(8).max(260),
        example: z.string().min(6).max(240),
      })
    )
    .min(1)
    .max(4),
  coachingNote: z.string().min(20).max(650),
  safeguards: z.array(z.string().max(300)).max(5),
  limitations: z.array(z.string().min(8).max(280)).min(1).max(5),
});

export type ModelOutput = z.infer<typeof modelOutputSchema>;

export interface AssessmentReport {
  overallLabel: "Poor" | "Average" | "Good" | "Excellent";
  overallScore: number;
  confidence: "Low" | "Medium" | "High";
  evidenceCoverage: "Full" | "Partial" | "Limited" | "Insufficient";
  evidenceCoveragePercent: number;
  isProvisional: boolean;
  unassessableDimensions: string[];
  coverageIntervals?: CoverageInterval[];
  recordingDuration: string;
  detectedLanguage: string;
  processingModel: string;
  transcriptSupplied: boolean;
  assessedAt: string;
  summary: string;
  dimensions: ReturnType<typeof computeAssessmentResult>["dimensions"];
  evidence: EvidenceItem[];
  contradictions: ContradictionFlag[];
  checklist: ModelOutput["checklist"];
  timeline: ModelOutput["timeline"];
  strengths: string[];
  priorities: ModelOutput["priorities"];
  coachingNote: string;
  safeguards: string[];
  limitations: string[];
}

export const geminiResponseSchema: Schema = {
  type: Type.OBJECT,
  properties: {
    confidence: { type: Type.STRING, enum: ["Low", "Medium", "High"] },
    detectedLanguage: { type: Type.STRING },
    recordingDuration: { type: Type.STRING },
    summary: { type: Type.STRING },
    dimensions: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING, enum: [...dimensionIdEnum] },
          assessable: { type: Type.BOOLEAN },
          score: { type: Type.INTEGER, nullable: true },
          explanation: { type: Type.STRING },
          supportingEvidence: { type: Type.STRING },
          recommendation: { type: Type.STRING },
          confidence: { type: Type.STRING, enum: ["Low", "Medium", "High"] },
        },
        required: [
          "id",
          "assessable",
          "score",
          "explanation",
          "supportingEvidence",
          "recommendation",
          "confidence",
        ],
      },
    },
    evidence: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          dimension: { type: Type.STRING, enum: [...dimensionIdEnum] },
          timestamp: { type: Type.STRING },
          observation: { type: Type.STRING },
          source: { type: Type.STRING, enum: ["video", "audio", "transcript", "multiple"] },
          impact: { type: Type.STRING },
          sentiment: {
            type: Type.STRING,
            enum: ["positive", "negative", "mixed", "insufficient"],
          },
          confidence: { type: Type.STRING, enum: ["low", "medium", "high"] },
        },
        required: [
          "id",
          "dimension",
          "timestamp",
          "observation",
          "source",
          "impact",
          "sentiment",
          "confidence",
        ],
      },
    },
    checklist: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          key: { type: Type.STRING },
          label: { type: Type.STRING },
          status: {
            type: Type.STRING,
            enum: ["Observed", "Partial", "Missing", "Not assessable"],
          },
          detail: { type: Type.STRING },
        },
        required: ["key", "label", "status", "detail"],
      },
    },
    timeline: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          timestamp: { type: Type.STRING },
          event: { type: Type.STRING },
          indicator: { type: Type.STRING, enum: ["Positive", "Improvement", "Technical"] },
          observation: { type: Type.STRING },
          whyItMatters: { type: Type.STRING },
        },
        required: ["timestamp", "event", "indicator", "observation", "whyItMatters"],
      },
    },
    strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
    priorities: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          whatHappened: { type: Type.STRING },
          whyItMatters: { type: Type.STRING },
          action: { type: Type.STRING },
          example: { type: Type.STRING },
        },
        required: ["title", "whatHappened", "whyItMatters", "action", "example"],
      },
    },
    coachingNote: { type: Type.STRING },
    safeguards: { type: Type.ARRAY, items: { type: Type.STRING } },
    limitations: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: [
    "confidence",
    "detectedLanguage",
    "recordingDuration",
    "summary",
    "dimensions",
    "evidence",
    "checklist",
    "timeline",
    "strengths",
    "priorities",
    "coachingNote",
    "safeguards",
    "limitations",
  ],
};

export function prepareTranscriptContext(raw: string): string {
  const cleaned = raw
    .replace(/\r\n/g, "\n")
    .replace(/^WEBVTT.*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return cleaned.slice(0, 28000);
}

export function buildAssessmentPrompt(transcriptText?: string): string {
  const weightsList = RUBRIC_DIMENSIONS.map((d) => `- "${d.id}" (${d.name}): 0 to ${d.weight} points`).join("\n");

  const prompt = `You are ClassLens, a principal online-education quality reviewer evaluating a recorded children's class.
Analyse the video, audio, and any supplied transcript using ONLY directly observable evidence.

MULTILINGUAL & FAIRNESS RULES:
- Classes may be in English, Malayalam, Hindi, or bilingual mixes. Evaluate teaching quality fairly regardless of language, accent, or speaking style. Report detected language(s) in "detectedLanguage". If language cannot be reliably determined, state "Unclear".
- NEVER include children's or tutors' personal names in the output; refer to "the tutor", "a student", or "learners".
- Do NOT use face recognition or infer demographics, emotions, intelligence, or attention from facial expressions.

SIX-DIMENSION WEIGHTED RUBRIC (return ALL 6 in "dimensions" with exact ids; set assessable=false and score=null if recording lacks evidence for that dimension):
${weightsList}

DIMENSION EVALUATION CRITERIA:
1. opening_rapport (0-15): Distinguish technical audio/mic checks and attendance confirmation from genuine rapport building, friendly welcome, new-joiner self-introductions, and communicating the lesson objective. Routine attendance/audio check alone is NOT strong rapport (score <= 9 if rapport/new-joiner welcome is absent).
2. facilitation_individual (0-25): Asking questions to different students, checking individual understanding, distributing participation fairly, responding to answers, giving think time, adapting when students struggle. (Do not assume students are ignored merely because they are off-camera/silent.)
3. teaching_clarity (0-20): Clear topic intro, step-by-step explanations, relevant examples, explaining why/how, connecting prior lessons, useful visual demos, checking understanding, logical sequence, summarizing.
4. engagement_communication (0-15): Encouraging verbal responses, supportive feedback, natural interaction, positive language, pacing, varied activities. Do NOT infer internal happiness/emotions from facial expressions or voice alone.
5. visual_technical (0-10): Separate: (a) standard platform UI, (b) virtual background / 8x8 branded background, and (c) actual tutor webcam face visibility. A visible chessboard, platform UI, or virtual background does NOT prove the tutor's face is visible. Do NOT mark 8x8 background Observed merely because the class platform UI is visible. Camera off during screen sharing is NOT automatically a teaching problem.
6. homework_closure (0-15): Inspect the ACTUAL FINAL 5-10 MINUTES of the recording for recap, explicit homework assignment, clear instructions, final questions, and closing. NEVER treat an early or mid-lesson game/tournament as lesson closure or homework. Mark assessable=false if the recording ends before closure.

EVIDENCE-FIRST RULES:
- Populate "evidence" with 6-14 distinct, non-duplicated observations linked to specific dimensions and timestamps (or "Not timestamped" if unclear).
- NEVER invent timestamps or spoken quotes.
- Distinguish NOT OBSERVED / NOT ASSESSABLE from negative evidence.
- Distinguish technical issues from teaching issues.
- Do not repeat the same observation across multiple dimensions.
- When evidence is weak or partial, lower confidence.

8x8 OPERATIONAL CHECKLIST (separate from teaching quality score; return exactly 5 items):
- key: "virtual_background", label: "Virtual background and setup"
- key: "camera_face", label: "Camera on and face visible"
- key: "rapport_intro", label: "Rapport and new-joiner welcome"
- key: "individual_checkins", label: "Individual student check-ins"
- key: "homework_closure", label: "Homework and lesson closure"
Statuses: "Observed" | "Partial" | "Missing" | "Not assessable".

CHRONOLOGICAL TIMELINE, PRIORITIES & COACHING NOTE:
- "timeline": 3-6 chronological moments with real timestamps, event title, indicator ("Positive" | "Improvement" | "Technical"), observation, and whyItMatters.
- "priorities": 2-4 ranked improvements with title, whatHappened, whyItMatters, action, and a practical example.
- "coachingNote": Respectful, manager-style coaching note acknowledging strengths and top 1-2 actionable improvements.`;

  if (transcriptText && transcriptText.trim().length > 0) {
    const prepared = prepareTranscriptContext(transcriptText);
    return `${prompt}\n\nSUPPLIED TRANSCRIPT (use alongside video/audio; never let one modality make unsupported claims about another):\n${prepared}`;
  }
  return prompt;
}

export function buildFinalReport(
  modelOutput: ModelOutput,
  transcriptSupplied: boolean,
  processingModel = "gemini-3.1-flash-lite",
  mediaStats?: { durationSeconds?: number; frameTimestampsSec?: number[] }
): AssessmentReport {
  const durationSeconds =
    mediaStats?.durationSeconds ??
    parseTimestampToSeconds(modelOutput.recordingDuration) ??
    undefined;

  const dedupedEvidence = deduplicateEvidence(modelOutput.evidence as EvidenceItem[]);
  const { sorted: sortedTimeline, outOfBoundsTimestamps } = validateAndSortTimeline(
    modelOutput.timeline,
    durationSeconds
  );

  const intervalStats =
    durationSeconds && mediaStats?.frameTimestampsSec
      ? computeIntervalCoverage(durationSeconds, mediaStats.frameTimestampsSec, 600)
      : undefined;

  const computed = computeAssessmentResult(
    modelOutput.dimensions as RawDimensionInput[],
    dedupedEvidence,
    modelOutput.confidence,
    RUBRIC_DIMENSIONS,
    getConfig().minEvidenceCoverage
  );

  let evidenceCoverage = computed.evidenceCoverage;
  let evidenceCoveragePercent = computed.evidenceCoveragePercent;
  if (intervalStats) {
    evidenceCoveragePercent = Math.min(
      computed.evidenceCoveragePercent,
      intervalStats.coveragePercent
    );
    if (intervalStats.coveragePercent < 85 && evidenceCoverage === "Full") {
      evidenceCoverage = intervalStats.coveragePercent >= 50 ? "Partial" : "Limited";
    }
  }

  const contradictions = validateContradictions({
    summary: modelOutput.summary,
    dimensions: computed.dimensions,
    evidence: dedupedEvidence,
    checklist: modelOutput.checklist,
    evidenceCoverage,
    durationSeconds,
    intervalCoveragePercent: intervalStats?.coveragePercent,
    outOfBoundsTimestamps,
    timeline: sortedTimeline,
  });

  return {
    overallLabel: computed.overallLabel,
    overallScore: computed.overallScore,
    confidence: computed.confidence,
    evidenceCoverage,
    evidenceCoveragePercent,
    isProvisional: evidenceCoveragePercent < getConfig().minEvidenceCoverage,
    unassessableDimensions: computed.unassessableDimensions,
    coverageIntervals: intervalStats?.intervals,
    recordingDuration: modelOutput.recordingDuration,
    detectedLanguage: modelOutput.detectedLanguage,
    processingModel,
    transcriptSupplied,
    assessedAt: new Date().toISOString(),
    summary: modelOutput.summary,
    dimensions: computed.dimensions,
    evidence: dedupedEvidence,
    contradictions,
    checklist: modelOutput.checklist,
    timeline: sortedTimeline,
    strengths: modelOutput.strengths,
    priorities: modelOutput.priorities,
    coachingNote: modelOutput.coachingNote,
    safeguards: modelOutput.safeguards,
    limitations: modelOutput.limitations,
  };
}

function inferMimeType(contentType: string | null, url: string): string {
  const clean = contentType?.split(";")[0]?.trim().toLowerCase();
  if (clean && clean.startsWith("video/")) return clean;
  const lowerUrl = url.toLowerCase();
  if (lowerUrl.includes(".webm")) return "video/webm";
  if (lowerUrl.includes(".mov")) return "video/quicktime";
  if (lowerUrl.includes(".mkv")) return "video/x-matroska";
  if (lowerUrl.includes(".avi")) return "video/x-msvideo";
  return "video/mp4";
}

async function fetchWithDriveConfirm(url: string): Promise<Response> {
  const response = await safeFetchFollowingRedirects(url);
  const contentType = response.headers.get("content-type") || "";

  if (
    contentType.includes("text/html") &&
    (url.includes("drive.google.com") || url.includes("drive.usercontent.google.com"))
  ) {
    const html = await response.text();
    const actionMatch = html.match(/action="([^"]+)"/i);
    const idMatch = html.match(/name="id"\s+value="([^"]+)"/i);
    const confirmMatch = html.match(/name="confirm"\s+value="([^"]+)"/i);
    const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/i);

    if (actionMatch && idMatch) {
      const nextUrl = new URL(actionMatch[1].replace(/&amp;/g, "&"));
      nextUrl.searchParams.set("id", idMatch[1]);
      nextUrl.searchParams.set("export", "download");
      if (confirmMatch) nextUrl.searchParams.set("confirm", confirmMatch[1]);
      if (uuidMatch) nextUrl.searchParams.set("uuid", uuidMatch[1]);
      return safeFetchFollowingRedirects(nextUrl.toString());
    }
    throw new Error(
      "Could not download from Google Drive. Ensure the file is shared as 'Anyone with the link' and has not hit quota limits."
    );
  }

  return response;
}

export async function downloadVideoToTempFile(
  rawUrl: string
): Promise<{ filePath: string; mimeType: string; sizeBytes: number }> {
  const normalizedUrl = normalizeVideoUrl(rawUrl);
  const response = await fetchWithDriveConfirm(normalizedUrl);

  if (!response.ok || !response.body) {
    throw new Error(`Could not fetch video link (HTTP ${response.status}).`);
  }

  const contentType = response.headers.get("content-type");
  if (contentType && contentType.includes("text/html")) {
    throw new Error(
      "The link returned a webpage instead of a video file. Provide a direct HTTPS video URL or a public Google Drive file link."
    );
  }

  const contentLength = Number(response.headers.get("content-length") || "0");
  if (contentLength > MAX_VIDEO_BYTES) {
    throw new Error("Linked recording exceeds the 500 MB limit.");
  }

  const mimeType = inferMimeType(contentType, normalizedUrl);
  const tempPath = path.join(
    os.tmpdir(),
    `classlens-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`
  );

  let downloadedBytes = 0;
  const reader = response.body.getReader();
  const nodeStream = new Readable({
    async read() {
      try {
        const { done, value } = await reader.read();
        if (done) {
          this.push(null);
          return;
        }
        downloadedBytes += value.byteLength;
        if (downloadedBytes > MAX_VIDEO_BYTES) {
          await reader.cancel();
          this.destroy(new Error("Linked recording exceeds the 500 MB limit."));
          return;
        }
        this.push(Buffer.from(value));
      } catch (err) {
        this.destroy(err instanceof Error ? err : new Error("Stream read failed."));
      }
    },
  });

  try {
    await pipeline(nodeStream, createWriteStream(tempPath));
  } catch (err) {
    await fs.unlink(tempPath).catch(() => {});
    throw err;
  }

  if (downloadedBytes === 0) {
    await fs.unlink(tempPath).catch(() => {});
    throw new Error("The linked recording was empty.");
  }

  return { filePath: tempPath, mimeType, sizeBytes: downloadedBytes };
}
