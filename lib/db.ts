import { Pool } from "pg";
import { getConfig } from "./config.ts";

let pgPool: Pool | null = null;
let schemaReady: Promise<unknown> | null = null;

// A multi-statement query runs as one transaction, so the advisory lock serialises
// the web app and the worker when both create the schema for the first time.
const SCHEMA_SQL = `
  SELECT pg_advisory_xact_lock(727274);
  CREATE TABLE IF NOT EXISTS assessment_jobs (
    id TEXT PRIMARY KEY,
    idempotency_key TEXT UNIQUE NOT NULL,
    status TEXT NOT NULL,
    payload JSONB NOT NULL,
    worker_id TEXT,
    lease_expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
  CREATE INDEX IF NOT EXISTS idx_assessment_jobs_status ON assessment_jobs (status, lease_expires_at);
  CREATE TABLE IF NOT EXISTS private_assets (
    storage_key TEXT PRIMARY KEY,
    content_type TEXT NOT NULL,
    data BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  );
`;

export async function getPgPool(): Promise<Pool | null> {
  const dbUrl = getConfig().databaseUrl;
  if (!dbUrl) return null;
  if (!pgPool) {
    pgPool = new Pool({ connectionString: dbUrl, max: 5 });
    // Without a listener, a dropped idle connection would crash the process.
    pgPool.on("error", (err) => console.error("Postgres idle client error:", err.message));
  }
  if (!schemaReady) {
    schemaReady = pgPool.query(SCHEMA_SQL).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  await schemaReady;
  return pgPool;
}
