# Deployment: Vercel (web) + Render (FFmpeg worker and Postgres)

```
Browser ──► Vercel (UI + API) ──► Render Postgres ◄── Render worker (FFmpeg + Gemini)
   └──────────── recording upload (signed token) ─────────────►┘
```

Recordings go straight from the browser to the worker, because Vercel rejects request bodies over 4.5 MB. Jobs and evidence frames/clips are stored in Postgres. No object storage account is needed.

## 1. Render: database and worker

1. In the Render Dashboard choose **New → Blueprint** and select this repository (`render.yaml`).
2. Enter the prompted values: `GEMINI_API_KEY`, `MEDIA_SIGNING_SECRET` (a random string of 32+ characters), `ENABLE_EXTERNAL_AI_PROCESSING` (`true` only after approval) and `APP_ORIGIN` (the Vercel URL; may be left empty at first).
3. Note the worker URL, and copy the database's **External Database URL**.

## 2. Vercel: web app

Import the repository and set these environment variables for Production:

| Variable | Value |
|---|---|
| `DATABASE_URL` | Render External Database URL with `?sslmode=require` appended |
| `WORKER_PUBLIC_URL` | The Render worker URL, e.g. `https://classlens-worker.onrender.com` |
| `MEDIA_SIGNING_SECRET` | Same value as on Render |
| `APP_ACCESS_CODE` | Passcode that users must enter |
| `ENABLE_EXTERNAL_AI_PROCESSING` | Same value as on Render |

The web app does not need `GEMINI_API_KEY`: all analysis runs on the worker.

## 3. Verify

- `GET <vercel-url>/api/health` returns `databaseReachable: true`, `objectStorageMode: "postgres"`, `workerPipelineOnly: true`, `accessCodeRequired: true`.
- `GET <worker-url>/health` returns the FFmpeg and FFprobe versions.
- Upload a short recording and wait for the report with evidence frames.

## Region

The worker calls Gemini, which rejects requests from some server locations with `User location is not supported`. This happened from Render Singapore, so `render.yaml` uses Oregon and `vercel.json` uses `pdx1`, next to the database.

## Free-plan limits

- The worker sleeps after 15 idle minutes; the first request after that takes about a minute.
- 512 MB memory and a small CPU share: long or high-resolution recordings are slow and may fail. Use a 2 GB plan for 60–90 minute sessions.
- The worker disk is temporary: if it restarts mid-job, upload the recording again.
- Render's free Postgres expires 30 days after creation and holds 1 GB.

## Optional: S3-compatible storage

Set `S3_BUCKET`, `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` on both services and allow `PUT` from the Vercel origin in the bucket's CORS rules. Browsers then upload to the bucket instead of the worker, and recordings and evidence are stored there.
