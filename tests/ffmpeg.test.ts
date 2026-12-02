import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  extractAudioClip,
  extractFramesAtInterval,
  extractMonoAudio,
  generateContactSheets,
  planVideoChunks,
  probeMedia,
} from "../worker/media.ts";

const execFileAsync = promisify(execFile);

test("FFprobe and FFmpeg pipeline processes real synthetic video, frames, contact sheets, and audio clips", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "classlens-ffmpeg-test-"));
  const sampleVideo = path.join(tmpDir, "sample.mp4");

  try {
    // Generate a 6-second 640x360 synthetic video with 440Hz audio tone
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=6:size=640x360:rate=15",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=6",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      sampleVideo,
    ]);

    const meta = await probeMedia(sampleVideo);
    assert.equal(meta.hasVideo, true);
    assert.equal(meta.hasAudio, true);
    assert.ok(meta.durationSeconds >= 5.5 && meta.durationSeconds <= 6.5);
    assert.equal(meta.width, 640);
    assert.equal(meta.height, 360);

    // 2-second dense audit frames
    const auditFrames = await extractFramesAtInterval(
      sampleVideo,
      path.join(tmpDir, "audit"),
      "audit",
      2,
      320,
      meta.startTimeOffsetSeconds
    );
    assert.ok(auditFrames.length >= 2);
    assert.equal(auditFrames[0].timestampFormatted, "00:00:00");

    // Contact sheet
    const sheets = await generateContactSheets(sampleVideo, path.join(tmpDir, "sheets"), 2);
    assert.ok(sheets.length >= 1);

    // Audio extraction & clip
    const monoAudio = await extractMonoAudio(sampleVideo, path.join(tmpDir, "mono.mp3"));
    const clip = await extractAudioClip(monoAudio, path.join(tmpDir, "clip.mp3"), 1, 5);
    const clipStat = await fs.stat(clip.filePath);
    assert.ok(clipStat.size > 1000);

    // Corrupted media rejection
    const badFile = path.join(tmpDir, "corrupt.mp4");
    await fs.writeFile(badFile, "not-a-video");
    await assert.rejects(() => probeMedia(badFile));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("planVideoChunks segments a 90-minute (5400s) recording with overlap", () => {
  const chunks = planVideoChunks(5400, 600, 5);
  assert.ok(chunks.length >= 9);
  assert.equal(chunks[0].startSec, 0);
  assert.equal(chunks[chunks.length - 1].endSec, 5400);
});
