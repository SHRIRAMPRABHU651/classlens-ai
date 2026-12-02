import crypto from "node:crypto";
import { getConfig } from "./config.ts";

export const ACCESS_CODE_HEADER = "x-access-code";
export const ACCESS_DENIED_MESSAGE = "A valid access code is required.";

/** True when no APP_ACCESS_CODE is configured, or the request carries the matching code. */
export function hasAccess(request: Request): boolean {
  const expected = getConfig().appAccessCode;
  if (!expected) return true;
  const provided = (request.headers.get(ACCESS_CODE_HEADER) || "").trim();
  const digest = (v: string) => crypto.createHash("sha256").update(v).digest();
  return crypto.timingSafeEqual(digest(provided), digest(expected));
}
