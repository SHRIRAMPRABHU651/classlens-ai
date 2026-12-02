import {
  parseTimestampToSeconds,
  type EvidenceItem,
  type ScoredDimension,
} from "./scoring.ts";

export interface ContradictionFlag {
  code: string;
  severity: "warning" | "disputed";
  message: string;
  requiresHumanReview: boolean;
}

export interface ChecklistEntry {
  key: string;
  label: string;
  status: "Observed" | "Partial" | "Missing" | "Not assessable";
  detail: string;
}

export function validateContradictions(params: {
  summary: string;
  dimensions: ScoredDimension[];
  evidence: EvidenceItem[];
  checklist: ChecklistEntry[];
  evidenceCoverage: "Full" | "Partial" | "Limited" | "Insufficient";
  durationSeconds?: number;
  intervalCoveragePercent?: number;
  outOfBoundsTimestamps?: string[];
  timeline?: Array<{ timestamp: string; event: string; observation: string }>;
}): ContradictionFlag[] {
  const flags: ContradictionFlag[] = [];
  const checkByKey = new Map(params.checklist.map((c) => [c.key, c]));
  const dimById = new Map(params.dimensions.map((d) => [d.id, d]));

  // 1. Face checklist Observed, but visual evidence says face not visible / screen share only
  const faceCheck = checkByKey.get("camera_face");
  const noFaceEvidence = params.evidence.some(
    (e) =>
      e.dimension === "visual_technical" &&
      e.sentiment === "negative" &&
      /(face.*not visible|no.*face|without.*face|camera.*off|screen.?share only)/i.test(
        e.observation
      )
  );
  if (faceCheck?.status === "Observed" && noFaceEvidence) {
    flags.push({
      code: "FACE_VISIBILITY_CONTRADICTION",
      severity: "disputed",
      message:
        "Checklist marks camera/face as Observed, but visual evidence reports missing face visibility or camera-off segments.",
      requiresHumanReview: true,
    });
  }

  // 2. Background checklist Observed, but evidence only describes platform UI or missing background
  const bgCheck = checkByKey.get("virtual_background");
  const noBgOrPlatformOnly = params.evidence.some(
    (e) =>
      e.dimension === "visual_technical" &&
      /(no.*virtual background|no 8x8 background|missing.*background|standard platform interface|platform ui only)/i.test(
        `${e.observation} ${e.impact}`
      )
  );
  if (bgCheck?.status === "Observed" && noBgOrPlatformOnly) {
    flags.push({
      code: "BACKGROUND_PLATFORM_CONFLATION",
      severity: "disputed",
      message:
        "Virtual background is marked Observed, but evidence indicates only a standard platform interface or missing virtual background.",
      requiresHumanReview: true,
    });
  }

  // 3. Rapport score high (>= 11/15), but evidence only mentions attendance or audio check
  const rapportDim = dimById.get("opening_rapport");
  const rapportEv = params.evidence.filter((e) => e.dimension === "opening_rapport");
  const onlyRoutineOpening =
    rapportEv.length > 0 &&
    rapportEv.every((e) => /(attendance|audio check|mic check|connection check)/i.test(e.observation)) &&
    !rapportEv.some((e) => /(rapport|self-intro|personal|friendly conversation)/i.test(e.observation));
  if (rapportDim?.assessable && (rapportDim.score || 0) >= 11 && onlyRoutineOpening) {
    flags.push({
      code: "RAPPORT_ATTENDANCE_CONFLATION",
      severity: "warning",
      message:
        "Opening/rapport scored highly, but supporting evidence only documents attendance or technical audio checks.",
      requiresHumanReview: true,
    });
  }

  // 4. Homework checklist Observed, but no actual assignment identified
  const hwCheck = checkByKey.get("homework_closure");
  const hwDim = dimById.get("homework_closure");
  const hwEv = params.evidence.filter((e) => e.dimension === "homework_closure");
  const hasExplicitHw =
    hwEv.some(
      (e) =>
        /(homework|hw|assignment|practice task)/i.test(e.observation) &&
        e.sentiment === "positive"
    ) || /(assigned|homework|hw|practice)/i.test(hwDim?.supportingEvidence || "");
  if (hwCheck?.status === "Observed" && !hasExplicitHw) {
    flags.push({
      code: "HOMEWORK_UNSUPPORTED",
      severity: "warning",
      message:
        "Homework & closure is marked Observed, but no explicit homework assignment was verified in evidence.",
      requiresHumanReview: true,
    });
  }

  // 5. Tournament/activity conflated with recap/homework
  const tournamentOnly =
    hwEv.length > 0 &&
    hwEv.every((e) => /(tournament|game|match)/i.test(e.observation)) &&
    !hwEv.some((e) => /(recap|summary|homework)/i.test(e.observation));
  if (hwCheck?.status === "Observed" && tournamentOnly) {
    flags.push({
      code: "TOURNAMENT_NOT_RECAP_OR_HW",
      severity: "warning",
      message:
        "Classroom game/tournament activity was recorded without verified lesson recap or homework.",
      requiresHumanReview: true,
    });
  }

  // 6. Early lesson activity falsely labeled as lesson closure
  if (params.durationSeconds && params.durationSeconds > 300) {
    const closureThresholdSec = params.durationSeconds * 0.7;
    const earlyClosureEvent = (params.timeline || []).find((t) => {
      const sec = parseTimestampToSeconds(t.timestamp);
      return (
        sec !== null &&
        sec < closureThresholdSec &&
        /(closing activity|lesson closure|ended the class|wrap.?up|final recap)/i.test(
          `${t.event} ${t.observation}`
        )
      );
    });
    if (earlyClosureEvent) {
      flags.push({
        code: "EARLY_ACTIVITY_CALLED_CLOSURE",
        severity: "disputed",
        message: `Event at ${earlyClosureEvent.timestamp} was labeled as lesson closure despite occurring before the final 30% of the recording.`,
        requiresHumanReview: true,
      });
    }
  }

  // 7. Evidence coverage Full while dimensions are unassessable or timeline intervals are incomplete
  const hasUnassessable = params.dimensions.some((d) => !d.assessable);
  if (
    params.evidenceCoverage === "Full" &&
    (hasUnassessable ||
      (params.intervalCoveragePercent !== undefined && params.intervalCoveragePercent < 85))
  ) {
    flags.push({
      code: "COVERAGE_MISMATCH",
      severity: "disputed",
      message:
        "Evidence coverage cannot be Full when dimensions are unassessable or full-session timeline coverage is below 85%.",
      requiresHumanReview: true,
    });
  }

  // 8. Out-of-bounds timestamps
  if (params.outOfBoundsTimestamps && params.outOfBoundsTimestamps.length > 0) {
    flags.push({
      code: "TIMELINE_OUT_OF_BOUNDS",
      severity: "disputed",
      message: `Rejected ${params.outOfBoundsTimestamps.length} invalid or out-of-bounds timestamp(s): ${params.outOfBoundsTimestamps.join(", ")}.`,
      requiresHumanReview: true,
    });
  }

  // 9. Summary states camera off while checklist claims Observed
  if (
    faceCheck?.status === "Observed" &&
    /(camera.*off|camera was disabled|face.*not visible)/i.test(params.summary)
  ) {
    flags.push({
      code: "SUMMARY_CHECKLIST_CAMERA_CONFLICT",
      severity: "disputed",
      message:
        "Executive summary notes camera-off or visibility issues while the checklist marks Camera & Face as Observed.",
      requiresHumanReview: true,
    });
  }

  return flags;
}
