import crypto from "node:crypto";
import { createWriteStream, promises as fs } from "node:fs";
import path from "node:path";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getConfig } from "./config.ts";
import { getPgPool } from "./db.ts";

const LOCAL_STORAGE_ROOT = path.join(process.cwd(), ".data", "private-storage");

export interface UploadAuthorization {
  mode: "local" | "s3-presigned" | "worker";
  storageKey: string;
  uploadUrl: string;
  method: "PUT" | "POST";
  expiresAt: string;
  headers: Record<string, string>;
}

function sanitizeKeySegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function resolveLocalPath(storageKey: string): string {
  const safeRelative = storageKey
    .split("/")
    .filter((s) => s && s !== "." && s !== "..")
    .map(sanitizeKeySegment)
    .join(path.sep);
  const full = path.resolve(LOCAL_STORAGE_ROOT, safeRelative);
  if (!full.startsWith(path.resolve(LOCAL_STORAGE_ROOT))) {
    throw new Error("Invalid storage key path.");
  }
  return full;
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data).digest();
}

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function createS3PresignedUrl(params: {
  method: "PUT" | "GET";
  bucket: string;
  endpoint: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  key: string;
  expiresSeconds: number;
  contentType?: string;
}): string {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const parsedEndpoint = new URL(params.endpoint);
  const host = parsedEndpoint.host;
  const canonicalUri = `/${params.bucket}/${params.key
    .split("/")
    .map((s) => encodeURIComponent(s))
    .join("/")}`;

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`;
  const query = new URLSearchParams({
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${params.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(params.expiresSeconds),
    "X-Amz-SignedHeaders": params.contentType ? "content-type;host" : "host",
  });
  query.sort();

  const canonicalHeaders = params.contentType
    ? `content-type:${params.contentType}\nhost:${host}\n`
    : `host:${host}\n`;
  const signedHeaders = params.contentType ? "content-type;host" : "host";

  const canonicalRequest = [
    params.method,
    canonicalUri,
    query.toString(),
    canonicalHeaders,
    signedHeaders,
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, params.region);
  const kService = hmacSha256(kRegion, "s3");
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");

  query.set("X-Amz-Signature", signature);
  return `${parsedEndpoint.origin}${canonicalUri}?${query.toString()}`;
}

export function isS3Configured(): boolean {
  return Boolean(
    process.env.S3_BUCKET &&
      process.env.S3_ENDPOINT &&
      process.env.S3_ACCESS_KEY_ID &&
      process.env.S3_SECRET_ACCESS_KEY
  );
}

export type StorageMode = "s3-presigned" | "postgres" | "local-private";

export function getStorageMode(): StorageMode {
  if (isS3Configured()) return "s3-presigned";
  return getConfig().databaseUrl ? "postgres" : "local-private";
}

export class UploadTooLargeError extends Error {}

/** Streams an upload to this machine's private disk without buffering it in memory. */
export async function saveUploadStream(
  storageKey: string,
  source: Readable,
  maxBytes: number
): Promise<number> {
  const target = resolveLocalPath(storageKey);
  const partial = `${target}.${crypto.randomUUID()}.part`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  let received = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.byteLength;
      if (received > maxBytes) done(new UploadTooLargeError("Upload exceeds the size limit."));
      else done(null, chunk);
    },
  });
  try {
    await pipeline(source, limiter, createWriteStream(partial));
    if (received === 0) throw new Error("The uploaded recording was empty.");
    await fs.rename(partial, target);
  } finally {
    await fs.rm(partial, { force: true });
  }
  return received;
}

export async function deleteLocalSource(storageKey: string): Promise<void> {
  await fs.rm(resolveLocalPath(storageKey), { force: true });
}

export async function authorizeDirectUpload(
  jobId: string,
  filename: string,
  contentType: string
): Promise<UploadAuthorization> {
  const safeName = sanitizeKeySegment(filename || "recording.mp4");
  const storageKey = `jobs/${sanitizeKeySegment(jobId)}/source/${safeName}`;
  const expiresMs = Date.now() + 15 * 60 * 1000;
  const expiresAt = new Date(expiresMs).toISOString();

  if (isS3Configured()) {
    const uploadUrl = createS3PresignedUrl({
      method: "PUT",
      bucket: process.env.S3_BUCKET!,
      endpoint: process.env.S3_ENDPOINT!,
      region: process.env.S3_REGION || "auto",
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
      key: storageKey,
      expiresSeconds: 900,
      contentType,
    });
    return {
      mode: "s3-presigned",
      storageKey,
      uploadUrl,
      method: "PUT",
      expiresAt,
      headers: { "Content-Type": contentType },
    };
  }

  const token = signAssetToken(jobId, "source-upload", expiresMs);
  const query = `jobId=${encodeURIComponent(jobId)}&token=${encodeURIComponent(token)}`;
  const workerUrl = getConfig().workerPublicUrl;
  return {
    mode: workerUrl ? "worker" : "local",
    storageKey,
    uploadUrl: workerUrl ? `${workerUrl}/upload?${query}` : `/api/uploads/local?${query}`,
    method: "PUT",
    expiresAt,
    headers: { "Content-Type": contentType },
  };
}

export async function putPrivateAsset(
  storageKey: string,
  data: Buffer,
  contentType = "application/octet-stream"
): Promise<{ storageKey: string; sha256: string; sizeBytes: number }> {
  const digest = sha256Hex(data);

  if (isS3Configured()) {
    const putUrl = createS3PresignedUrl({
      method: "PUT",
      bucket: process.env.S3_BUCKET!,
      endpoint: process.env.S3_ENDPOINT!,
      region: process.env.S3_REGION || "auto",
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
      key: storageKey,
      expiresSeconds: 300,
      contentType,
    });
    const res = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: new Uint8Array(data),
    });
    if (!res.ok) {
      throw new Error(`Private object storage upload failed (${res.status}).`);
    }
    return { storageKey, sha256: digest, sizeBytes: data.byteLength };
  }

  const pool = await getPgPool();
  if (pool) {
    await pool.query(
      `INSERT INTO private_assets (storage_key, content_type, data) VALUES ($1, $2, $3)
       ON CONFLICT (storage_key) DO UPDATE SET content_type = EXCLUDED.content_type, data = EXCLUDED.data`,
      [storageKey, contentType, data]
    );
    return { storageKey, sha256: digest, sizeBytes: data.byteLength };
  }

  const localPath = resolveLocalPath(storageKey);
  await fs.mkdir(path.dirname(localPath), { recursive: true });
  await fs.writeFile(localPath, data);
  return { storageKey, sha256: digest, sizeBytes: data.byteLength };
}

export async function readPrivateAsset(storageKey: string): Promise<Buffer> {
  if (isS3Configured()) {
    const getUrl = createS3PresignedUrl({
      method: "GET",
      bucket: process.env.S3_BUCKET!,
      endpoint: process.env.S3_ENDPOINT!,
      region: process.env.S3_REGION || "auto",
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
      key: storageKey,
      expiresSeconds: 300,
    });
    const res = await fetch(getUrl);
    if (!res.ok) {
      throw new Error(`Private object storage read failed (${res.status}).`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  const pool = await getPgPool();
  if (pool) {
    const res = await pool.query(`SELECT data FROM private_assets WHERE storage_key = $1`, [storageKey]);
    if (res.rows[0]) return res.rows[0].data as Buffer;
  }

  return fs.readFile(resolveLocalPath(storageKey));
}

export async function getLocalOrTempAssetPath(storageKey: string, tempDir: string): Promise<string> {
  if (!isS3Configured()) {
    const localPath = resolveLocalPath(storageKey);
    if (await fs.stat(localPath).catch(() => null)) return localPath;
  }
  const buf = await readPrivateAsset(storageKey).catch(() => {
    throw new Error(
      "The uploaded recording is no longer available (the worker may have restarted). Please upload it again."
    );
  });
  const outPath = path.join(tempDir, path.basename(storageKey));
  await fs.writeFile(outPath, buf);
  return outPath;
}

export async function deleteJobStorage(jobId: string): Promise<void> {
  if (isS3Configured()) return;
  const prefix = `jobs/${sanitizeKeySegment(jobId)}`;
  await fs.rm(resolveLocalPath(prefix), { recursive: true, force: true }).catch(() => {});
  const pool = await getPgPool();
  await pool?.query(`DELETE FROM private_assets WHERE starts_with(storage_key, $1)`, [`${prefix}/`]);
}

export function signAssetToken(jobId: string, assetId: string, expiresAtMs: number): string {
  const secret = getConfig().mediaSigningSecret;
  const payload = `${jobId}:${assetId}:${expiresAtMs}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
  return `${expiresAtMs}.${sig}`;
}

export function verifyAssetToken(token: string, jobId: string, assetId: string): boolean {
  const [expStr, sig] = token.split(".");
  const exp = Number(expStr);
  if (!expStr || !sig || !Number.isFinite(exp) || Date.now() > exp) {
    return false;
  }
  const expected = signAssetToken(jobId, assetId, exp);
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
