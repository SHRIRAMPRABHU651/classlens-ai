export interface AppConfig {
  enableExternalAiProcessing: boolean;
  geminiApiKey: string;
  geminiModels: readonly string[];
  videoBaselineIntervalSeconds: number;
  cameraAuditIntervalSeconds: number;
  videoChunkDurationSeconds: number;
  videoChunkOverlapSeconds: number;
  maxVideoSizeMb: number;
  maxWorkerConcurrency: number;
  minEvidenceCoverage: number;
  retentionTtlHours: number;
  jobLeaseSeconds: number;
  workerAuthToken: string;
  mediaSigningSecret: string;
  databaseUrl: string;
  workerPublicUrl: string;
  appAccessCode: string;
  appOrigins: readonly string[];
  ffmpegThreads: number;
}

function parsePositiveInt(name: string, raw: string | undefined, fallback: number, min = 1): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < min) {
    throw new Error(`Invalid environment variable ${name}="${raw}". Expected integer >= ${min}.`);
  }
  return num;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const lower = raw.trim().toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "false" || lower === "0" || lower === "no") return false;
  throw new Error(`Invalid boolean environment value "${raw}". Expected "true" or "false".`);
}

let cachedConfig: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;

  const enableExternalAi =
    process.env.ENABLE_EXTERNAL_AI_PROCESSING !== undefined
      ? parseBoolean(process.env.ENABLE_EXTERNAL_AI_PROCESSING, false)
      : process.env.ALLOW_EXTERNAL_VIDEO_PROCESSING !== undefined
        ? parseBoolean(process.env.ALLOW_EXTERNAL_VIDEO_PROCESSING, false)
        : false;

  const primaryModel = (process.env.GEMINI_MODEL_PRIMARY || "gemini-3.1-flash-lite").trim();
  const fallbackModels = (
    process.env.GEMINI_MODEL_FALLBACKS || "gemini-2.5-flash-lite,gemini-2.5-flash"
  )
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);

  cachedConfig = {
    enableExternalAiProcessing: enableExternalAi,
    geminiApiKey: process.env.GEMINI_API_KEY || "",
    geminiModels: Array.from(new Set([primaryModel, ...fallbackModels])),
    videoBaselineIntervalSeconds: parsePositiveInt(
      "VIDEO_BASELINE_INTERVAL_SECONDS",
      process.env.VIDEO_BASELINE_INTERVAL_SECONDS,
      10
    ),
    cameraAuditIntervalSeconds: parsePositiveInt(
      "CAMERA_AUDIT_INTERVAL_SECONDS",
      process.env.CAMERA_AUDIT_INTERVAL_SECONDS,
      2
    ),
    videoChunkDurationSeconds: parsePositiveInt(
      "VIDEO_CHUNK_DURATION_SECONDS",
      process.env.VIDEO_CHUNK_DURATION_SECONDS,
      600,
      30
    ),
    videoChunkOverlapSeconds: parsePositiveInt(
      "VIDEO_CHUNK_OVERLAP_SECONDS",
      process.env.VIDEO_CHUNK_OVERLAP_SECONDS,
      5,
      0
    ),
    maxVideoSizeMb: parsePositiveInt("MAX_VIDEO_SIZE_MB", process.env.MAX_VIDEO_SIZE_MB, 500),
    maxWorkerConcurrency: parsePositiveInt(
      "MAX_WORKER_CONCURRENCY",
      process.env.MAX_WORKER_CONCURRENCY,
      2
    ),
    minEvidenceCoverage: parsePositiveInt(
      "MIN_EVIDENCE_COVERAGE",
      process.env.MIN_EVIDENCE_COVERAGE,
      50
    ),
    retentionTtlHours: parsePositiveInt(
      "RETENTION_TTL_HOURS",
      process.env.RETENTION_TTL_HOURS,
      24
    ),
    jobLeaseSeconds: parsePositiveInt("JOB_LEASE_SECONDS", process.env.JOB_LEASE_SECONDS, 300),
    workerAuthToken: process.env.WORKER_AUTH_TOKEN || "",
    mediaSigningSecret:
      process.env.MEDIA_SIGNING_SECRET ||
      process.env.GEMINI_API_KEY ||
      "classlens-dev-ephemeral-signing-key",
    databaseUrl: process.env.DATABASE_URL || "",
    workerPublicUrl: (process.env.WORKER_PUBLIC_URL || "").trim().replace(/\/+$/, ""),
    appAccessCode: (process.env.APP_ACCESS_CODE || "").trim(),
    appOrigins: (process.env.APP_ORIGIN || "")
      .split(",")
      .map((o) => o.trim().replace(/\/+$/, ""))
      .filter(Boolean),
    ffmpegThreads: parsePositiveInt("FFMPEG_THREADS", process.env.FFMPEG_THREADS, 0, 0),
  };

  return cachedConfig;
}

export function resetConfigCacheForTest() {
  cachedConfig = null;
}
