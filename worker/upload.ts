import type { IncomingMessage, ServerResponse } from "node:http";
import { getConfig } from "../lib/config.ts";
import { getAssessmentJob, updateAssessmentJob } from "../lib/jobs.ts";
import { saveUploadStream, UploadTooLargeError, verifyAssetToken } from "../lib/storage.ts";

function corsHeaders(req: IncomingMessage): Record<string, string> {
  const allowed = getConfig().appOrigins;
  const origin = req.headers.origin || "";
  const allowOrigin = allowed.length === 0 ? "*" : allowed.includes(origin) ? origin : allowed[0];
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Methods": "PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

/** PUT /upload: receives a recording straight from the browser, authorised by a signed token. */
export async function handleUpload(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const headers = corsHeaders(req);
  const reply = (status: number, body: unknown) => {
    // Discard any unread body so the client receives the response instead of a reset.
    req.resume();
    res.writeHead(status, { ...headers, "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };

  if (req.method === "OPTIONS") {
    res.writeHead(204, headers);
    res.end();
    return;
  }
  if (req.method !== "PUT") return reply(405, { error: "Method not allowed." });

  try {
    const url = new URL(req.url || "/", "http://worker");
    const jobId = url.searchParams.get("jobId") || "";
    const token = url.searchParams.get("token") || "";
    if (!jobId || !verifyAssetToken(token, jobId, "source-upload")) {
      return reply(401, { error: "Unauthorized or expired upload token." });
    }

    const job = await getAssessmentJob(jobId);
    if (!job || !job.storageKey) return reply(404, { error: "Upload job not found." });
    if (job.status !== "UPLOADING") return reply(409, { error: "This upload was already received." });

    const maxBytes = getConfig().maxVideoSizeMb * 1024 * 1024;
    if (Number(req.headers["content-length"] || 0) > maxBytes) {
      return reply(413, { error: "Recording exceeds the size limit." });
    }

    const sizeBytes = await saveUploadStream(job.storageKey, req, maxBytes);
    await updateAssessmentJob(job.id, {
      status: "UPLOADED",
      sizeBytes,
      stageMessage: "Uploaded to the media worker",
    });
    reply(200, { ok: true, sizeBytes });
  } catch (err) {
    if (err instanceof UploadTooLargeError) return reply(413, { error: err.message });
    console.error("Upload failed:", err instanceof Error ? err.message : err);
    if (!res.headersSent && !res.destroyed) reply(500, { error: "Upload failed." });
  }
}
