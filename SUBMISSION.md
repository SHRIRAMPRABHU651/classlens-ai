# Submission Pack

## 300-Word Explanation

ClassLens AI is a multimodal quality assessor built to evaluate unseen online children's class recordings and turn observations into actionable coaching. Rather than judging a lesson from a transcript alone, it analyses video, audio, and visual classroom cues together.

A reviewer can either upload a recording (up to 500 MB) or paste a direct/Google Drive video link, optionally attach a `.vtt` transcript, confirm authorisation, and receive a `Poor / Average / Good / Excellent` verdict, a 0–100 score, confidence level, an operational checklist, timestamped highlights, and a ready-to-send tutor coaching note.

The app is built with Next.js and a server-only Gemini 2.5 Flash integration (`@google/genai`). For link inputs, the backend validates against private-network SSRF, resolves Google Drive sharing links (including large-file confirmation pages), streams the video to a temporary file, uploads it to the Gemini Files API, and deletes both the temp file and remote Gemini file in a `finally` block. Responses are enforced with Gemini's native `responseSchema` and validated with Zod, while `overallScore` and verdict bands are computed deterministically on the server.

Studying the sample classes and human QA feedback showed that quality depends on both pedagogy and visual/technical execution: rapport building and welcoming new joiners, individual student check-ins, energetic warmth, consistent camera/face visibility with a clean virtual background, and assigning homework at closure—across English and regional languages like Malayalam. Calibrating the rubric to these observable signals produced much more specific, fair feedback than generic prompting.

The main limitation is that video-only review cannot prove long-term learning outcomes or off-screen student activity, and large uploads on serverless hosts require either link-based ingestion or a Node server. A production version would add authentication, durable queue-based processing, and a human-reviewed benchmark suite.

## Before Submitting

1. Deploy to a Node-capable host (e.g., Render, Railway, or Cloud Run) with `GEMINI_API_KEY` set in environment variables so large uploads and Drive links work without serverless 4.5 MB limits.
2. Push this repository to GitHub (`.gitignore` already excludes `.env*`, `tmp/`, and media files).
3. Export your genuine AI interaction history with any credentials redacted.
4. Submit all links and files at `https://forms.gle/pCdg4fhNNmgTLhpN7`.
