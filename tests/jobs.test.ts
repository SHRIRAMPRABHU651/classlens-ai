import assert from "node:assert/strict";
import test from "node:test";
import {
  claimNextQueuedJob,
  createAssessmentJob,
  deleteAssessmentJob,
  getAssessmentJob,
  updateAssessmentJob,
} from "../lib/jobs.ts";
import { signAssetToken, verifyAssetToken } from "../lib/storage.ts";

test("durable job lifecycle: create, idempotency, claim, cancel, delete", async () => {
  const key = `test-idem-${Date.now()}`;
  const j1 = await createAssessmentJob({
    idempotencyKey: key,
    inputMode: "link",
    sourceUrl: "https://example.com/lesson.mp4",
    initialStatus: "QUEUED",
  });
  const j2 = await createAssessmentJob({
    idempotencyKey: key,
    inputMode: "link",
    sourceUrl: "https://example.com/lesson.mp4",
    initialStatus: "QUEUED",
  });
  assert.equal(j1.id, j2.id);

  const claimed = await claimNextQueuedJob("test-worker");
  assert.ok(claimed);

  const fetched = await getAssessmentJob(j1.id);
  assert.ok(fetched);

  await updateAssessmentJob(j1.id, { status: "CANCELLED" });
  const cancelled = await getAssessmentJob(j1.id);
  assert.equal(cancelled?.status, "CANCELLED");

  const removed = await deleteAssessmentJob(j1.id);
  assert.equal(removed, true);
});

test("private asset signed tokens validate and reject tampering or expiry", () => {
  const future = Date.now() + 60_000;
  const token = signAssetToken("job_123", "frame_1", future);
  assert.equal(verifyAssetToken(token, "job_123", "frame_1"), true);
  assert.equal(verifyAssetToken(token, "job_123", "frame_2"), false);
  assert.equal(verifyAssetToken(token, "job_999", "frame_1"), false);

  const expired = signAssetToken("job_123", "frame_1", Date.now() - 1000);
  assert.equal(verifyAssetToken(expired, "job_123", "frame_1"), false);
});
