# Vercel Web Application Deployment

1. **Provision Managed PostgreSQL & Private S3-Compatible Storage**:
   - Create a PostgreSQL database (e.g., Neon, Supabase, or RDS) and copy `DATABASE_URL`.
   - Create a private S3-compatible bucket (e.g., Cloudflare R2 or AWS S3) with CORS allowing `PUT` from your Vercel domain.
2. **Deploy Frontend + API to Vercel**:
   - Connect the GitHub repository to Vercel (`vercel.json` included).
   - Set environment variables in Vercel Project Settings:
     - `DATABASE_URL`
     - `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
     - `MEDIA_SIGNING_SECRET`
     - `ENABLE_EXTERNAL_AI_PROCESSING` (`true` only after organiser approval)
     - `GEMINI_API_KEY` (if using Direct Analysis fallback)
3. **Important**: Deploying to Vercel only deploys the web UI and short-lived job/upload/evidence APIs. You **must** also deploy the separate FFmpeg Docker worker (see `WORKER_DEPLOYMENT.md`) to process queued `Durable FFmpeg Worker` jobs.
4. **Verify**: Check `GET /api/health` returns `databaseConfigured: true` and `objectStorageMode: "s3-presigned"`.
