export type DimensionId =
  | "opening_rapport"
  | "facilitation_individual"
  | "teaching_clarity"
  | "engagement_communication"
  | "visual_technical"
  | "homework_closure";

export interface RubricDimensionConfig {
  id: DimensionId;
  name: string;
  weight: number;
}

export const RUBRIC_DIMENSIONS: readonly RubricDimensionConfig[] = [
  { id: "opening_rapport", name: "Opening, rapport and new joiners", weight: 15 },
  { id: "facilitation_individual", name: "Facilitation and individual consideration", weight: 25 },
  { id: "teaching_clarity", name: "Teaching clarity and instructional structure", weight: 20 },
  { id: "engagement_communication", name: "Engagement, energy and communication", weight: 15 },
  { id: "visual_technical", name: "Visual, camera and technical presence", weight: 10 },
  { id: "homework_closure", name: "Homework and lesson closure", weight: 15 },
] as const;

export const CLASSIFICATION_THRESHOLDS = {
  Excellent: 80,
  Good: 60,
  Average: 40,
  Poor: 0,
} as const;

export type QualityLabel = "Poor" | "Average" | "Good" | "Excellent";
export type ConfidenceLevel = "Low" | "Medium" | "High";
export type EvidenceSource = "video" | "audio" | "transcript" | "multiple";
export type EvidenceSentiment = "positive" | "negative" | "mixed" | "insufficient";

export interface EvidenceItem {
  id: string;
  dimension: DimensionId;
  timestamp: string;
  observation: string;
  source: EvidenceSource;
  impact: string;
  sentiment: EvidenceSentiment;
  confidence: "low" | "medium" | "high";
}

export interface RawDimensionInput {
  id: DimensionId;
  assessable: boolean;
  score: number | null;
  explanation: string;
  supportingEvidence: string;
  recommendation: string;
  confidence: ConfidenceLevel;
}

export interface ScoredDimension extends RawDimensionInput {
  name: string;
  weight: number;
  performanceLevel: "Strong" | "Adequate" | "Needs Attention" | "Not Assessable";
}

export interface ComputedScoreSummary {
  overallScore: number;
  overallLabel: QualityLabel;
  confidence: ConfidenceLevel;
  evidenceCoverage: "Full" | "Partial" | "Limited" | "Insufficient";
  evidenceCoveragePercent: number;
  isProvisional: boolean;
  unassessableDimensions: string[];
  dimensions: ScoredDimension[];
}

export function labelFromScore(
  score: number,
  thresholds = CLASSIFICATION_THRESHOLDS
): QualityLabel {
  if (score >= thresholds.Excellent) return "Excellent";
  if (score >= thresholds.Good) return "Good";
  if (score >= thresholds.Average) return "Average";
  return "Poor";
}

export function isValidTimestamp(ts: string): boolean {
  const cleaned = ts.trim();
  if (!cleaned) return false;
  return /^(around\s+)?(\d{1,2}:)?\d{1,2}:\d{2}(\s*[-–]\s*(\d{1,2}:)?\d{1,2}:\d{2})?$/i.test(
    cleaned
  );
}

export function deduplicateEvidence(items: EvidenceItem[]): EvidenceItem[] {
  const seen = new Set<string>();
  const result: EvidenceItem[] = [];

  for (const item of items) {
    const normObs = item.observation
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const key = `${item.dimension}::${normObs}`;
    if (!normObs || seen.has(key)) continue;
    seen.add(key);

    result.push({
      ...item,
      timestamp: isValidTimestamp(item.timestamp) ? item.timestamp.trim() : "Not timestamped",
    });
  }
  return result;
}

function performanceLevelFor(
  score: number | null,
  weight: number,
  assessable: boolean
): ScoredDimension["performanceLevel"] {
  if (!assessable || score === null) return "Not Assessable";
  const ratio = weight > 0 ? score / weight : 0;
  if (ratio >= 0.75) return "Strong";
  if (ratio >= 0.5) return "Adequate";
  return "Needs Attention";
}

export function computeAssessmentResult(
  rawDimensions: RawDimensionInput[],
  evidence: EvidenceItem[],
  modelConfidence: ConfidenceLevel,
  rubric: readonly RubricDimensionConfig[] = RUBRIC_DIMENSIONS,
  minEvidenceCoveragePercent = 50
): ComputedScoreSummary {
  const byId = new Map(rawDimensions.map((d) => [d.id, d]));

  let assessableEarned = 0;
  let assessableMax = 0;
  const unassessableDimensions: string[] = [];

  const dimensions: ScoredDimension[] = rubric.map((cfg) => {
    const raw = byId.get(cfg.id);
    if (!raw || !raw.assessable || raw.score === null) {
      unassessableDimensions.push(cfg.name);
      return {
        id: cfg.id,
        name: cfg.name,
        weight: cfg.weight,
        assessable: false,
        score: null,
        performanceLevel: "Not Assessable",
        explanation:
          raw?.explanation ||
          "Insufficient observable audio, visual, or transcript evidence to assess this dimension.",
        supportingEvidence: raw?.supportingEvidence || "Not observed in the supplied recording.",
        recommendation:
          raw?.recommendation || "Ensure full session recording is available for complete review.",
        confidence: "Low",
      };
    }

    const clamped = Math.max(0, Math.min(cfg.weight, Math.round(raw.score)));
    assessableEarned += clamped;
    assessableMax += cfg.weight;

    return {
      id: cfg.id,
      name: cfg.name,
      weight: cfg.weight,
      assessable: true,
      score: clamped,
      performanceLevel: performanceLevelFor(clamped, cfg.weight, true),
      explanation: raw.explanation,
      supportingEvidence: raw.supportingEvidence,
      recommendation: raw.recommendation,
      confidence: raw.confidence,
    };
  });

  const overallScore =
    assessableMax > 0 ? Math.round((assessableEarned / assessableMax) * 100) : 0;
  const overallLabel = labelFromScore(overallScore);

  const totalWeight = rubric.reduce((sum, d) => sum + d.weight, 0);
  const evidenceCoveragePercent =
    totalWeight > 0 ? Math.round((assessableMax / totalWeight) * 100) : 0;
  const isProvisional = evidenceCoveragePercent < minEvidenceCoveragePercent;

  const assessableCount = rubric.length - unassessableDimensions.length;
  const evidenceCoverage: ComputedScoreSummary["evidenceCoverage"] =
    assessableCount === rubric.length
      ? "Full"
      : assessableCount >= 4
        ? "Partial"
        : assessableCount >= 1
          ? "Limited"
          : "Insufficient";

  const lowEvidenceCount = evidence.filter((e) => e.confidence === "low").length;
  let confidence: ConfidenceLevel = modelConfidence;
  if (evidenceCoverage === "Insufficient" || evidenceCoverage === "Limited" || isProvisional) {
    confidence = "Low";
  } else if (
    (evidenceCoverage === "Partial" ||
      (evidence.length > 0 && lowEvidenceCount > evidence.length / 2)) &&
    confidence === "High"
  ) {
    confidence = "Medium";
  }

  return {
    overallScore,
    overallLabel,
    confidence,
    evidenceCoverage,
    evidenceCoveragePercent,
    isProvisional,
    unassessableDimensions,
    dimensions,
  };
}

export interface CoverageInterval {
  label: string;
  startSec: number;
  endSec: number;
  frameCount: number;
  status: "Covered" | "Partial" | "Missing";
}

export function parseTimestampToSeconds(ts: string): number | null {
  const match = ts.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  if (match[3] !== undefined) {
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

export function validateAndSortTimeline<T extends { timestamp: string }>(
  items: T[],
  durationSeconds?: number
): { sorted: T[]; outOfBoundsTimestamps: string[] } {
  const outOfBoundsTimestamps: string[] = [];
  const valid: Array<{ item: T; sec: number }> = [];

  for (const item of items) {
    const sec = parseTimestampToSeconds(item.timestamp);
    if (sec === null) {
      outOfBoundsTimestamps.push(item.timestamp);
      continue;
    }
    if (durationSeconds && durationSeconds > 0 && sec > durationSeconds + 5) {
      outOfBoundsTimestamps.push(item.timestamp);
      continue;
    }
    valid.push({ item, sec });
  }

  valid.sort((a, b) => a.sec - b.sec);
  return {
    sorted: valid.map((v) => v.item),
    outOfBoundsTimestamps,
  };
}

export function computeIntervalCoverage(
  durationSeconds: number,
  frameTimestampsSec: number[],
  bucketSeconds = 600
): { intervals: CoverageInterval[]; coveragePercent: number } {
  if (durationSeconds <= 0) {
    return { intervals: [], coveragePercent: 0 };
  }

  const intervals: CoverageInterval[] = [];
  let coveredBuckets = 0;

  for (let start = 0; start < durationSeconds; start += bucketSeconds) {
    const end = Math.min(durationSeconds, start + bucketSeconds);
    const count = frameTimestampsSec.filter((t) => t >= start && t < end).length;
    const expectedMin = Math.max(1, Math.floor((end - start) / 30));
    const status: CoverageInterval["status"] =
      count >= expectedMin ? "Covered" : count > 0 ? "Partial" : "Missing";
    if (status === "Covered") coveredBuckets += 1;
    else if (status === "Partial") coveredBuckets += 0.5;

    const fmt = (s: number) => {
      const m = Math.floor(s / 60);
      const r = Math.floor(s % 60);
      return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
    };

    intervals.push({
      label: `${fmt(start)}–${fmt(end)}`,
      startSec: start,
      endSec: end,
      frameCount: count,
      status,
    });
  }

  const coveragePercent =
    intervals.length > 0 ? Math.round((coveredBuckets / intervals.length) * 100) : 0;
  return { intervals, coveragePercent };
}
