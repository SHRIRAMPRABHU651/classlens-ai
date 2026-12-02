# Security & Privacy Controls

1. **Server-Side Secrets Only**: `GEMINI_API_KEY` is read exclusively in `app/api/assess/route.ts` and never exposed to client bundles. `.gitignore` excludes `.env*` (except `.env.example`).
2. **External Processing Gate**: `ALLOW_EXTERNAL_VIDEO_PROCESSING=false` disables uploading recordings to external AI providers.
3. **SSRF & URL Validation (`lib/url-security.ts`)**:
   - Rejects non-HTTPS schemes (`http:`, `file:`, `ftp:`, etc.).
   - Blocks `localhost`, `.local`, `.internal`, `metadata.google.internal`, private RFC1918, loopback, link-local (`169.254.0.0/16`), CGNAT, and reserved IPv4/IPv6 ranges.
   - Resolves DNS and checks every returned IP before connecting, and revalidates every redirect hop (max 5).
4. **Media & Transcript Validation**: Enforces video MIME/extension checks, 500 MB video cap, 2 MB transcript cap, and streaming size enforcement.
5. **Zero App-Side Retention**: Temporary files on disk and remote Gemini Files API objects are deleted in a `finally` block. No recordings or student-identifiable reports are persisted.
6. **Anonymity**: Prompts instruct the model never to output student or tutor personal names, and never to perform face recognition or biometric/demographic inference.
