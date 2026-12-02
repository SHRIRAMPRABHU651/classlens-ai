import { NextResponse } from "next/server";
import { getConfig } from "../../../lib/config";
import { getPgPool } from "../../../lib/db";
import { getStorageMode } from "../../../lib/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const cfg = getConfig();
    let databaseReachable: boolean | null = null;
    if (cfg.databaseUrl) {
      databaseReachable = await getPgPool()
        .then((pool) => pool!.query("SELECT 1"))
        .then(() => true)
        .catch((err) => {
          console.error("Health check database error:", err.message);
          return false;
        });
    }
    return NextResponse.json(
      {
        status: databaseReachable === false ? "degraded" : "ok",
        externalAiEnabled: cfg.enableExternalAiProcessing,
        databaseConfigured: Boolean(cfg.databaseUrl),
        databaseReachable,
        objectStorageMode: getStorageMode(),
        workerPipelineOnly: Boolean(cfg.workerPublicUrl),
        accessCodeRequired: Boolean(cfg.appAccessCode),
        maxVideoSizeMb: cfg.maxVideoSizeMb,
      },
      { status: databaseReachable === false ? 503 : 200 }
    );
  } catch (err) {
    return NextResponse.json(
      { status: "error", error: err instanceof Error ? err.message : "Invalid config" },
      { status: 500 }
    );
  }
}
