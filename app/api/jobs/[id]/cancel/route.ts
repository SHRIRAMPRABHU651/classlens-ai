import { NextResponse } from "next/server";
import { ACCESS_DENIED_MESSAGE, hasAccess } from "../../../../../lib/access";
import { getAssessmentJob, updateAssessmentJob } from "../../../../../lib/jobs";

export const runtime = "nodejs";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  if (!hasAccess(request)) {
    return NextResponse.json({ error: ACCESS_DENIED_MESSAGE }, { status: 401 });
  }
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
