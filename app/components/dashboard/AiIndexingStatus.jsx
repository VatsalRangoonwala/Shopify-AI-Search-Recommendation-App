import { useCallback, useEffect, useState } from "react";
import {
  Badge,
  Banner,
  BlockStack,
  Button,
  Card,
  InlineStack,
  ProgressBar,
  Text,
} from "@shopify/polaris";
import {
  computePercent,
  getAiStatusMeta,
  isAiStatusActive,
  isSyncJobActive,
} from "../../utils/syncStatus.js";

const POLL_INTERVAL_MS = 3000;

const AiIndexingStatus = ({ initialStatus }) => {
  const [syncStatus, setSyncStatus] = useState(initialStatus ?? null);
  const [refreshing, setRefreshing] = useState(false);
  const [resyncing, setResyncing] = useState(false);
  const [actionError, setActionError] = useState(null);

  useEffect(() => {
    setSyncStatus(initialStatus ?? null);
  }, [initialStatus]);

  const active = isSyncJobActive(syncStatus);
  const jobId = syncStatus?.id;

  const fetchStatus = useCallback(async (targetJobId) => {
    const query = targetJobId
      ? `?jobId=${encodeURIComponent(targetJobId)}`
      : "";
    const res = await fetch(`/api/sync-status${query}`);
    if (!res.ok) {
      throw new Error(`Failed to fetch sync status (${res.status})`);
    }
    const data = await res.json();
    if (data) {
      setSyncStatus(data);
    }
  }, []);

  useEffect(() => {
    if (!active || !jobId) return;

    const timer = setInterval(() => {
      fetchStatus(jobId).catch((err) => {
        console.error("Dashboard AI sync status poll error:", err);
      });
    }, POLL_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [active, jobId, fetchStatus]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setActionError(null);
    try {
      await fetchStatus(jobId);
    } catch (err) {
      setActionError(err?.message || "Unable to refresh sync status.");
    } finally {
      setRefreshing(false);
    }
  };

  const handleResync = async () => {
    setResyncing(true);
    setActionError(null);
    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: {
          "ngrok-skip-browser-warning": "true",
        },
      });
      const data = await res.json();
      if (!res.ok || data?.success === false || !data?.jobId) {
        throw new Error(data?.error || "Failed to start catalog resync.");
      }
      setSyncStatus({
        id: data.jobId,
        status: "running",
        aiStatus: "queued",
        totalProducts: 0,
        processed: 0,
        failedProducts: 0,
        aiTotalProducts: 0,
        aiSyncedProducts: 0,
        aiTotalAiBatches: 0,
        aiCompletedBatches: 0,
        aiFailedBatches: 0,
        aiDispatchFailedBatches: 0,
        aiSkippedDeleted: 0,
        aiSyncIds: [],
        aiError: null,
        error: null,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      setActionError(err?.message || "Failed to start catalog resync.");
    } finally {
      setResyncing(false);
    }
  };

  const badge = getAiStatusMeta(syncStatus);
  const totalProducts = Number(syncStatus?.totalProducts ?? 0);
  const aiTotalProducts =
    Number(syncStatus?.aiTotalProducts || 0) || totalProducts;
  const dbProcessed = Number(syncStatus?.processed ?? 0);
  const aiSynced = Number(syncStatus?.aiSyncedProducts ?? 0);
  const aiTotalBatches = Number(syncStatus?.aiTotalAiBatches ?? 0);
  const aiCompletedBatches = Number(syncStatus?.aiCompletedBatches ?? 0);
  const aiFailedBatches = Number(syncStatus?.aiFailedBatches ?? 0);
  const aiSkippedDeleted = Number(syncStatus?.aiSkippedDeleted ?? 0);
  const aiSyncIds = Array.isArray(syncStatus?.aiSyncIds)
    ? syncStatus.aiSyncIds
    : [];

  const aiProgress = computePercent(aiSynced, aiTotalProducts);
  const dbProgress = computePercent(dbProcessed, totalProducts);
  const showAiErrorBanner =
    syncStatus?.aiStatus === "failed" ||
    syncStatus?.aiStatus === "partial_failure";
  const showDbErrorBanner = syncStatus?.status === "failed" && syncStatus?.error;
  const formattedCreatedAt = syncStatus?.createdAt
    ? new Date(syncStatus.createdAt).toLocaleString()
    : null;

  return (
    <Card>
      <BlockStack gap="400">
        <InlineStack align="space-between" blockAlign="center" wrap>
          <InlineStack gap="300" blockAlign="center">
            <Text variant="headingMd" as="h2">
              AI Search & Vector Indexing
            </Text>
            <Badge tone={badge.tone}>{badge.label}</Badge>
          </InlineStack>

          <InlineStack gap="200">
            {active && (
              <Button
                onClick={handleRefresh}
                loading={refreshing}
                disabled={refreshing || resyncing}
              >
                Refresh Status
              </Button>
            )}
            <Button
              variant="primary"
              onClick={handleResync}
              loading={resyncing}
              disabled={resyncing || active}
            >
              Resync Catalog
            </Button>
          </InlineStack>
        </InlineStack>

        {actionError && (
          <Banner
            tone="critical"
            title="Sync action failed"
            onDismiss={() => setActionError(null)}
          >
            <p>{actionError}</p>
          </Banner>
        )}

        {!syncStatus ? (
          <Text variant="bodyMd" as="p" tone="subdued">
            No catalog sync has been run yet. Click Resync Catalog to import
            products and index them for AI search and recommendations.
          </Text>
        ) : (
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="center" wrap>
              <Text variant="bodyMd" as="p">
                Store DB synced:{" "}
                <strong>
                  {dbProcessed.toLocaleString()} /{" "}
                  {totalProducts.toLocaleString()}
                </strong>
              </Text>
              <Text variant="bodyMd" as="p">
                AI Search &amp; Vector Index synced:{" "}
                <strong>
                  {aiSynced.toLocaleString()} /{" "}
                  {aiTotalProducts.toLocaleString()}
                </strong>
              </Text>
            </InlineStack>

            {active && (
              <BlockStack gap="200">
                <ProgressBar
                  progress={
                    isAiStatusActive(syncStatus.aiStatus)
                      ? aiProgress
                      : dbProgress
                  }
                  size="small"
                />
                <Text variant="bodySm" as="p" tone="subdued">
                  {syncStatus.status === "running"
                    ? `Syncing store catalog (${dbProgress}%)...`
                    : `AI indexing in progress (${aiProgress}%)...`}
                </Text>
              </BlockStack>
            )}

            <InlineStack gap="400" wrap>
              {aiTotalBatches > 0 && (
                <Text variant="bodySm" as="span" tone="subdued">
                  AI batches completed:{" "}
                  {aiCompletedBatches.toLocaleString()} /{" "}
                  {aiTotalBatches.toLocaleString()}
                </Text>
              )}
              {aiFailedBatches > 0 && (
                <Text variant="bodySm" as="span" tone="critical">
                  Failed batches: {aiFailedBatches.toLocaleString()}
                </Text>
              )}
              {aiSkippedDeleted > 0 && (
                <Text variant="bodySm" as="span" tone="subdued">
                  Deleted skipped (tombstone):{" "}
                  {aiSkippedDeleted.toLocaleString()}
                </Text>
              )}
              {formattedCreatedAt && (
                <Text variant="bodySm" as="span" tone="subdued">
                  Last sync: {formattedCreatedAt}
                </Text>
              )}
            </InlineStack>

            {aiSyncIds.length > 0 && (
              <Text variant="bodySm" as="p" tone="subdued">
                Sync IDs: {aiSyncIds.join(", ")}
              </Text>
            )}

            {showDbErrorBanner && (
              <Banner tone="critical" title="Store catalog sync failed">
                <p>{syncStatus.error}</p>
              </Banner>
            )}

            {showAiErrorBanner && (
              <Banner
                tone={
                  syncStatus.aiStatus === "failed" ? "critical" : "warning"
                }
                title={
                  syncStatus.aiStatus === "failed"
                    ? "AI indexing failed"
                    : "AI indexing completed with partial failures"
                }
              >
                <p>
                  {syncStatus.aiError ||
                    "Some products could not be indexed. Please run Resync Catalog."}
                </p>
              </Banner>
            )}
          </BlockStack>
        )}
      </BlockStack>
    </Card>
  );
};

export default AiIndexingStatus;
