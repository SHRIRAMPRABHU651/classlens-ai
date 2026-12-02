import { NextResponse } from "next/server";
import {
  deleteAssessmentJob,
  getAssessmentJob,
} from "../../../../lib/jobs";
import { deleteJobStorage, signAssetToken } from "../../../../lib/storage";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const job = await getAssessmentJob(id);
  if (!job) {
    return NextResponse.json({ error: "Assessment job not found." }, { status: 404 });
  }

  const expiresAt = Date.now() + 30 * 60 * 1000;
  const signedAssets = job.evidenceAssets.map((a) => ({
    ...a,
    signedUrl: `/api/evidence/${encodeURIComponent(job.id)}/${encodeURIComponent(
      a.assetId
    )}?token=${encodeURIComponent(signAssetToken(job.id, a.assetId, expiresAt))}`,
  }));

  return NextResponse.json({
    id: job.id,
    status: job.status,
    stageMessage: job.stageMessage,
    mediaMetadata: job.mediaMetadata,
    evidenceAssets: signedAssets,
    report: job.report,
    error: job.error,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    expiresAt: job.expiresAt,
  });
}

export async function DELETE(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  await deleteJobStorage(id);
  const deleted = await deleteAssessmentJob(id);
  if (!deleted) {
    return NextResponse.json({ error: "Job not found." }, { status: 404 });
  }
  return NextResponse.json({ deleted: true });
}
