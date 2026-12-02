import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { getConfig } from "./config.ts";

const LOCAL_STORAGE_ROOT = path.join(process.cwd(), ".data", "private-storage");

export interface UploadAuthorization {
  mode: "local" | "s3-presigned";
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
  return {
    mode: "local",
    storageKey,
    uploadUrl: `/api/uploads/local?jobId=${encodeURIComponent(jobId)}&token=${encodeURIComponent(token)}`,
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

  const localPath = resolveLocalPath(storageKey);
  return fs.readFile(localPath);
}

export async function getLocalOrTempAssetPath(storageKey: string, tempDir: string): Promise<string> {
  if (!isS3Configured()) {
    return resolveLocalPath(storageKey);
  }
  const buf = await readPrivateAsset(storageKey);
  const outPath = path.join(tempDir, path.basename(storageKey));
  await fs.writeFile(outPath, buf);
  return outPath;
}

export async function deleteJobStorage(jobId: string): Promise<void> {
  if (!isS3Configured()) {
    const dir = resolveLocalPath(`jobs/${sanitizeKeySegment(jobId)}`);
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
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
