import { execFile } from "node:child_process";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { getConfig } from "../lib/config.ts";
import type { MediaMetadataRecord } from "../lib/jobs.ts";

const execFileAsync = promisify(execFile);

// Errors only (progress output would overflow the exec buffer on slow machines), and
// an optional thread cap to keep memory low on small instances.
function ffmpegBaseArgs(): string[] {
  const threads = getConfig().ffmpegThreads;
  const cap = threads > 0 ? ["-threads", String(threads), "-filter_threads", String(threads)] : [];
  return ["-hide_banner", "-nostats", "-loglevel", "error", "-nostdin", "-y", ...cap];
}

/** Returns the installed FFmpeg/FFprobe versions; throws if either binary is missing. */
export async function checkFfmpeg(): Promise<{ ffmpeg: string; ffprobe: string }> {
  const version = async (bin: string) =>
    (await execFileAsync(bin, ["-version"])).stdout.split("\n")[0].split(" ")[2];
  return { ffmpeg: await version("ffmpeg"), ffprobe: await version("ffprobe") };
}

export interface ExtractedFrame {
  filename: string;
  filePath: string;
  timestampMs: number;
  timestampFormatted: string;
  width: number;
  height: number;
  sha256: string;
}

export interface VideoChunkPlan {
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
}

export function formatMsToHms(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return [h, m, s].map((v) => String(v).padStart(2, "0")).join(":");
}

function parseFrameRate(rateStr?: string): number | null {
  if (!rateStr || rateStr === "0/0") return null;
  const parts = rateStr.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num)) return Math.round((num / den) * 100) / 100;
  }
  const val = Number(rateStr);
  return Number.isFinite(val) ? val : null;
}

export async function probeMedia(filePath: string): Promise<MediaMetadataRecord> {
  const { stdout } = await execFileAsync(
    "ffprobe",
    ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", filePath],
    { maxBuffer: 10 * 1024 * 1024 }
  );

  const parsed = JSON.parse(stdout || "{}") as {
    format?: { duration?: string; start_time?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      start_time?: string;
    }>;
  };

  const streams = parsed.streams || [];
  const videoStream = streams.find((s) => s.codec_type === "video");
  const audioStream = streams.find((s) => s.codec_type === "audio");

  if (!videoStream && !audioStream) {
    throw new Error("Corrupted or unsupported media file: no video or audio stream found.");
  }

  const durationSeconds = Math.max(0, Number(parsed.format?.duration || "0") || 0);
  const startOffset = Math.max(
    0,
    Number(videoStream?.start_time || parsed.format?.start_time || "0") || 0
  );

  return {
    durationSeconds,
    durationFormatted: formatMsToHms(Math.round(durationSeconds * 1000)),
    videoCodec: videoStream?.codec_name || null,
    audioCodec: audioStream?.codec_name || null,
    width: videoStream?.width || null,
    height: videoStream?.height || null,
    fps: parseFrameRate(videoStream?.avg_frame_rate || videoStream?.r_frame_rate),
    hasVideo: Boolean(videoStream),
    hasAudio: Boolean(audioStream),
    startTimeOffsetSeconds: startOffset,
    baselineFrameCount: 0,
    denseAuditFrameCount: 0,
    contactSheetCount: 0,
  };
}

export async function extractFramesAtInterval(
  filePath: string,
  outDir: string,
  prefix: string,
  intervalSeconds: number,
  widthPx: number,
  startOffsetSeconds: number
): Promise<ExtractedFrame[]> {
  await fs.mkdir(outDir, { recursive: true });
  const pattern = path.join(outDir, `${prefix}_%04d.jpg`);

  await execFileAsync(
    "ffmpeg",
    [
      ...ffmpegBaseArgs(),
      "-i",
      filePath,
      "-vf",
      `fps=1/${intervalSeconds},scale=${widthPx}:-2`,
      "-q:v",
      "4",
      pattern,
    ],
    { maxBuffer: 20 * 1024 * 1024 }
  );

  const files = (await fs.readdir(outDir))
    .filter((f) => f.startsWith(`${prefix}_`) && f.endsWith(".jpg"))
    .sort();

  const frames: ExtractedFrame[] = [];
  for (let idx = 0; idx < files.length; idx++) {
    const fp = path.join(outDir, files[idx]);
    const buf = await fs.readFile(fp);
    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    const timestampMs = Math.round((startOffsetSeconds + idx * intervalSeconds) * 1000);
    frames.push({
      filename: files[idx],
      filePath: fp,
      timestampMs,
      timestampFormatted: formatMsToHms(timestampMs),
      width: widthPx,
      height: Math.round((widthPx * 9) / 16),
      sha256,
    });
  }
  return frames;
}

export async function generateContactSheets(
  filePath: string,
  outDir: string,
  intervalSeconds: number
): Promise<string[]> {
  await fs.mkdir(outDir, { recursive: true });
  const pattern = path.join(outDir, "sheet_%03d.jpg");

  // 4x3 = 12 frames per contact sheet, consistent 320x180 tiles
  await execFileAsync(
    "ffmpeg",
    [
      ...ffmpegBaseArgs(),
      "-i",
      filePath,
      "-vf",
      `fps=1/${intervalSeconds},scale=320:180:force_original_aspect_ratio=decrease,pad=320:180:(ow-iw)/2:(oh-ih)/2,tile=4x3`,
      "-q:v",
      "4",
      pattern,
    ],
    { maxBuffer: 20 * 1024 * 1024 }
  );

  return (await fs.readdir(outDir))
    .filter((f) => f.startsWith("sheet_") && f.endsWith(".jpg"))
    .sort()
    .map((f) => path.join(outDir, f));
}

export async function extractSingleFrameAt(
  filePath: string,
  outPath: string,
  timestampSec: number
): Promise<{ filePath: string; sha256: string }> {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await execFileAsync("ffmpeg", [
    ...ffmpegBaseArgs(),
    "-ss",
    String(Math.max(0, timestampSec)),
    "-i",
    filePath,
    "-frames:v",
    "1",
    "-q:v",
    "3",
    outPath,
  ]);
  const buf = await fs.readFile(outPath);
  return {
    filePath: outPath,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

export async function extractMonoAudio(filePath: string, outPath: string): Promise<string> {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await execFileAsync(
    "ffmpeg",
    [...ffmpegBaseArgs(), "-i", filePath, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", outPath],
    { maxBuffer: 20 * 1024 * 1024 }
  );
  return outPath;
}

export async function extractAudioClip(
  audioOrVideoPath: string,
  outPath: string,
  startSec: number,
  durationSec: number
): Promise<{ filePath: string; sha256: string }> {
  const safeDur = Math.max(5, Math.min(30, durationSec));
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await execFileAsync("ffmpeg", [
    ...ffmpegBaseArgs(),
    "-ss",
    String(Math.max(0, startSec)),
    "-t",
    String(safeDur),
    "-i",
    audioOrVideoPath,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "16000",
    "-b:a",
    "64k",
    outPath,
  ]);
  const buf = await fs.readFile(outPath);
  return {
    filePath: outPath,
    sha256: crypto.createHash("sha256").update(buf).digest("hex"),
  };
}

export function planVideoChunks(
  durationSeconds: number,
  chunkDurationSeconds = 600,
  overlapSeconds = 5
): VideoChunkPlan[] {
  if (durationSeconds <= chunkDurationSeconds || durationSeconds <= 0) {
    return [
      {
        index: 0,
        startSec: 0,
        endSec: durationSeconds,
        durationSec: durationSeconds,
      },
    ];
  }

  const chunks: VideoChunkPlan[] = [];
  let start = 0;
  let idx = 0;
  while (start < durationSeconds) {
    const end = Math.min(durationSeconds, start + chunkDurationSeconds);
    chunks.push({
      index: idx,
      startSec: start,
      endSec: end,
      durationSec: Math.max(1, end - start),
    });
    if (end >= durationSeconds) break;
    start = Math.max(start + 1, end - overlapSeconds);
    idx += 1;
  }
  return chunks;
}

export async function extractVideoSegment(
  filePath: string,
  outPath: string,
  startSec: number,
  durationSec: number
): Promise<string> {
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await execFileAsync(
    "ffmpeg",
    [
      ...ffmpegBaseArgs(),
      "-ss",
      String(Math.max(0, startSec)),
      "-t",
      String(Math.max(1, durationSec)),
      "-i",
      filePath,
      "-c",
      "copy",
      outPath,
    ],
    { maxBuffer: 20 * 1024 * 1024 }
  );
  return outPath;
}
