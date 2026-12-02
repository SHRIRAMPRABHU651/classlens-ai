import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";

// Local job and storage files live under the working directory, so isolate them
// before the modules that capture it are loaded.
const originalCwd = process.cwd();
const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "classlens-test-"));
process.chdir(workDir);
process.env.DATABASE_URL = "";
process.env.MEDIA_SIGNING_SECRET = "test-signing-secret";
process.env.WORKER_PUBLIC_URL = "https://worker.example.com/";
process.env.APP_ORIGIN = "https://app.example.com";
process.env.APP_ACCESS_CODE = "open-sesame";

const { hasAccess } = await import("../lib/access.ts");
const { createAssessmentJob, getAssessmentJob, updateAssessmentJob } = await import("../lib/jobs.ts");
const { authorizeDirectUpload } = await import("../lib/storage.ts");
const { createWorkerServer } = await import("../worker/index.ts");

test.after(async () => {
  process.chdir(originalCwd);
  await fs.rm(workDir, { recursive: true, force: true });
});

test("access code is required when configured", () => {
  const request = (code?: string) =>
    new Request("https://app.example.com/api/jobs", {
      headers: code ? { "x-access-code": code } : {},
    });
  assert.equal(hasAccess(request()), false);
  assert.equal(hasAccess(request("wrong")), false);
  assert.equal(hasAccess(request("open-sesame")), true);
});

test("worker accepts a signed browser upload exactly once", async () => {
  const job = await createAssessmentJob({ inputMode: "upload", initialStatus: "UPLOADING" });
  const auth = await authorizeDirectUpload(job.id, "lesson.mp4", "video/mp4");
  await updateAssessmentJob(job.id, { storageKey: auth.storageKey });
  assert.equal(auth.mode, "worker");
  assert.ok(auth.uploadUrl.startsWith("https://worker.example.com/upload?"));

  const server = createWorkerServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const url = auth.uploadUrl.replace("https://worker.example.com", base);
  const body = new Uint8Array(Buffer.from("not really a video"));

  try {
    const preflight = await fetch(url, {
      method: "OPTIONS",
      headers: { Origin: "https://app.example.com" },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("access-control-allow-origin"), "https://app.example.com");

    const forged = await fetch(`${base}/upload?jobId=${job.id}&token=1.bad`, { method: "PUT", body });
    assert.equal(forged.status, 401);

    const first = await fetch(url, { method: "PUT", body });
    assert.equal(first.status, 200);
    const stored = await getAssessmentJob(job.id);
    assert.equal(stored?.status, "UPLOADED");
    assert.equal(stored?.sizeBytes, body.byteLength);

    const replay = await fetch(url, { method: "PUT", body });
    assert.equal(replay.status, 409);
  } finally {
    server.close();
  }
});
