import prisma from "../db.server.js";
import { getAiStoreStats, getAiSyncStatus } from "./ai.service.js";

const TERMINAL_AI_STATUSES = new Set([
  "completed",
  "partial_failure",
  "failed",
  "skipped",
]);

async function fetchStoreStatsSafely(shop) {
  if (!process.env.AI_BASE_URL) return null;
  try {
    return await getAiStoreStats(shop);
  } catch (err) {
    console.error(`Failed to fetch AI store stats for ${shop}:`, err);
    return null;
  }
}

/**
 * Resolves live AI indexing progress for a SyncJob by polling `GET /sync/{store_id}/status/{sync_id}`
 * across `aiSyncIds` while active, persisting final counts/status once terminal, and falling back
 * to `GET /sync/{store_id}/stats` only for legacy pre-migration jobs or stores with no SyncJob.
 */
export async function resolveSyncJobStatus(shop, job) {
  if (!job) {
    const stats = await fetchStoreStatsSafely(shop);
    const count = Number(stats?.product_count || 0);
    if (count <= 0) return null;

    return {
      id: null,
      status: "completed",
      totalProducts: count,
      processed: count,
      aiStatus: "completed",
      aiSyncedProducts: count,
      aiTotalAiBatches: 0,
      aiCompletedBatches: 0,
      aiFailedBatches: 0,
      aiSkippedDeleted: 0,
      aiSyncIds: [],
      aiError: null,
      error: null,
      createdAt: null,
    };
  }

  if (job.aiStatus && TERMINAL_AI_STATUSES.has(job.aiStatus)) {
    return job;
  }

  const syncIds = Array.isArray(job.aiSyncIds) ? job.aiSyncIds : [];
  const dispatchFailedBatches = Number(job.aiDispatchFailedBatches || 0);
  if (syncIds.length === 0) {
    if (
      job.aiDispatchDone &&
      (job.aiTotalBatches || 0) > 0 &&
      dispatchFailedBatches >= job.aiTotalBatches
    ) {
      return prisma.syncJob.update({
        where: { id: job.id },
        data: {
          aiStatus: "failed",
          aiError:
            job.aiError || "All AI indexing batches failed to dispatch.",
        },
      });
    }

    const isLegacyUntrackedJob =
      !job.aiDispatchDone &&
      (job.aiTotalBatches || 0) === 0 &&
      job.status !== "running" &&
      job.status !== "pending";

    if (isLegacyUntrackedJob) {
      if (!process.env.AI_BASE_URL) {
        return { ...job, aiStatus: "skipped" };
      }
      if (job.status === "failed") {
        return { ...job, aiStatus: null };
      }

      const stats = await fetchStoreStatsSafely(shop);
      const count = Number(stats?.product_count || 0);
      if (count <= 0) {
        return {
          ...job,
          aiSyncedProducts: 0,
          aiStatus: null,
        };
      }

      const hasMissing = job.totalProducts > 0 && count < job.totalProducts;
      return {
        ...job,
        aiSyncedProducts: count,
        aiStatus: hasMissing ? "partial_failure" : "completed",
        ...(hasMissing
          ? {
              aiError: `${count.toLocaleString()} of ${job.totalProducts.toLocaleString()} products found in the AI index. Run Resync Catalog to index any missing products.`,
            }
          : {}),
      };
    }

    return {
      ...job,
      aiStatus: job.aiStatus || "queued",
    };
  }

  if (!process.env.AI_BASE_URL) {
    return {
      ...job,
      aiStatus: job.aiStatus || "skipped",
    };
  }

  const results = await Promise.allSettled(
    syncIds.map((id) => getAiSyncStatus(shop, id)),
  );

  let syncedProducts = 0;
  let totalAiBatches = 0;
  let completedBatches = 0;
  let failedBatches = 0;
  let skippedDeleted = 0;
  let firstError = job.aiError || null;
  let hasActiveChunk = false;
  let hasFailedChunk = false;
  let hasPartialChunk = false;
  let hasUnresolvedFetch = false;

  for (const result of results) {
    if (result.status === "fulfilled" && result.value) {
      const data = result.value;
      syncedProducts += Number(data.synced_products || 0);
      totalAiBatches += Number(data.total_batches || 0);
      completedBatches += Number(data.completed_batches || 0);
      failedBatches += Number(data.failed_batches || 0);
      skippedDeleted += Number(data.skipped_deleted || 0);

      if (!firstError && data.last_error) {
        firstError = data.last_error;
      }

      if (data.status === "queued" || data.status === "processing") {
        hasActiveChunk = true;
      } else if (data.status === "failed") {
        hasFailedChunk = true;
      } else if (data.status === "partial_failure") {
        hasPartialChunk = true;
      }
    } else {
      hasUnresolvedFetch = true;
      if (result.status === "rejected" && !firstError && result.reason?.message) {
        firstError = result.reason.message;
      }
    }
  }

  const allDispatched =
    Boolean(job.aiDispatchDone) &&
    syncIds.length + dispatchFailedBatches >= (job.aiTotalBatches || 0);

  if (!allDispatched || hasActiveChunk || hasUnresolvedFetch) {
    return {
      ...job,
      aiStatus: "processing",
      aiSyncedProducts: syncedProducts,
      aiTotalAiBatches: totalAiBatches,
      aiCompletedBatches: completedBatches,
      aiFailedBatches: failedBatches,
      aiSkippedDeleted: skippedDeleted,
      aiError: firstError,
    };
  }

  const hasFailures =
    failedBatches > 0 ||
    dispatchFailedBatches > 0 ||
    hasFailedChunk ||
    hasPartialChunk;
  const resolvedError =
    firstError ||
    (dispatchFailedBatches > 0
      ? `${dispatchFailedBatches} AI indexing batch(es) failed to dispatch.`
      : null);
  const finalAiStatus = hasFailures
    ? syncedProducts === 0
      ? "failed"
      : "partial_failure"
    : "completed";

  return prisma.syncJob.update({
    where: { id: job.id },
    data: {
      aiStatus: finalAiStatus,
      aiError: resolvedError,
      aiSyncedProducts: syncedProducts,
      aiTotalAiBatches: totalAiBatches,
      aiCompletedBatches: completedBatches,
      aiFailedBatches: failedBatches,
      aiSkippedDeleted: skippedDeleted,
    },
  });
}
