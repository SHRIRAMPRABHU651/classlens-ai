# Architecture Overview

## Modules

- `app/page.tsx` & `app/globals.css`: Light-theme single-page QA interface with upload/link tabs, optional transcript attachment, 5-stage pipeline indicator, local video playback with clickable timestamps, and Markdown/JSON export.
- `app/api/assess/route.ts`: Node.js Route Handler (`maxDuration = 300`). Enforces rate limiting, configuration gate (`ALLOW_EXTERNAL_VIDEO_PROCESSING`), file/MIME/size validation, Gemini Files API upload/polling, model fallback (`gemini-3.1-flash-lite` → `gemini-2.5-flash-lite` → `gemini-2.5-flash`), Zod schema validation, and `finally` cleanup.
- `lib/scoring.ts`: Deterministic 6-dimension weighted scoring engine (`RUBRIC_DIMENSIONS`), classification thresholds (`CLASSIFICATION_THRESHOLDS`), proportional normalization for `Not assessable` dimensions, evidence deduplication, and timestamp validation.
- `lib/url-security.ts`: SSRF-hardened URL validator and redirect follower. Enforces public HTTPS, blocks localhost/private/link-local/cloud-metadata IPs via DNS resolution, revalidates every redirect hop (max 5), and normalizes Google Drive file links.
- `lib/assessment.ts`: Prompt builder, Zod & Gemini `responseSchema` definitions, transcript cleaner, Google Drive virus-scan confirmation handler, and streaming temp-file downloader.
