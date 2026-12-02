import { FileState, GoogleGenAI } from "@google/genai";
import { promises as fs } from "node:fs";
import { NextResponse } from "next/server";
import { ACCESS_DENIED_MESSAGE, hasAccess } from "../../../lib/access";
import {
  buildAssessmentPrompt,
  buildFinalReport,
  downloadVideoToTempFile,
  geminiResponseSchema,
  MAX_TRANSCRIPT_BYTES,
  MAX_VIDEO_BYTES,
  modelOutputSchema,
} from "../../../lib/assessment";
import { getConfig } from "../../../lib/config";

export const runtime = "nodejs";
export const maxDuration = 300;

const MAX_REQUESTS_PER_WINDOW = 15;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const attempts = new Map<string, { count: number; startedAt: number }>();

const MODEL_CANDIDATES = [
  "gemini-3.1-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
] as const;

function isRateLimited(request: Request) {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const key = forwarded || request.headers.get("x-real-ip") || "anonymous";
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || now - current.startedAt > RATE_WINDOW_MS) {
    attempts.set(key, { count: 1, startedAt: now });
    return false;
  }
  current.count += 1;
  return current.count > MAX_REQUESTS_PER_WINDOW;
}

export async function POST(request: Request) {
  if (!hasAccess(request)) {
    return NextResponse.json({ error: ACCESS_DENIED_MESSAGE }, { status: 401 });
  }
  const cfg = getConfig();
  if (!cfg.enableExternalAiProcessing) {
    return NextResponse.json(
      {
        error:
          "External AI processing is disabled by configuration (ENABLE_EXTERNAL_AI_PROCESSING=false).",
      },
      { status: 403 }
    );
  }

  const apiKey = cfg.geminiApiKey;
  if (!apiKey) {
    return NextResponse.json(
      { error: "Server configuration is incomplete: add GEMINI_API_KEY to .env.local." },
      { status: 503 }
    );
  }
  if (isRateLimited(request)) {
    return NextResponse.json(
      { error: "Too many assessments from this connection. Please try again in 15 minutes." },
      { status: 429 }
    );
  }

  let uploadedName: string | undefined;
  let tempFilePath: string | undefined;

  try {
    const form = await request.formData();
    const recording = form.get("recording");
    const videoUrl = form.get("videoUrl");
    const transcriptFile = form.get("transcript");
    const transcriptTextRaw = form.get("transcriptText");

    let transcriptText = typeof transcriptTextRaw === "string" ? transcriptTextRaw : "";
    if (transcriptFile instanceof File && transcriptFile.size > 0) {
      if (transcriptFile.size > MAX_TRANSCRIPT_BYTES) {
        return NextResponse.json({ error: "Transcript file must be under 2 MB." }, { status: 413 });
      }
      if (!/\.(vtt|srt|txt)$/i.test(transcriptFile.name)) {
        return NextResponse.json(
          { error: "Transcript must be a .vtt, .srt, or .txt file." },
          { status: 415 }
        );
      }
      transcriptText = await transcriptFile.text();
    }

    const ai = new GoogleGenAI({ apiKey });
    let uploaded;

    if (recording instanceof File && recording.size > 0) {
      if (
        !recording.type.startsWith("video/") &&
        !/\.(mp4|mov|webm|avi|mkv)$/i.test(recording.name)
      ) {
        return NextResponse.json({ error: "Only video recordings are supported." }, { status: 415 });
      }
      if (recording.size > MAX_VIDEO_BYTES) {
        return NextResponse.json({ error: "Recording must be under 500 MB." }, { status: 413 });
      }
      const mimeType = recording.type.startsWith("video/") ? recording.type : "video/mp4";
      uploaded = await ai.files.upload({
        file: recording,
        config: { mimeType, displayName: "class-recording" },
      });
    } else if (typeof videoUrl === "string" && videoUrl.trim().length > 0) {
      const downloaded = await downloadVideoToTempFile(videoUrl);
      tempFilePath = downloaded.filePath;
      uploaded = await ai.files.upload({
        file: downloaded.filePath,
        config: { mimeType: downloaded.mimeType, displayName: "linked-class-recording" },
      });
    } else {
      return NextResponse.json(
        { error: "Please upload a video recording or provide a valid HTTPS video link." },
        { status: 400 }
      );
    }

    uploadedName = uploaded.name;
    let remote = uploaded;
    for (let tries = 0; remote.state === FileState.PROCESSING && tries < 90; tries++) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      remote = await ai.files.get({ name: uploaded.name! });
    }

    if (remote.state !== FileState.ACTIVE || !remote.uri) {
      throw new Error(
        "The recording could not be prepared for analysis. Please try a shorter or different video file."
      );
    }

    const prompt = buildAssessmentPrompt(transcriptText);
    let response;
    let lastModelError: unknown;

    for (const model of MODEL_CANDIDATES) {
      try {
        response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [
                { fileData: { fileUri: remote.uri, mimeType: remote.mimeType || "video/mp4" } },
                { text: prompt },
              ],
            },
          ],
          config: {
            responseMimeType: "application/json",
            responseSchema: geminiResponseSchema,
            temperature: 0.2,
          },
        });
        break;
      } catch (err) {
        lastModelError = err;
        const msg = err instanceof Error ? err.message : String(err);
        const isTransient =
          msg.includes("503") || msg.includes("429") || msg.includes("UNAVAILABLE");
        if (!isTransient) throw err;
      }
    }

    if (!response) {
      throw lastModelError instanceof Error
        ? lastModelError
        : new Error("All Gemini models are temporarily unavailable. Please retry.");
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(response.text || "{}");
    } catch {
      throw new Error("The AI model returned malformed JSON. Please retry the recording.");
    }

    const parsed = modelOutputSchema.safeParse(rawJson);
    if (!parsed.success) {
      throw new Error("The AI model returned an incomplete assessment. Please retry the recording.");
    }

    const report = buildFinalReport(parsed.data, transcriptText.trim().length > 0);
    return NextResponse.json(report);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to assess this recording.";
    console.error("Assessment failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  } finally {
    if (tempFilePath) {
      await fs.unlink(tempFilePath).catch(() => {});
    }
    if (uploadedName) {
      try {
        const ai = new GoogleGenAI({ apiKey });
        await ai.files.delete({ name: uploadedName });
      } catch {
        /* best-effort cleanup */
      }
    }
  }
}
