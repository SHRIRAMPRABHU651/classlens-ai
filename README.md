# ClassLens AI

An evidence-led multimodal quality assessor for online children's class recordings. Upload a video or paste a public HTTPS / Google Drive link (with an optional `.vtt`, `.srt`, or `.txt` transcript) to generate a six-dimension teaching quality assessment, operational checklist, timestamped highlights, and ready-to-send coaching feedback.

## Features

- **Dual Input**: Local video upload (`MP4`, `MOV`, `WebM`, `AVI`, `MKV` up to 500 MB) or public HTTPS / Google Drive file link.
- **Optional Transcript Context**: Attach `.vtt`, `.srt`, or `.txt` transcripts (up to 2 MB) to complement audio/video analysis.
- **Six-Dimension Weighted Rubric (100 Points)**:
  1. Opening, rapport and new joiners (`15`)
  2. Facilitation and individual consideration (`25`)
  3. Teaching clarity and instructional structure (`20`)
  4. Engagement, energy and communication (`15`)
  5. Visual, camera and technical presence (`10`)
  6. Homework and lesson closure (`15`)
- **Evidence-First Classification**: Maps weighted scores to `Poor` (`0–39`), `Average` (`40–59`), `Good` (`60–79`), or `Excellent` (`80–100`). Unassessable dimensions are normalized proportionally rather than penalized as zero.
- **8x8 Operational Checklist**: Tracked separately from the teaching-quality score (`Observed`, `Partial`, `Missing`, `Not assessable`).
- **Multilingual Support**: Evaluates English, Malayalam, Hindi, and bilingual classes fairly.
- **QA Exports**: Clickable timestamps (for local uploads), copyable coaching note, and Markdown/JSON downloads.

## Run Locally (Fresh Clone)

1. Install Node.js 20+.
2. Copy `.env.example` to `.env.local` and set `GEMINI_API_KEY`.
3. Install dependencies:
   ```bash
   npm install
   ```
4. Start development or production server:
   ```bash
   npm run dev
   ```
   Or for production:
   ```bash
   npm run build && npm start
   ```
5. Run automated tests:
   ```bash
   npm test
   ```

## Data Flow, External Processing & Retention

- **Browser → Next.js Server**: Video/link and optional transcript are sent to `/api/assess` over `multipart/form-data`.
- **Server → Gemini Files API**: When `ALLOW_EXTERNAL_VIDEO_PROCESSING` is not `"false"`, the server uploads the video to Google's Gemini Files API (`gemini-3.1-flash-lite` with fallback to `gemini-2.5-flash-lite` and `gemini-2.5-flash`) for one-time multimodal analysis.
- **Cleanup**: Temporary downloaded files and remote Gemini Files API uploads are deleted in a `finally` block immediately after analysis. The application stores no recordings, transcripts, or reports.
