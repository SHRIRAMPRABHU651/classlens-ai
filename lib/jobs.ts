import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getConfig } from "./config.ts";
import { getPgPool } from "./db.ts";
import type { AssessmentReport } from "./assessment.ts";

export type JobStatus =
  | "CREATED"
  | "UPLOADING"
  | "UPLOADED"
  | "QUEUED"
  | "PREPROCESSING"
  | "VISUAL_ANALYSIS"
  | "AUDIO_ANALYSIS"
  | "MULTIMODAL_EVALUATION"
  | "EVIDENCE_VALIDATION"
  | "SCORING"
  | "REPORT_GENERATION"
  | "COMPLETED"
  | "FAILED"
  | "CANCELLED";

export interface EvidenceAssetRecord {
  assetId: string;
  kind: "frame" | "contact_sheet" | "audio_clip";
  storageKey: string;
  mimeType: string;
  timestampMs: number;
  endTimestampMs?: number;
  timestampFormatted: string;
  width?: number;
  height?: number;
  sha256: string;
  dimension?: string;
  observation?: string;
  transcriptExcerpt?: string;
}

export interface MediaMetadataRecord {
  durationSeconds: number;
  durationFormatted: string;
  videoCodec: string | null;
  audioCodec: string | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasVideo: boolean;
  hasAudio: boolean;
  startTimeOffsetSeconds: number;
  baselineFrameCount: number;
  denseAuditFrameCount: number;
  contactSheetCount: number;
}

export interface AssessmentJob {
  id: string;
  idempotencyKey: string;
  status: JobStatus;
  stageMessage: string;
  inputMode: "upload" | "link";
  sourceUrl?: string;
  storageKey?: string;
  originalFilename?: string;
  mimeType?: string;
  sizeBytes?: number;
  transcriptText?: string;
  mediaMetadata?: MediaMetadataRecord;
  evidenceAssets: EvidenceAssetRecord[];
  report?: AssessmentReport;
  error?: string;
  workerId?: string;
  leaseExpiresAt?: string;
  heartbeatAt?: string;
  attempts: number;
  maxAttempts: number;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

const LOCAL_JOBS_FILE = path.join(process.cwd(), ".data", "jobs.json");
async function readLocalJobs(): Promise<Record<string, AssessmentJob>> {
  try {
    const raw = await fs.readFile(LOCAL_JOBS_FILE, "utf8");
    return JSON.parse(raw) as Record<string, AssessmentJob>;
  } catch {
    return {};
  }
}

async function writeLocalJobs(jobs: Record<string, AssessmentJob>): Promise<void> {
  await fs.mkdir(path.dirname(LOCAL_JOBS_FILE), { recursive: true });
  const tmp = `${LOCAL_JOBS_FILE}.${process.pid}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(jobs, null, 2), "utf8");
  await fs.rename(tmp, LOCAL_JOBS_FILE);
}

export async function createAssessmentJob(params: {
  idempotencyKey?: string;
  inputMode: "upload" | "link";
  sourceUrl?: string;
  storageKey?: string;
  originalFilename?: string;
  mimeType?: string;
  sizeBytes?: number;
  transcriptText?: string;
  initialStatus?: JobStatus;
}): Promise<AssessmentJob> {
  const idempotencyKey = params.idempotencyKey || crypto.randomUUID();
  const existing = await findJobByIdempotencyKey(idempotencyKey);
  if (existing) return existing;

  const now = new Date();
  const ttlHours = getConfig().retentionTtlHours;
  const job: AssessmentJob = {
    id: `job_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    idempotencyKey,
    status: params.initialStatus || "CREATED",
    stageMessage: "Assessment job created",
    inputMode: params.inputMode,
    sourceUrl: params.sourceUrl,
    storageKey: params.storageKey,
    originalFilename: params.originalFilename,
    mimeType: params.mimeType,
    sizeBytes: params.sizeBytes,
    transcriptText: params.transcriptText,
    evidenceAssets: [],
    attempts: 0,
    maxAttempts: 3,
    expiresAt: new Date(now.getTime() + ttlHours * 3600 * 1000).toISOString(),
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };

  const pool = await getPgPool();
  if (pool) {
    await pool.query(
      `INSERT INTO assessment_jobs (id, idempotency_key, status, payload) VALUES ($1, $2, $3, $4)`,
      [job.id, job.idempotencyKey, job.status, JSON.stringify(job)]
    );
    return job;
  }

  const jobs = await readLocalJobs();
  jobs[job.id] = job;
  await writeLocalJobs(jobs);
  return job;
}

export async function findJobByIdempotencyKey(key: string): Promise<AssessmentJob | null> {
  const pool = await getPgPool();
  if (pool) {
    const res = await pool.query(`SELECT payload FROM assessment_jobs WHERE idempotency_key = $1`, [
      key,
    ]);
    return res.rows[0]?.payload || null;
  }
  const jobs = await readLocalJobs();
  return Object.values(jobs).find((j) => j.idempotencyKey === key) || null;
}

export async function getAssessmentJob(id: string): Promise<AssessmentJob | null> {
  const pool = await getPgPool();
  if (pool) {
    const res = await pool.query(`SELECT payload FROM assessment_jobs WHERE id = $1`, [id]);
    return res.rows[0]?.payload || null;
  }
  const jobs = await readLocalJobs();
  return jobs[id] || null;
}

export async function updateAssessmentJob(
  id: string,
  patch: Partial<AssessmentJob>
): Promise<AssessmentJob | null> {
  const existing = await getAssessmentJob(id);
  if (!existing) return null;
  const updated: AssessmentJob = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString(),
  };

  const pool = await getPgPool();
  if (pool) {
    await pool.query(
      `UPDATE assessment_jobs SET status = $2, payload = $3, worker_id = $4, lease_expires_at = $5, updated_at = NOW() WHERE id = $1`,
      [
        id,
        updated.status,
        JSON.stringify(updated),
        updated.workerId || null,
        updated.leaseExpiresAt || null,
      ]
    );
    return updated;
  }

  const jobs = await readLocalJobs();
  jobs[id] = updated;
  await writeLocalJobs(jobs);
  return updated;
}

export async function claimNextQueuedJob(workerId: string): Promise<AssessmentJob | null> {
  const leaseSeconds = getConfig().jobLeaseSeconds;
  const leaseUntil = new Date(Date.now() + leaseSeconds * 1000).toISOString();

  const pool = await getPgPool();
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const res = await client.query(
        `
        SELECT id, payload FROM assessment_jobs
        WHERE (status = 'QUEUED' OR (status NOT IN ('CREATED','UPLOADING','COMPLETED','FAILED','CANCELLED') AND lease_expires_at < NOW()))
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
        `
      );
      if (!res.rows[0]) {
        await client.query("COMMIT");
        return null;
      }
      const job = res.rows[0].payload as AssessmentJob;
      if (job.attempts >= job.maxAttempts) {
        job.status = "FAILED";
        job.error = "Exceeded maximum retry attempts after worker interruption.";
        await client.query(
          `UPDATE assessment_jobs SET status = 'FAILED', payload = $2, updated_at = NOW() WHERE id = $1`,
          [job.id, JSON.stringify(job)]
        );
        await client.query("COMMIT");
        return null;
      }
      job.status = "PREPROCESSING";
      job.stageMessage = "Worker claimed job; starting media inspection";
      job.workerId = workerId;
      job.leaseExpiresAt = leaseUntil;
      job.heartbeatAt = new Date().toISOString();
      job.attempts += 1;
      job.updatedAt = new Date().toISOString();
      await client.query(
        `UPDATE assessment_jobs SET status = $2, payload = $3, worker_id = $4, lease_expires_at = $5, updated_at = NOW() WHERE id = $1`,
        [job.id, job.status, JSON.stringify(job), workerId, leaseUntil]
      );
      await client.query("COMMIT");
      return job;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  const jobs = await readLocalJobs();
  const now = Date.now();
  const candidate = Object.values(jobs)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .find(
      (j) =>
        j.status === "QUEUED" ||
        (!["CREATED", "UPLOADING", "COMPLETED", "FAILED", "CANCELLED"].includes(j.status) &&
          j.leaseExpiresAt &&
          Date.parse(j.leaseExpiresAt) < now)
    );

  if (!candidate) return null;
  if (candidate.attempts >= candidate.maxAttempts) {
    candidate.status = "FAILED";
    candidate.error = "Exceeded maximum retry attempts after worker interruption.";
    await writeLocalJobs(jobs);
    return null;
  }

  candidate.status = "PREPROCESSING";
  candidate.stageMessage = "Worker claimed job; starting media inspection";
  candidate.workerId = workerId;
  candidate.leaseExpiresAt = leaseUntil;
  candidate.heartbeatAt = new Date().toISOString();
  candidate.attempts += 1;
  candidate.updatedAt = new Date().toISOString();
  jobs[candidate.id] = candidate;
  await writeLocalJobs(jobs);
  return candidate;
}

export async function deleteAssessmentJob(id: string): Promise<boolean> {
  const pool = await getPgPool();
  if (pool) {
    const res = await pool.query(`DELETE FROM assessment_jobs WHERE id = $1`, [id]);
    return (res.rowCount || 0) > 0;
  }
  const jobs = await readLocalJobs();
  if (!jobs[id]) return false;
  delete jobs[id];
  await writeLocalJobs(jobs);
  return true;
}

/**
 * Extends the lease of a job this worker is still processing, so a long FFmpeg or
 * Gemini stage is not mistaken for a dead worker. Never revives a finished job.
 */
export async function renewJobLease(id: string, workerId: string): Promise<void> {
  const now = new Date();
  const leaseUntil = new Date(now.getTime() + getConfig().jobLeaseSeconds * 1000).toISOString();
  const pool = await getPgPool();
  if (pool) {
    await pool.query(
      `UPDATE assessment_jobs
         SET lease_expires_at = $3::timestamptz,
             payload = payload || jsonb_build_object('leaseExpiresAt', $3::text, 'heartbeatAt', $4::text),
             updated_at = NOW()
       WHERE id = $1 AND worker_id = $2 AND status NOT IN ('COMPLETED','FAILED','CANCELLED')`,
      [id, workerId, leaseUntil, now.toISOString()]
    );
    return;
  }
  const job = await getAssessmentJob(id);
  if (!job || job.workerId !== workerId || ["COMPLETED", "FAILED", "CANCELLED"].includes(job.status)) return;
  await updateAssessmentJob(id, { leaseExpiresAt: leaseUntil, heartbeatAt: now.toISOString() });
}
