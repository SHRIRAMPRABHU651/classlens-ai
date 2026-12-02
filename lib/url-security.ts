import dns from "node:dns/promises";
import net from "node:net";

const MAX_REDIRECTS = 5;

export function isBlockedIp(ip: string): boolean {
  // Handle IPv4-mapped IPv6 like ::ffff:127.0.0.1
  const mapped = ip.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : ip;

  if (net.isIPv4(mapped)) {
    const parts = mapped.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true; // Current network, private, loopback
    if (a === 169 && b === 254) return true; // Link-local & cloud metadata (169.254.169.254)
    if (a === 172 && b >= 16 && b <= 31) return true; // Private RFC1918
    if (a === 192 && b === 168) return true; // Private RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT RFC6598
    if (a >= 224) return true; // Multicast & reserved
    return false;
  }

  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // Unique local fc00::/7
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) {
      return true; // Link-local fe80::/10
    }
    if (lower.startsWith("ff")) return true; // Multicast
    return false;
  }

  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/\.$/, "");
  if (
    !lower ||
    lower === "localhost" ||
    lower.endsWith(".localhost") ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal") ||
    lower === "metadata.google.internal"
  ) {
    return true;
  }
  if (net.isIP(lower)) {
    return isBlockedIp(lower);
  }
  return false;
}

export function normalizeVideoUrl(rawUrl: string): string {
  const urlMatch = rawUrl.trim().match(/https?:\/\/\S+/i);
  const candidate = urlMatch ? urlMatch[0] : rawUrl.trim();

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error("Please enter a valid HTTPS video link.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Only public HTTPS video links are supported for security.");
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error("Private, local, or metadata network URLs are not allowed.");
  }

  if (parsed.hostname === "drive.google.com") {
    const fileMatch = parsed.pathname.match(/\/file\/d\/([^/]+)/);
    const idParam = parsed.searchParams.get("id");
    const fileId = fileMatch?.[1] || idParam;
    if (fileId) {
      return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
    }
    if (parsed.pathname.includes("/folders/")) {
      throw new Error("Please paste a link to a specific video file, not a Google Drive folder.");
    }
  }

  return parsed.toString();
}

export async function assertPublicHttpsUrl(urlStr: string): Promise<URL> {
  const parsed = new URL(urlStr);
  if (parsed.protocol !== "https:") {
    throw new Error("Only public HTTPS URLs are allowed.");
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error("Blocked private or reserved destination host.");
  }
  if (!net.isIP(parsed.hostname)) {
    const records = await dns.lookup(parsed.hostname, { all: true });
    if (!records.length || records.some((r) => isBlockedIp(r.address))) {
      throw new Error("Destination resolved to a private or reserved IP address.");
    }
  }
  return parsed;
}

export async function safeFetchFollowingRedirects(
  initialUrl: string,
  timeoutMs = 120_000
): Promise<Response> {
  let currentUrl = initialUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHttpsUrl(currentUrl);
    const response = await fetch(currentUrl, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error(`Redirect (${response.status}) missing Location header.`);
      }
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return response;
  }

  throw new Error("Too many redirects while fetching video link.");
}
