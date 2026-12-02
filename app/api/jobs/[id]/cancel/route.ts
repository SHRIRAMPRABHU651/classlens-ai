import { NextResponse } from "next/server";
import { getAssessmentJob, updateAssessmentJob } from "../../../../../lib/jobs";

export const runtime = "nodejs";

export async function POST(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const job = await getAssessmentJob(id);
  if (!job) {
    return NextResponse.json({ error: "Job not found." }, { status: 404 });
  }
  if (["COMPLETED", "FAILED", "CANCELLED"].includes(job.status)) {
    return NextResponse.json({ job });
  }
  const updated = await updateAssessmentJob(id, {
    status: "CANCELLED",
    stageMessage: "Cancelled by reviewer",
    leaseExpiresAt: undefined,
  });
  return NextResponse.json({ job: updated });
}
