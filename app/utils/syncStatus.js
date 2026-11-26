const AI_STATUS_META = {
  queued: { label: "Indexing in Progress", tone: "info" },
  processing: { label: "Indexing in Progress", tone: "info" },
  completed: { label: "Indexed & Ready", tone: "success" },
  partial_failure: { label: "Partial Sync — Needs Resync", tone: "warning" },
  failed: { label: "Failed — Needs Resync", tone: "critical" },
  skipped: { label: "AI Sync Skipped", tone: "warning" },
};

export function isAiStatusActive(aiStatus) {
  return aiStatus === "queued" || aiStatus === "processing";
}

export function isSyncJobActive(job) {
  if (!job) return false;
  return job.status === "running" || isAiStatusActive(job.aiStatus);
}

export function getAiStatusMeta(job) {
  if (!job) {
    return { label: "Not Synced Yet", tone: "new" };
  }
  if (job.aiStatus && AI_STATUS_META[job.aiStatus]) {
    return AI_STATUS_META[job.aiStatus];
  }
  if (job.status === "running" || job.status === "pending") {
    return AI_STATUS_META.queued;
  }
  if (job.status === "failed") {
    return AI_STATUS_META.failed;
  }
  return { label: "Not Synced Yet", tone: "new" };
}

export function computePercent(done, total) {
  const safeTotal = Number(total || 0);
  const safeDone = Number(done || 0);
  if (safeTotal <= 0) return 0;
  return Math.min(100, Math.round((safeDone / safeTotal) * 100));
}
