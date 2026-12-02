# Privacy & Data Protection

## External Processing Gate
- Default: `ENABLE_EXTERNAL_AI_PROCESSING=false`.
- Recordings containing identifiable children are NOT uploaded to Gemini unless `ENABLE_EXTERNAL_AI_PROCESSING=true` is explicitly set after organiser approval.

## Data Flow & Retention
- **Direct Upload**: Browser uploads directly to private object storage (`S3_BUCKET` presigned PUT) without passing large media through Vercel API routes.
- **Worker Processing**: The Docker worker downloads the recording to an ephemeral temp directory, runs FFprobe/FFmpeg locally, uploads media to Google's Gemini Files API for multimodal analysis, and deletes both the temp directory and remote Gemini file in `finally`.
- **Evidence Assets**: Extracted frames, contact sheets, and 15-second audio clips are stored privately and served only via HMAC-signed, time-limited `/api/evidence/[jobId]/[assetId]` URLs (`Cache-Control: private, no-store`).
- **Retention & Deletion**: Jobs carry an automatic `expiresAt` (`RETENTION_TTL_HOURS`, default 24h) and support immediate manual deletion via `DELETE /api/jobs/[id]`. Note: deleting a file from the application or calling Gemini's delete endpoint does not guarantee provider-side internal log retention policies outside Google's documented API terms.
