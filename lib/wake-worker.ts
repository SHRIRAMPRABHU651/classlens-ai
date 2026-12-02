import { getConfig } from "./config.ts";

/** Pings the media worker so a sleeping instance starts and picks up queued jobs. */
export async function wakeWorker(): Promise<void> {
  const url = getConfig().workerPublicUrl;
  if (!url) return;
  await fetch(`${url}/health`, { cache: "no-store", signal: AbortSignal.timeout(55_000) }).catch(
    () => {}
  );
}
