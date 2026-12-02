import { NextResponse } from "next/server";
import { getConfig } from "../../../lib/config";
import {
  createAssessmentJob,
  getAssessmentJob,
  updateAssessmentJob,
} from "../../../lib/jobs";
import { normalizeVideoUrl } from "../../../lib/url-security";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const cfg = getConfig();
    if (!cfg.enableExternalAiProcessing) {
      return NextResponse.json(
        {
          error:
            "External AI processing is disabled (ENABLE_EXTERNAL_AI_PROCESSING=false). Organiser approval is required before processing recordings.",
        },
        { status: 403 }
      );
    }

    const body = (await request.json()) as {
      jobId?: string;
      idempotencyKey?: string;
      videoUrl?: string;
      transcriptText?: string;
    };

    if (body.jobId) {
      const existing = await getAssessmentJob(body.jobId);
      if (!existing) {
        return NextResponse.json({ error: "Job not found." }, { status: 404 });
      }
      const queued = await updateAssessmentJob(existing.id, {
        status: "QUEUED",
        transcriptText: body.transcriptText ?? existing.transcriptText,
        stageMessage: "Queued for FFmpeg & multimodal worker",
      });
      return NextResponse.json({ job: queued }, { status: 202 });
    }

    if (!body.videoUrl || !body.videoUrl.trim()) {
      return NextResponse.json(
        { error: "Provide either an uploaded jobId or a public HTTPS videoUrl." },
        { status: 400 }
      );
    }

    const normalized = normalizeVideoUrl(body.videoUrl);
    const job = await createAssessmentJob({
      idempotencyKey: body.idempotencyKey,
      inputMode: "link",
      sourceUrl: normalized,
      transcriptText: body.transcriptText,
      initialStatus: "QUEUED",
    });

    await updateAssessmentJob(job.id, {
      stageMessage: "Queued for FFmpeg & multimodal worker",
    });

    return NextResponse.json({ job }, { status: 202 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to create job." },
      { status: 400 }
    );
  }
}
