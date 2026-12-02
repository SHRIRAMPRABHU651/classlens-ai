import { NextResponse } from "next/server";
import { getAssessmentJob } from "../../../../../lib/jobs";
import { readPrivateAsset, verifyAssetToken } from "../../../../../lib/storage";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ jobId: string; assetId: string }> }
) {
  const { jobId, assetId } = await context.params;
  const url = new URL(request.url);
  const token = url.searchParams.get("token") || "";

  if (!verifyAssetToken(token, jobId, assetId)) {
    return NextResponse.json({ error: "Unauthorized or expired media token." }, { status: 401 });
  }

  const job = await getAssessmentJob(jobId);
  if (!job) {
    return NextResponse.json({ error: "Job not found." }, { status: 404 });
  }

  const asset = job.evidenceAssets.find((a) => a.assetId === assetId);
  if (!asset) {
    return NextResponse.json({ error: "Evidence asset not found." }, { status: 404 });
  }

  const buf = await readPrivateAsset(asset.storageKey);
  return new NextResponse(new Uint8Array(buf), {
    status: 200,
    headers: {
      "Content-Type": asset.mimeType,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
