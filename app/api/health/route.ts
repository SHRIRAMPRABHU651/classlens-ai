import { NextResponse } from "next/server";
import { getConfig } from "../../../lib/config";
import { isS3Configured } from "../../../lib/storage";

export const runtime = "nodejs";

export async function GET() {
  try {
    const cfg = getConfig();
    return NextResponse.json({
      status: "ok",
      externalAiEnabled: cfg.enableExternalAiProcessing,
      databaseConfigured: Boolean(cfg.databaseUrl),
      objectStorageMode: isS3Configured() ? "s3-presigned" : "local-private",
      maxVideoSizeMb: cfg.maxVideoSizeMb,
    });
  } catch (err) {
    return NextResponse.json(
      { status: "error", error: err instanceof Error ? err.message : "Invalid config" },
      { status: 500 }
    );
  }
}
