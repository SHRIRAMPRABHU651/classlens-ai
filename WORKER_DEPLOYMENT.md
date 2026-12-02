# Docker FFmpeg Media Worker Deployment

The media worker (`worker/index.ts`) runs FFprobe, FFmpeg, frame/audio extraction, and long-session Gemini evaluation outside Vercel's serverless limits.

## Build & Run Locally
```bash
docker build -f Dockerfile.worker -t classlens-worker .
docker run --rm -p 8080:8080 --env-file .env.local classlens-worker
```
Health check: `GET http://localhost:8080/health` returns `{ "status": "ok", "workerId": "...", "activeJobs": 0 }`.

## Deploy to Google Cloud Run (or Render/Fly/ECS)
1. Build and push the image using `Dockerfile.worker`.
2. Configure the same `DATABASE_URL`, `S3_*`, `GEMINI_API_KEY`, `MEDIA_SIGNING_SECRET`, and `ENABLE_EXTERNAL_AI_PROCESSING=true` environment variables as Vercel.
3. Set container memory to at least `2 GiB` and CPU to `2 vCPU` for 60–90 minute FFmpeg processing, with min instances `1` (or an HTTP wake/scheduler) so queued jobs are claimed promptly.
