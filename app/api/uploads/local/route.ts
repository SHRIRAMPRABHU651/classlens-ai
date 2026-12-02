import { NextResponse } from "next/server";
import { getConfig } from "../../../../lib/config";
import { getAssessmentJob, updateAssessmentJob } from "../../../../lib/jobs";
import { putPrivateAsset, verifyAssetToken } from "../../../../lib/storage";

export const runtime = "nodejs";

export async function PUT(request: Request) {
  try {
    const url = new URL(request.url);
    const jobId = url.searchParams.get("jobId") || "";
    const token = url.searchParams.get("token") || "";

    if (!jobId || !verifyAssetToken(token, jobId, "source-upload")) {
      return NextResponse.json({ error: "Unauthorized or expired upload token." }, { status: 401 });
    }

    const job = await getAssessmentJob(jobId);
    if (!job || !job.storageKey) {
      return NextResponse.json({ error: "Upload job not found." }, { status: 404 });
    }

    const maxBytes = getConfig().maxVideoSizeMb * 1024 * 1024;
    const buf = Buffer.from(await request.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
      return NextResponse.json({ error: "Invalid upload payload size." }, { status: 413 });
    }

    await putPrivateAsset(job.storageKey, buf, job.mimeType || "video/mp4");
    await updateAssessmentJob(job.id, {
      status: "UPLOADED",
      sizeBytes: buf.byteLength,
      stageMessage: "Uploaded to private storage",
    });

    return NextResponse.json({ ok: true, sizeBytes: buf.byteLength });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Local upload failed." },
      { status: 500 }
    );
  }
}
