import { NextResponse } from "next/server";
import { ACCESS_DENIED_MESSAGE, hasAccess } from "../../../../lib/access";
import { getConfig } from "../../../../lib/config";
import { createAssessmentJob, updateAssessmentJob } from "../../../../lib/jobs";
import { authorizeDirectUpload } from "../../../../lib/storage";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    if (!hasAccess(request)) {
      return NextResponse.json({ error: ACCESS_DENIED_MESSAGE }, { status: 401 });
    }
    const cfg = getConfig();
    if (!cfg.enableExternalAiProcessing) {
      return NextResponse.json(
        { error: "External AI processing is disabled (ENABLE_EXTERNAL_AI_PROCESSING=false)." },
        { status: 403 }
      );
    }
    const body = (await request.json()) as {
      filename?: string;
      contentType?: string;
      sizeBytes?: number;
      idempotencyKey?: string;
    };

    const filename = body.filename || "recording.mp4";
    const contentType = body.contentType || "video/mp4";
    const sizeBytes = Number(body.sizeBytes || 0);

    if (!contentType.startsWith("video/") && !/\.(mp4|mov|webm|avi|mkv)$/i.test(filename)) {
      return NextResponse.json({ error: "Only video recordings are supported." }, { status: 415 });
    }
    if (sizeBytes <= 0 || sizeBytes > cfg.maxVideoSizeMb * 1024 * 1024) {
      return NextResponse.json(
        { error: `Recording size must be between 1 byte and ${cfg.maxVideoSizeMb} MB.` },
        { status: 413 }
      );
    }

    const job = await createAssessmentJob({
      idempotencyKey: body.idempotencyKey,
      inputMode: "upload",
      originalFilename: filename,
      mimeType: contentType,
      sizeBytes,
      initialStatus: "UPLOADING",
    });

    const auth = await authorizeDirectUpload(job.id, filename, contentType);
    await updateAssessmentJob(job.id, {
      storageKey: auth.storageKey,
      stageMessage: "Awaiting direct upload to private storage",
    });

    return NextResponse.json({ jobId: job.id, upload: auth });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to authorize upload." },
      { status: 400 }
    );
  }
}
