# Docker FFmpeg Media Worker

The media worker (`worker/index.ts`) runs FFprobe, FFmpeg, frame/audio extraction and long-session Gemini evaluation outside Vercel's serverless limits. It refuses to start if FFmpeg or FFprobe is missing.

## Endpoints

- `GET /health`: status, active jobs and FFmpeg versions.
- `PUT /upload?jobId=…&token=…`: receives a recording from the browser. The short-lived token is issued by the web app.

## Build & run locally

```bash
docker build -f Dockerfile.worker -t classlens-worker .
docker run --rm -p 8080:8080 --env-file .env.local -e DATABASE_URL=postgres://... classlens-worker
```

## Configuration

`DATABASE_URL`, `GEMINI_API_KEY`, `MEDIA_SIGNING_SECRET` (same as the web app), `ENABLE_EXTERNAL_AI_PROCESSING`, and optionally `APP_ORIGIN`, `FFMPEG_THREADS`, `MAX_WORKER_CONCURRENCY`, `S3_*`.

Render settings are defined in `render.yaml` (see `DEPLOYMENT.md`). For 60–90 minute recordings use at least 2 GiB memory and 2 vCPU. Run a single instance when recordings are uploaded to the worker's disk.
