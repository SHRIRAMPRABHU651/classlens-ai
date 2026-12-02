import assert from "node:assert/strict";
import test from "node:test";
import { isBlockedHostname, isBlockedIp, normalizeVideoUrl } from "../lib/url-security.ts";

test("blocks localhost, private, link-local, metadata, and reserved IPs", () => {
  assert.equal(isBlockedIp("127.0.0.1"), true);
  assert.equal(isBlockedIp("10.0.0.5"), true);
  assert.equal(isBlockedIp("172.16.0.1"), true);
  assert.equal(isBlockedIp("192.168.1.10"), true);
  assert.equal(isBlockedIp("169.254.169.254"), true); // Cloud metadata
  assert.equal(isBlockedIp("::1"), true);
  assert.equal(isBlockedIp("fc00::1"), true);
  assert.equal(isBlockedIp("fe80::1"), true);
  assert.equal(isBlockedIp("8.8.8.8"), false);

  assert.equal(isBlockedHostname("localhost"), true);
  assert.equal(isBlockedHostname("metadata.google.internal"), true);
  assert.equal(isBlockedHostname("drive.google.com"), false);
});

test("normalizeVideoUrl enforces HTTPS and rejects local/private URLs", () => {
  assert.throws(() => normalizeVideoUrl("http://example.com/video.mp4"), /HTTPS/i);
  assert.throws(() => normalizeVideoUrl("https://localhost:3000/video.mp4"), /Private|local/i);
  assert.throws(() => normalizeVideoUrl("https://169.254.169.254/latest/meta-data"), /Private|local/i);
  assert.throws(() => normalizeVideoUrl("https://drive.google.com/drive/folders/12345"), /folder/i);
});

test("normalizeVideoUrl converts Google Drive file links and extracts URLs from label text", () => {
  const drive = normalizeVideoUrl("https://drive.google.com/file/d/1SMEzchETQYpxbphOQluXRjOgshGoqWgj/view");
  assert.equal(drive, "https://drive.google.com/uc?export=download&id=1SMEzchETQYpxbphOQluXRjOgshGoqWgj");

  const withPrefix = normalizeVideoUrl(
    "Quality issue (B441 Beginner, 110.5 MB): https://drive.google.com/file/d/1SMEzchETQYpxbphOQluXRjOgshGoqWgj/view"
  );
  assert.equal(withPrefix, "https://drive.google.com/uc?export=download&id=1SMEzchETQYpxbphOQluXRjOgshGoqWgj");
});
