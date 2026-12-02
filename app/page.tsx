"use client";

import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from "react";

type DimensionItem = {
  id: string;
  name: string;
  weight: number;
  assessable: boolean;
  score: number | null;
  performanceLevel: "Strong" | "Adequate" | "Needs Attention" | "Not Assessable";
  explanation: string;
  supportingEvidence: string;
  recommendation: string;
  confidence: "Low" | "Medium" | "High";
};

type ChecklistItem = {
  key: string;
  label: string;
  status: "Observed" | "Partial" | "Missing" | "Not assessable";
  detail: string;
};

type TimelineItem = {
  timestamp: string;
  event: string;
  indicator: "Positive" | "Improvement" | "Technical";
  observation: string;
  whyItMatters: string;
};

type PriorityItem = {
  title: string;
  whatHappened: string;
  whyItMatters: string;
  action: string;
  example: string;
};

type ContradictionFlag = {
  code: string;
  severity: "warning" | "disputed";
  message: string;
  requiresHumanReview: boolean;
};

type EvidenceAsset = {
  assetId: string;
  kind: "frame" | "contact_sheet" | "audio_clip";
  signedUrl: string;
  timestampFormatted: string;
  dimension?: string;
  observation?: string;
};

type CoverageInterval = {
  label: string;
  startSec: number;
  endSec: number;
  frameCount: number;
  status: "Covered" | "Partial" | "Missing";
};

type Report = {
  overallLabel: "Poor" | "Average" | "Good" | "Excellent";
  overallScore: number;
  confidence: "Low" | "Medium" | "High";
  evidenceCoverage: "Full" | "Partial" | "Limited" | "Insufficient";
  evidenceCoveragePercent?: number;
  isProvisional?: boolean;
  unassessableDimensions: string[];
  coverageIntervals?: CoverageInterval[];
  recordingDuration: string;
  detectedLanguage: string;
  processingModel?: string;
  transcriptSupplied: boolean;
  assessedAt: string;
  summary: string;
  dimensions: DimensionItem[];
  contradictions?: ContradictionFlag[];
  checklist: ChecklistItem[];
  timeline: TimelineItem[];
  strengths: string[];
  priorities: PriorityItem[];
  coachingNote: string;
  safeguards: string[];
  limitations: string[];
};

const MAX_MB = 500;
const LIMIT_BYTES = MAX_MB * 1024 * 1024;

const ANALYSIS_STAGES = [
  "Validating recording",
  "Processing audio and video",
  "Extracting evidence",
  "Evaluating teaching dimensions",
  "Generating the final assessment",
];

function parseTimestampToSeconds(ts: string): number | null {
  const match = ts.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  if (match[3] !== undefined) {
    return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

function formatMarkdownReport(report: Report): string {
  const lines: string[] = [
    `# ClassLens AI — Class Quality Assessment`,
    ``,
    `- **Verdict:** ${report.overallLabel} (${report.overallScore}/100)`,
    `- **Confidence:** ${report.confidence}`,
    `- **Evidence Coverage:** ${report.evidenceCoverage}`,
    `- **Recording Duration:** ${report.recordingDuration}`,
    `- **Detected Language:** ${report.detectedLanguage}`,
    `- **Transcript Supplied:** ${report.transcriptSupplied ? "Yes" : "No"}`,
    `- **Assessed At:** ${new Date(report.assessedAt).toLocaleString()}`,
    ``,
    `## Executive Summary`,
    report.summary,
    ``,
    `## Six-Dimension Scorecard`,
    ...report.dimensions.map(
      (d) =>
        `### ${d.name} (${d.assessable && d.score !== null ? `${d.score}/${d.weight}` : "Not assessable"} — ${d.performanceLevel}, Confidence: ${d.confidence})\n- **Explanation:** ${d.explanation}\n- **Supporting Evidence:** ${d.supportingEvidence}\n- **Recommendation:** ${d.recommendation}`
    ),
    ``,
    `## 8x8 Operational Checklist (Separate from Quality Score)`,
    ...report.checklist.map((c) => `- **${c.label}:** ${c.status} — ${c.detail}`),
    ``,
    `## Timestamped Highlights`,
    ...report.timeline.map(
      (t) => `- **[${t.timestamp}] ${t.event} (${t.indicator}):** ${t.observation} *Why it matters:* ${t.whyItMatters}`
    ),
    ``,
    `## Keep Doing`,
    ...report.strengths.map((s) => `- ${s}`),
    ``,
    `## Priority Improvements`,
    ...report.priorities.map(
      (p, i) =>
        `### ${i + 1}. ${p.title}\n- **What happened:** ${p.whatHappened}\n- **Why it matters:** ${p.whyItMatters}\n- **Action:** ${p.action}\n- **Example:** ${p.example}`
    ),
    ``,
    `## Ready-to-Send Coaching Note`,
    report.coachingNote,
  ];

  if (report.safeguards.length > 0) {
    lines.push(``, `## Quality and Safeguarding Flags`, ...report.safeguards.map((s) => `- ${s}`));
  }

  lines.push(``, `## Limitations`, ...report.limitations.map((l) => `- ${l}`));
  return lines.join("\n");
}

export default function Home() {
  const videoInputRef = useRef<HTMLInputElement>(null);
  const transcriptInputRef = useRef<HTMLInputElement>(null);
  const videoPlayerRef = useRef<HTMLVideoElement>(null);

  const [mode, setMode] = useState<"upload" | "link">("upload");
  const [pipeline, setPipeline] = useState<"direct" | "worker">("direct");
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [transcriptFile, setTranscriptFile] = useState<File | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);
  const [consent, setConsent] = useState(false);
  const [accessCode, setAccessCode] = useState("");
  const [accessCodeRequired, setAccessCodeRequired] = useState(false);
  const [workerOnly, setWorkerOnly] = useState(false);

  const [loading, setLoading] = useState(false);
  const [stageIndex, setStageIndex] = useState(0);
  const [jobId, setJobId] = useState<string | null>(null);
  const [jobStageMsg, setJobStageMsg] = useState("");
  const [evidenceAssets, setEvidenceAssets] = useState<EvidenceAsset[]>([]);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [report, setReport] = useState<Report | null>(null);
  const [copiedNote, setCopiedNote] = useState(false);

  // A hosted deployment has a separate media worker and may require an access code.
  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((health) => {
        setAccessCodeRequired(Boolean(health.accessCodeRequired));
        if (health.workerPipelineOnly) {
          setWorkerOnly(true);
          setPipeline("worker");
        }
      })
      .catch(() => {});
  }, []);

  const apiHeaders = (extra: Record<string, string> = {}): Record<string, string> =>
    accessCode.trim() ? { ...extra, "x-access-code": accessCode.trim() } : extra;

  const localPreviewUrl = useMemo(() => {
    if (!file) return null;
    return URL.createObjectURL(file);
  }, [file]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  useEffect(() => {
    if (!loading) {
      setStageIndex(0);
      return;
    }
    const timer = setInterval(() => {
      setStageIndex((prev) => (prev < ANALYSIS_STAGES.length - 1 ? prev + 1 : prev));
    }, 6500);
    return () => clearInterval(timer);
  }, [loading]);

  const selectVideo = (candidate?: File) => {
    setError("");
    setReport(null);
    if (!candidate) return;
    if (!candidate.type.startsWith("video/") && !/\.(mp4|mov|webm|avi|mkv)$/i.test(candidate.name)) {
      return setError("Unsupported file format. Choose MP4, MOV, WebM, AVI, or MKV.");
    }
    if (candidate.size === 0) {
      return setError("The selected video file is empty.");
    }
    if (candidate.size > LIMIT_BYTES) {
      return setError(`Recording exceeds the ${MAX_MB} MB limit. Trim it or use an HTTPS link.`);
    }
    setFile(candidate);
  };

  const selectTranscript = (candidate?: File) => {
    setError("");
    if (!candidate) return;
    if (!/\.(vtt|srt|txt)$/i.test(candidate.name)) {
      return setError("Transcript must be a .vtt, .srt, or .txt file.");
    }
    if (candidate.size > 2 * 1024 * 1024) {
      return setError("Transcript file must be under 2 MB.");
    }
    setTranscriptFile(candidate);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    selectVideo(event.dataTransfer.files[0]);
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    selectVideo(event.target.files?.[0]);
  };

  const handleTranscriptChange = (event: ChangeEvent<HTMLInputElement>) => {
    selectTranscript(event.target.files?.[0]);
  };

  const hasValidInput = mode === "upload" ? Boolean(file) : videoUrl.trim().length > 8;
  const hasAccessCode = !accessCodeRequired || accessCode.trim().length > 0;

  const assess = async () => {
    if (!hasValidInput || !consent || !hasAccessCode || loading) return;
    setLoading(true);
    setStageIndex(0);
    setError("");
    setReport(null);
    setEvidenceAssets([]);
    setJobId(null);
    setJobStageMsg("");
    setCopiedNote(false);

    try {
      if (pipeline === "worker") {
        let activeJobId = "";
        const transcriptText = transcriptFile ? await transcriptFile.text() : undefined;

        if (mode === "upload" && file) {
          setJobStageMsg("Authorizing direct upload to private storage...");
          const authRes = await fetch("/api/uploads/authorize", {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              filename: file.name,
              contentType: file.type || "video/mp4",
              sizeBytes: file.size,
            }),
          });
          const authPayload = await authRes.json();
          if (!authRes.ok) throw new Error(authPayload.error || "Upload authorization failed.");

          activeJobId = authPayload.jobId;
          setJobId(activeJobId);
          setJobStageMsg(
            authPayload.upload.mode === "worker"
              ? "Uploading recording to the media worker (it may take a minute to wake up)..."
              : "Uploading recording directly to private storage..."
          );

          const putRes = await fetch(authPayload.upload.uploadUrl, {
            method: authPayload.upload.method || "PUT",
            headers: authPayload.upload.headers,
            body: file,
          });
          if (!putRes.ok) throw new Error("Direct upload to private storage failed.");

          const queueRes = await fetch("/api/jobs", {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ jobId: activeJobId, transcriptText }),
          });
          const queuePayload = await queueRes.json();
          if (!queueRes.ok) throw new Error(queuePayload.error || "Failed to enqueue job.");
        } else {
          setJobStageMsg("Creating durable assessment job...");
          const queueRes = await fetch("/api/jobs", {
            method: "POST",
            headers: apiHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({ videoUrl: videoUrl.trim(), transcriptText }),
          });
          const queuePayload = await queueRes.json();
          if (!queueRes.ok) throw new Error(queuePayload.error || "Failed to create job.");
          activeJobId = queuePayload.job.id;
          setJobId(activeJobId);
        }

        // Poll job status until terminal state
        for (;;) {
          await new Promise((r) => setTimeout(r, 2500));
          const pollRes = await fetch(`/api/jobs/${encodeURIComponent(activeJobId)}`, {
            headers: apiHeaders(),
          });
          const jobData = await pollRes.json();
          if (!pollRes.ok) throw new Error(jobData.error || "Failed to check job status.");
          setJobStageMsg(`${jobData.status}: ${jobData.stageMessage || "Processing..."}`);
          if (jobData.status === "COMPLETED") {
            setEvidenceAssets(jobData.evidenceAssets || []);
            setReport(jobData.report);
            break;
          }
          if (jobData.status === "FAILED" || jobData.status === "CANCELLED") {
            throw new Error(jobData.error || `Assessment ${jobData.status.toLowerCase()}.`);
          }
        }
        return;
      }

      const body = new FormData();
      if (mode === "upload" && file) {
        body.append("recording", file);
      } else if (mode === "link") {
        body.append("videoUrl", videoUrl.trim());
      }
      if (transcriptFile) {
        body.append("transcript", transcriptFile);
      }

      const response = await fetch("/api/assess", { method: "POST", headers: apiHeaders(), body });
      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error || "The assessment could not be completed.");
      }
      setReport(payload);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Please retry.");
    } finally {
      setLoading(false);
    }
  };

  const cancelCurrentJob = async () => {
    if (!jobId) return;
    await fetch(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
      method: "POST",
      headers: apiHeaders(),
    }).catch(() => {});
  };

  const deleteJobAssets = async () => {
    if (!jobId) return;
    await fetch(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
      headers: apiHeaders(),
    }).catch(() => {});
    resetAssessment();
  };

  const seekToTimestamp = (ts: string) => {
    const seconds = parseTimestampToSeconds(ts);
    if (seconds !== null && videoPlayerRef.current) {
      videoPlayerRef.current.currentTime = seconds;
      videoPlayerRef.current.play().catch(() => {});
      videoPlayerRef.current.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const resetAssessment = () => {
    setFile(null);
    setVideoUrl("");
    setTranscriptFile(null);
    setReport(null);
    setError("");
    setCopiedNote(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const copyCoachingNote = async () => {
    if (!report) return;
    await navigator.clipboard.writeText(report.coachingNote);
    setCopiedNote(true);
    setTimeout(() => setCopiedNote(false), 2500);
  };

  const downloadFile = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="shell">
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#top">
            <span className="brand-mark">CL</span>
            <span>ClassLens AI</span>
          </a>
          <span className="topbar-sub">Evidence-Based Online Class Quality Assessment</span>
        </div>
      </header>

      <main className="container" id="top">
        <section className="intro">
          <h1>Evaluate online class recordings with observable evidence.</h1>
          <p>
            Upload a class video or paste a public HTTPS / Google Drive link to generate a
            six-dimension teaching quality report, operational checklist, and actionable coaching
            feedback.
          </p>
        </section>

        <section className="input-card" aria-label="Recording submission">
          <div className="input-header">
            <div>
              <h2>Submit Recording</h2>
              <p className="muted">
                Supported video formats: MP4, MOV, WebM, AVI, MKV (up to {MAX_MB} MB). Optional
                transcripts: VTT, SRT, TXT (up to 2 MB).
              </p>
            </div>
            <div className="tabs" role="tablist" aria-label="Input method">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "upload"}
                className={mode === "upload" ? "tab active" : "tab"}
                onClick={() => {
                  setMode("upload");
                  setError("");
                }}
              >
                Upload Video
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "link"}
                className={mode === "link" ? "tab active" : "tab"}
                onClick={() => {
                  setMode("link");
                  setError("");
                }}
              >
                Paste Video Link
              </button>
            </div>
          </div>

          {mode === "upload" ? (
            <div
              className={`dropzone ${file ? "has-file" : ""}`}
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleDrop}
              onClick={() => videoInputRef.current?.click()}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => e.key === "Enter" && videoInputRef.current?.click()}
            >
              <input
                ref={videoInputRef}
                type="file"
                accept="video/*,.mkv,.avi"
                onChange={handleFileChange}
              />
              {file ? (
                <div className="file-summary">
                  <strong>{file.name}</strong>
                  <span>{(file.size / 1024 / 1024).toFixed(1)} MB · Ready for analysis</span>
                </div>
              ) : (
                <div className="file-summary">
                  <strong>Drop a class recording here, or click to browse</strong>
                  <span>Processed one-time via server-side Gemini API; never stored by the app</span>
                </div>
              )}
            </div>
          ) : (
            <div className="url-panel">
              <label htmlFor="video-url">Public HTTPS Video or Google Drive File Link</label>
              <input
                id="video-url"
                type="url"
                placeholder="https://drive.google.com/file/d/.../view or https://.../lesson.mp4"
                value={videoUrl}
                onChange={(e) => {
                  setVideoUrl(e.target.value);
                  setError("");
                }}
              />
              <small>
                Only public HTTPS URLs are accepted. Private IPs and local addresses are blocked.
                Google Drive links must be shared as &ldquo;Anyone with the link&rdquo;.
              </small>
            </div>
          )}

          <div className="transcript-row">
            <button
              type="button"
              className="text-btn"
              onClick={() => setShowTranscript((v) => !v)}
            >
              {showTranscript
                ? "− Hide optional transcript upload"
                : "+ Add optional transcript (.vtt, .srt, .txt)"}
            </button>
            {transcriptFile && (
              <span className="pill">
                {transcriptFile.name}
                <button
                  type="button"
                  aria-label="Remove transcript"
                  onClick={() => setTranscriptFile(null)}
                >
                  ×
                </button>
              </span>
            )}
          </div>

          {showTranscript && (
            <div className="transcript-panel">
              <input
                ref={transcriptInputRef}
                type="file"
                accept=".vtt,.srt,.txt"
                onChange={handleTranscriptChange}
              />
              <button
                type="button"
                className="btn-secondary"
                onClick={() => transcriptInputRef.current?.click()}
              >
                {transcriptFile ? "Replace transcript file" : "Choose .vtt / .srt / .txt file"}
              </button>
              <span>
                Supplied transcripts complement audio/video analysis and improve quote &amp;
                timestamp grounding.
              </span>
            </div>
          )}

          <label className="consent-row">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            <span>
              I confirm I am authorised to process this recording. Recordings are sent to the
              configured server-side Gemini API for one-time analysis and deleted immediately after
              completion.
            </span>
          </label>

          {accessCodeRequired && (
            <label className="access-row">
              <span>Access code</span>
              <input
                type="password"
                autoComplete="off"
                value={accessCode}
                onChange={(e) => setAccessCode(e.target.value)}
                placeholder="Enter the access code for this deployment"
              />
            </label>
          )}

          <div className="submit-bar">
            <select
              aria-label="Processing pipeline"
              className="pipeline-select"
              value={pipeline}
              onChange={(e) => setPipeline(e.target.value as "direct" | "worker")}
              disabled={loading}
            >
              {!workerOnly && <option value="direct">Direct Analysis (Quick Local / Demo)</option>}
              <option value="worker">Durable FFmpeg Worker (60–90m &amp; Evidence Clips)</option>
            </select>
            <button
              type="button"
              className="btn-primary"
              disabled={!hasValidInput || !consent || !hasAccessCode || loading}
              onClick={assess}
            >
              {loading ? "Analysing recording..." : "Assess Class Quality"}
            </button>
            {loading && jobId && (
              <button type="button" className="btn-secondary" onClick={cancelCurrentJob}>
                Cancel Job
              </button>
            )}
          </div>

          {loading && (
            <div className="stages-box" role="status" aria-live="polite">
              <div className="stages-title">
                <span className="spinner" />
                <strong>{jobStageMsg || "Processing Pipeline Active"}</strong>
              </div>
              {pipeline === "direct" && (
                <ol className="stages-list">
                  {ANALYSIS_STAGES.map((stage, idx) => (
                    <li
                      key={stage}
                      className={
                        idx < stageIndex ? "done" : idx === stageIndex ? "active" : "pending"
                      }
                    >
                      {stage}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {error && (
            <div className="error-banner" role="alert">
              <strong>Assessment Error:</strong> {error}
            </div>
          )}
        </section>

        {localPreviewUrl && report && (
          <section className="preview-card">
            <h3>Recording Playback (Click any timestamp below to jump)</h3>
            <video ref={videoPlayerRef} src={localPreviewUrl} controls className="video-player" />
          </section>
        )}

        {report && (
          <article className="report" aria-live="polite">
            <header className="report-header">
              <div>
                <p className="report-kicker">CLASSLENS AI · CLASS QUALITY ASSESSMENT</p>
                <div className="verdict-line">
                  <h2>{report.overallLabel}</h2>
                  <span className={`verdict-badge verdict-${report.overallLabel.toLowerCase()}`}>
                    {report.overallLabel}
                  </span>
                </div>
                <div className="meta-grid">
                  <span>
                    <strong>Confidence:</strong> {report.confidence}
                  </span>
                  <span>
                    <strong>Evidence Coverage:</strong> {report.evidenceCoverage}
                  </span>
                  <span>
                    <strong>Duration:</strong> {report.recordingDuration}
                  </span>
                  <span>
                    <strong>Language:</strong> {report.detectedLanguage}
                  </span>
                  <span>
                    <strong>Transcript:</strong> {report.transcriptSupplied ? "Supplied" : "None"}
                  </span>
                  <span>
                    <strong>Assessed:</strong> {new Date(report.assessedAt).toLocaleString()}
                  </span>
                </div>
              </div>

              <div className="score-box" aria-label={`Overall score ${report.overallScore} out of 100`}>
                <strong>{report.overallScore}</strong>
                <span>/ 100</span>
              </div>
            </header>

            <div className="report-actions">
              <button type="button" className="btn-secondary" onClick={copyCoachingNote}>
                {copiedNote ? "✓ Coaching note copied" : "Copy coaching note"}
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() =>
                  downloadFile(
                    formatMarkdownReport(report),
                    "classlens-assessment.md",
                    "text/markdown"
                  )
                }
              >
                Export Markdown
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() =>
                  downloadFile(
                    JSON.stringify(report, null, 2),
                    "classlens-assessment.json",
                    "application/json"
                  )
                }
              >
                Export JSON
              </button>
              <button type="button" className="btn-secondary" onClick={resetAssessment}>
                Start new assessment
              </button>
              {jobId && (
                <button type="button" className="btn-secondary" onClick={deleteJobAssets}>
                  Delete report &amp; private assets
                </button>
              )}
            </div>

            {report.isProvisional && (
              <div className="error-banner" role="status">
                <strong>Provisional Assessment:</strong> Evidence coverage is{" "}
                {report.evidenceCoveragePercent ?? 0}%, which is below the minimum threshold. Treat
                this category estimate as provisional.
              </div>
            )}

            {report.contradictions && report.contradictions.length > 0 && (
              <section className="report-section">
                <h3>Human Review Flags (Contradiction Checks)</h3>
                <ul className="flag-list">
                  {report.contradictions.map((c) => (
                    <li key={c.code}>
                      <strong>[{c.code}]</strong> {c.message}
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {evidenceAssets.length > 0 && (
              <section className="report-section">
                <h3>Private Visual &amp; Audio Evidence</h3>
                <div className="evidence-grid">
                  {evidenceAssets.map((asset) => (
                    <div className="evidence-card" key={asset.assetId}>
                      <div className="evidence-meta">
                        <strong>{asset.kind.replace("_", " ").toUpperCase()}</strong>
                        <span className="mono">{asset.timestampFormatted}</span>
                      </div>
                      {asset.kind === "audio_clip" ? (
                        <audio controls preload="none" src={asset.signedUrl} className="audio-player" />
                      ) : (
                        <button
                          type="button"
                          className="thumb-btn"
                          onClick={() => setLightboxUrl(asset.signedUrl)}
                        >
                          <img src={asset.signedUrl} alt={`Evidence at ${asset.timestampFormatted}`} />
                        </button>
                      )}
                      {asset.observation && <p className="cell-sub">{asset.observation}</p>}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {lightboxUrl && (
              <div className="lightbox" onClick={() => setLightboxUrl(null)} role="dialog">
                <img src={lightboxUrl} alt="Enlarged visual evidence" />
              </div>
            )}

            <section className="report-section">
              <h3>1. Executive Summary</h3>
              <p className="body-text">{report.summary}</p>
              {report.unassessableDimensions.length > 0 && (
                <p className="note-muted">
                  <strong>Unassessable dimensions:</strong> {report.unassessableDimensions.join(", ")}
                </p>
              )}
              {report.coverageIntervals && report.coverageIntervals.length > 0 && (
                <div style={{ marginTop: "14px" }}>
                  <p className="note-muted" style={{ marginBottom: "8px" }}>
                    <strong>Interval Coverage Breakdown ({report.evidenceCoveragePercent ?? 0}%):</strong>
                  </p>
                  <div className="meta-grid">
                    {report.coverageIntervals.map((iv) => (
                      <span key={iv.label} className={`status-tag check-${iv.status === "Covered" ? "observed" : iv.status === "Partial" ? "partial" : "missing"}`}>
                        {iv.label} · {iv.frameCount} frames ({iv.status})
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </section>

            <section className="report-section">
              <h3>2. Six-Dimension Scorecard</h3>
              <div className="table-wrap">
                <table className="score-table">
                  <thead>
                    <tr>
                      <th>Dimension</th>
                      <th>Score</th>
                      <th>Level</th>
                      <th>Confidence</th>
                      <th>Explanation, Supporting Evidence &amp; Recommendation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.dimensions.map((d) => (
                      <tr key={d.id}>
                        <td className="dim-name">{d.name}</td>
                        <td className="mono">
                          {d.assessable && d.score !== null ? `${d.score} / ${d.weight}` : "N/A"}
                        </td>
                        <td>
                          <span
                            className={`status-tag level-${d.performanceLevel
                              .toLowerCase()
                              .replace(/\s+/g, "-")}`}
                          >
                            {d.performanceLevel}
                          </span>
                        </td>
                        <td>{d.confidence}</td>
                        <td>
                          <p className="cell-p">{d.explanation}</p>
                          <p className="cell-sub">
                            <strong>Evidence:</strong> {d.supportingEvidence}
                          </p>
                          <p className="cell-sub">
                            <strong>Recommendation:</strong> {d.recommendation}
                          </p>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="report-section">
              <h3>3. 8x8 Operational Checklist</h3>
              <p className="section-sub">
                Tracked separately from the weighted teaching-quality score.
              </p>
              <div className="table-wrap">
                <table className="check-table">
                  <thead>
                    <tr>
                      <th>Operational Check</th>
                      <th>Status</th>
                      <th>Observation</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.checklist.map((c) => (
                      <tr key={c.key}>
                        <td className="dim-name">{c.label}</td>
                        <td>
                          <span
                            className={`status-tag check-${c.status
                              .toLowerCase()
                              .replace(/\s+/g, "-")}`}
                          >
                            {c.status}
                          </span>
                        </td>
                        <td>{c.detail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="report-section">
              <h3>4. Timestamped Highlights</h3>
              <div className="timeline-list">
                {report.timeline.map((t, i) => {
                  const canSeek = Boolean(localPreviewUrl && parseTimestampToSeconds(t.timestamp) !== null);
                  return (
                    <div className="timeline-row" key={`${t.timestamp}-${i}`}>
                      {canSeek ? (
                        <button
                          type="button"
                          className="ts-btn"
                          onClick={() => seekToTimestamp(t.timestamp)}
                          title="Jump to timestamp in video"
                        >
                          {t.timestamp}
                        </button>
                      ) : (
                        <span className="ts-label">{t.timestamp}</span>
                      )}
                      <div className="timeline-body">
                        <div className="timeline-head">
                          <strong>{t.event}</strong>
                          <span className={`ind-tag ind-${t.indicator.toLowerCase()}`}>
                            {t.indicator}
                          </span>
                        </div>
                        <p>{t.observation}</p>
                        <p className="why-line">
                          <strong>Why it matters:</strong> {t.whyItMatters}
                        </p>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="report-section two-col">
              <div>
                <h3>5. Keep Doing</h3>
                <ul className="clean-list">
                  {report.strengths.map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ul>
              </div>
              <div>
                <h3>6. Priority Improvements</h3>
                <div className="priority-list">
                  {report.priorities.map((p, idx) => (
                    <div className="priority-item" key={p.title}>
                      <strong>
                        {idx + 1}. {p.title}
                      </strong>
                      <p>
                        <span>What happened:</span> {p.whatHappened}
                      </p>
                      <p>
                        <span>Why it matters:</span> {p.whyItMatters}
                      </p>
                      <p>
                        <span>Action:</span> {p.action}
                      </p>
                      <p>
                        <span>Example:</span> {p.example}
                      </p>
                    </div>
                  ))}
                </div>
              </div>
            </section>

            <section className="report-section">
              <div className="coaching-header">
                <h3>7. Ready-to-Send Coaching Note</h3>
                <button type="button" className="btn-secondary" onClick={copyCoachingNote}>
                  {copiedNote ? "✓ Copied" : "Copy note"}
                </button>
              </div>
              <blockquote className="coaching-quote">{report.coachingNote}</blockquote>
            </section>

            <section className="report-section">
              <h3>8. Quality and Safeguarding Flags</h3>
              {report.safeguards.length > 0 ? (
                <ul className="flag-list">
                  {report.safeguards.map((flag) => (
                    <li key={flag}>{flag}</li>
                  ))}
                </ul>
              ) : (
                <p className="muted">No observable quality or safeguarding flags noted.</p>
              )}
            </section>

            <section className="report-section">
              <h3>9. Limitations</h3>
              <ul className="clean-list muted">
                {report.limitations.map((lim) => (
                  <li key={lim}>{lim}</li>
                ))}
              </ul>
            </section>
          </article>
        )}
      </main>
    </div>
  );
}
