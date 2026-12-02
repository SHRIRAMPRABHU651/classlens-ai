import { FileState, GoogleGenAI } from "@google/genai";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  buildAssessmentPrompt,
  buildFinalReport,
  downloadVideoToTempFile,
  geminiResponseSchema,
  modelOutputSchema,
} from "../lib/assessment.ts";
import { getConfig } from "../lib/config.ts";
import {
  claimNextQueuedJob,
  getAssessmentJob,
  updateAssessmentJob,
  type AssessmentJob,
  type EvidenceAssetRecord,
} from "../lib/jobs.ts";
import { getLocalOrTempAssetPath, putPrivateAsset } from "../lib/storage.ts";
import {
  extractAudioClip,
  extractFramesAtInterval,
  extractMonoAudio,
  extractSingleFrameAt,
  formatMsToHms,
  generateContactSheets,
  planVideoChunks,
  probeMedia,
} from "./media.ts";

const WORKER_ID = `worker-${crypto.randomUUID().slice(0, 8)}`;
let shuttingDown = false;
let activeJobs = 0;

function parseTimestampSec(ts: string): number | null {
  const m = ts.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  if (m[3] !== undefined) {
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  return Number(m[1]) * 60 + Number(m[2]);
}

async function isCancelled(jobId: string): Promise<boolean> {
  const job = await getAssessmentJob(jobId);
  return !job || job.status === "CANCELLED";
}

export async function processJob(job: AssessmentJob): Promise<void> {
  const cfg = getConfig();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), `classlens-worker-${job.id}-`));
  let sourcePath = "";
  const remoteGeminiNames: string[] = [];

  try {
    if (!cfg.enableExternalAiProcessing) {
      throw new Error(
        "External AI processing is disabled (ENABLE_EXTERNAL_AI_PROCESSING=false). Obtain organiser approval before enabling."
      );
    }
    if (!cfg.geminiApiKey) {
      throw new Error("GEMINI_API_KEY is not configured on the worker.");
    }

    // 1. Acquire source media
    if (job.storageKey) {
      sourcePath = await getLocalOrTempAssetPath(job.storageKey, workDir);
    } else if (job.sourceUrl) {
      const downloaded = await downloadVideoToTempFile(job.sourceUrl);
      sourcePath = downloaded.filePath;
    } else {
      throw new Error("Job has neither a storageKey nor a sourceUrl.");
    }

    if (await isCancelled(job.id)) return;

    // 2. FFprobe inspection
    await updateAssessmentJob(job.id, {
      status: "PREPROCESSING",
      stageMessage: "Inspecting media streams with FFprobe",
      heartbeatAt: new Date().toISOString(),
    });
    const meta = await probeMedia(sourcePath);
    const evidenceAssets: EvidenceAssetRecord[] = [];
    let baselineTimestampsSec: number[] = [];
    const anchorFrameParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];

    // 3. Visual sampling (Level 1 + Level 2 + Contact Sheets across FULL session)
    if (meta.hasVideo) {
      await updateAssessmentJob(job.id, {
        status: "VISUAL_ANALYSIS",
        stageMessage: "Extracting full-session timestamped frames and contact sheets",
        heartbeatAt: new Date().toISOString(),
      });

      const baselineFrames = await extractFramesAtInterval(
        sourcePath,
        path.join(workDir, "baseline"),
        "base",
        cfg.videoBaselineIntervalSeconds,
        640,
        meta.startTimeOffsetSeconds
      );
      meta.baselineFrameCount = baselineFrames.length;
      baselineTimestampsSec = baselineFrames.map((f) => f.timestampMs / 1000);

      const auditFrames = await extractFramesAtInterval(
        sourcePath,
        path.join(workDir, "audit"),
        "audit",
        cfg.cameraAuditIntervalSeconds,
        320,
        meta.startTimeOffsetSeconds
      );
      meta.denseAuditFrameCount = auditFrames.length;

      const sheets = await generateContactSheets(
        sourcePath,
        path.join(workDir, "sheets"),
        cfg.videoBaselineIntervalSeconds
      );
      meta.contactSheetCount = sheets.length;

      const sheetSpanMs = cfg.videoBaselineIntervalSeconds * 12 * 1000;
      for (let i = 0; i < sheets.length; i++) {
        const buf = await fs.readFile(sheets[i]);
        const key = `jobs/${job.id}/evidence/sheet_${i + 1}.jpg`;
        const stored = await putPrivateAsset(key, buf, "image/jpeg");
        const startMs = Math.round(meta.startTimeOffsetSeconds * 1000) + i * sheetSpanMs;
        evidenceAssets.push({
          assetId: `sheet_${i + 1}`,
          kind: "contact_sheet",
          storageKey: stored.storageKey,
          mimeType: "image/jpeg",
          timestampMs: startMs,
          endTimestampMs: Math.min(Math.round(meta.durationSeconds * 1000), startMs + sheetSpanMs),
          timestampFormatted: formatMsToHms(startMs),
          sha256: stored.sha256,
        });
      }

      // Extract targeted high-res verification frames (opening, mid, and final 5 minutes)
      const anchorSeconds = Array.from(
        new Set([
          Math.min(15, Math.max(0, Math.floor(meta.durationSeconds * 0.05))),
          Math.floor(meta.durationSeconds * 0.5),
          Math.max(0, Math.floor(meta.durationSeconds - 180)),
          Math.max(0, Math.floor(meta.durationSeconds - 30)),
        ])
      ).filter((s) => s >= 0 && s <= meta.durationSeconds);

      for (let idx = 0; idx < anchorSeconds.length; idx++) {
        const sec = anchorSeconds[idx];
        const out = path.join(workDir, `anchor_${idx}.jpg`);
        const extracted = await extractSingleFrameAt(sourcePath, out, sec);
        const buf = await fs.readFile(extracted.filePath);
        anchorFrameParts.push({
          inlineData: { mimeType: "image/jpeg", data: buf.toString("base64") },
        });
      }
    }

    if (await isCancelled(job.id)) return;

    // 4. Audio extraction
    let audioPath = "";
    if (meta.hasAudio) {
      await updateAssessmentJob(job.id, {
        status: "AUDIO_ANALYSIS",
        stageMessage: "Extracting mono audio track for speech and pacing analysis",
        heartbeatAt: new Date().toISOString(),
      });
      audioPath = await extractMonoAudio(sourcePath, path.join(workDir, "audio.mp3"));
    }

    if (await isCancelled(job.id)) return;

    // 5. Multimodal Gemini evaluation
    await updateAssessmentJob(job.id, {
      status: "MULTIMODAL_EVALUATION",
      stageMessage: "Running multimodal Gemini evaluation",
      mediaMetadata: meta,
      heartbeatAt: new Date().toISOString(),
    });

    const chunks = planVideoChunks(
      meta.durationSeconds,
      cfg.videoChunkDurationSeconds,
      cfg.videoChunkOverlapSeconds
    );

    const ai = new GoogleGenAI({ apiKey: cfg.geminiApiKey });
    const uploaded = await ai.files.upload({
      file: sourcePath,
      config: { mimeType: job.mimeType || "video/mp4", displayName: `job-${job.id}` },
    });
    if (uploaded.name) remoteGeminiNames.push(uploaded.name);

    let remote = uploaded;
    for (let tries = 0; remote.state === FileState.PROCESSING && tries < 90; tries++) {
      await new Promise((r) => setTimeout(r, 2000));
      remote = await ai.files.get({ name: uploaded.name! });
    }
    if (remote.state !== FileState.ACTIVE || !remote.uri) {
      throw new Error("Gemini could not process the uploaded media file.");
    }

    const prompt = `${buildAssessmentPrompt(job.transcriptText)}

MEDIA METADATA (FROM FFPROBE):
- Actual duration: ${meta.durationFormatted} (${Math.round(meta.durationSeconds)}s)
- Video stream: ${meta.hasVideo ? `${meta.videoCodec} ${meta.width}x${meta.height} @ ${meta.fps ?? "?"}fps` : "None"}
- Audio stream: ${meta.hasAudio ? meta.audioCodec : "None"}
- Baseline frames sampled every ${cfg.videoBaselineIntervalSeconds}s: ${meta.baselineFrameCount}
- Dense camera audit frames every ${cfg.cameraAuditIntervalSeconds}s: ${meta.denseAuditFrameCount}
- Planned timeline segments: ${chunks.length}`;

    let response;
    let usedModel = cfg.geminiModels[0];
    let lastErr: unknown;

    for (const model of cfg.geminiModels) {
      try {
        usedModel = model;
        response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                { fileData: { fileUri: remote.uri, mimeType: remote.mimeType || "video/mp4" } },
                ...anchorFrameParts,
                { text: prompt },
              ],
            },
          ],
          config: {
            responseMimeType: "application/json",
            responseSchema: geminiResponseSchema,
            temperature: 0.2,
          },
        });
        break;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes("503") && !msg.includes("429") && !msg.includes("UNAVAILABLE")) {
          throw err;
        }
      }
    }

    if (!response) {
      throw lastErr instanceof Error ? lastErr : new Error("All configured Gemini models failed.");
    }

    // 6. Evidence extraction & validation
    await updateAssessmentJob(job.id, {
      status: "EVIDENCE_VALIDATION",
      stageMessage: "Validating observations and extracting timestamped frame/audio clips",
      heartbeatAt: new Date().toISOString(),
    });

    const parsed = modelOutputSchema.safeParse(JSON.parse(response.text || "{}"));
    if (!parsed.success) {
      throw new Error("Model output failed strict schema validation.");
    }

    // Extract real frame & audio evidence clips for up to 4 timestamped evidence items
    const timestampedItems = parsed.data.evidence
      .map((ev) => ({ ev, sec: parseTimestampSec(ev.timestamp) }))
      .filter((x): x is { ev: (typeof parsed.data.evidence)[number]; sec: number } => x.sec !== null)
      .slice(0, 4);

    for (let i = 0; i < timestampedItems.length; i++) {
      const { ev, sec } = timestampedItems[i];
      if (meta.hasVideo) {
        const frameOut = path.join(workDir, `ev_frame_${i + 1}.jpg`);
        const frame = await extractSingleFrameAt(sourcePath, frameOut, sec);
        const buf = await fs.readFile(frame.filePath);
        const stored = await putPrivateAsset(
          `jobs/${job.id}/evidence/frame_${i + 1}.jpg`,
          buf,
          "image/jpeg"
        );
        evidenceAssets.push({
          assetId: `frame_${i + 1}`,
          kind: "frame",
          storageKey: stored.storageKey,
          mimeType: "image/jpeg",
          timestampMs: sec * 1000,
          timestampFormatted: formatMsToHms(sec * 1000),
          sha256: stored.sha256,
          dimension: ev.dimension,
          observation: ev.observation,
        });
      }

      if (audioPath) {
        const clipOut = path.join(workDir, `ev_clip_${i + 1}.mp3`);
        const clipStart = Math.max(0, sec - 5);
        const clip = await extractAudioClip(audioPath, clipOut, clipStart, 15);
        const buf = await fs.readFile(clip.filePath);
        const stored = await putPrivateAsset(
          `jobs/${job.id}/evidence/clip_${i + 1}.mp3`,
          buf,
          "audio/mpeg"
        );
        evidenceAssets.push({
          assetId: `clip_${i + 1}`,
          kind: "audio_clip",
          storageKey: stored.storageKey,
          mimeType: "audio/mpeg",
          timestampMs: clipStart * 1000,
          endTimestampMs: (clipStart + 15) * 1000,
          timestampFormatted: formatMsToHms(clipStart * 1000),
          sha256: stored.sha256,
          dimension: ev.dimension,
          observation: ev.observation,
        });
      }
    }

    // 7. Deterministic scoring & contradiction validation
    await updateAssessmentJob(job.id, {
      status: "SCORING",
      stageMessage: "Calculating deterministic scores and checking contradictions",
      heartbeatAt: new Date().toISOString(),
    });

    const report = buildFinalReport(
      { ...parsed.data, recordingDuration: meta.durationFormatted },
      Boolean(job.transcriptText && job.transcriptText.trim().length > 0),
      usedModel,
      {
        durationSeconds: meta.durationSeconds,
        frameTimestampsSec: baselineTimestampsSec,
      }
    );

    await updateAssessmentJob(job.id, {
      status: "COMPLETED",
      stageMessage: "Assessment completed",
      mediaMetadata: meta,
      evidenceAssets,
      report,
      leaseExpiresAt: undefined,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Worker processing failed.";
    await updateAssessmentJob(job.id, {
      status: "FAILED",
      stageMessage: "Assessment failed",
      error: message,
      leaseExpiresAt: undefined,
    });
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    if (job.sourceUrl && sourcePath) {
      await fs.unlink(sourcePath).catch(() => {});
    }
    if (remoteGeminiNames.length > 0 && cfg.geminiApiKey) {
      const ai = new GoogleGenAI({ apiKey: cfg.geminiApiKey });
      for (const name of remoteGeminiNames) {
        await ai.files.delete({ name }).catch(() => {});
      }
    }
  }
}

async function pollLoop() {
  const cfg = getConfig();
  while (!shuttingDown) {
    if (activeJobs < cfg.maxWorkerConcurrency) {
      const job = await claimNextQueuedJob(WORKER_ID);
      if (job) {
        activeJobs += 1;
        void processJob(job).finally(() => {
          activeJobs -= 1;
        });
        continue;
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
}

export function startWorkerServer() {
  const port = Number(process.env.PORT || "8080");
  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "ok", workerId: WORKER_ID, activeJobs }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(port, () => {
    console.log(`ClassLens media worker ${WORKER_ID} listening on :${port}`);
  });

  const shutdown = () => {
    shuttingDown = true;
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  void pollLoop();
}

const isMain = process.argv[1]?.endsWith("worker/index.ts") || process.argv[1]?.endsWith("worker\\index.ts");
if (isMain) {
  startWorkerServer();
}
