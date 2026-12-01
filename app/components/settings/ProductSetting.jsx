import React, { useState, useEffect, useRef } from "react";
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

const ProductSetting = () => {
  const [syncing, setSyncing] = useState(false);
  const [job, setJob] = useState(null);
  const [jobId, setJobId] = useState(null);
  const [error, setError] = useState(null);

  const intervalRef = useRef(null);

  const total = Number(job?.totalProducts || 0);
  const aiTotal = Number(job?.aiTotalProducts || 0) || total;
  const synced = Number(job?.processed || 0);
  const aiSynced = Number(job?.aiSyncedProducts || 0);
  const progress = computePercent(synced, total);
  const aiProgress = computePercent(aiSynced, aiTotal);

  const isDbComplete =
    !error && job?.status === "completed" && (total === 0 || synced >= total);
  const aiActive = isAiStatusActive(job?.aiStatus);

  const startSync = async () => {
    setSyncing(true);
    setError(null);
    setJob(null);
    setJobId(null);

    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: {
          "ngrok-skip-browser-warning": "true",
        },
      });

      const data = await res.json();
      if (!res.ok || data?.success === false || !data?.jobId) {
        setSyncing(false);
        setError(data?.error || "Failed to start product sync.");
        return;
      }

      setJob({
        id: data.jobId,
        status: "running",
        aiStatus: "queued",
        totalProducts: 0,
        processed: 0,
        aiSyncedProducts: 0,
        aiTotalAiBatches: 0,
        aiCompletedBatches: 0,
        aiFailedBatches: 0,
        aiError: null,
      });
      setJobId(data.jobId);
    } catch (err) {
      setSyncing(false);
      setError(err?.message || "Failed to start product sync.");
    }
  };

  useEffect(() => {
    if (!jobId) return;

    intervalRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/sync-status?jobId=${jobId}`);
        if (!res.ok) return;
        const nextJob = await res.json();

        if (!nextJob) return;

        setJob(nextJob);

        if (nextJob.status === "failed") {
          clearInterval(intervalRef.current);
          setSyncing(false);
          setError(nextJob.error || "Product synchronization failed.");
          return;
        }

        if (!isSyncJobActive(nextJob)) {
          clearInterval(intervalRef.current);
          setSyncing(false);
        }
      } catch (err) {
        console.error("Polling error:", err);
      }
    }, 2000);

    return () => clearInterval(intervalRef.current);
  }, [jobId]);

  const aiBadge = getAiStatusMeta(job);

  return (
    <Card>
      <BlockStack gap="500">
        <BlockStack gap="200">
          <Text variant="headingXl" as="h2">
            Sync Products Manually
          </Text>
          <Text variant="bodyMd" tone="subdued">
            Manually sync products to keep your AI search and recommendations up
            to date.
          </Text>
        </BlockStack>

        {error && (
          <Banner title="Sync failed" tone="critical">
            <p>{error}</p>
          </Banner>
        )}

        {!isDbComplete && (
          <Button
            variant="primary"
            onClick={startSync}
            loading={syncing}
            disabled={syncing}
          >
            {syncing ? "Syncing products..." : "Sync again"}
          </Button>
        )}

        {syncing && !error && (
          <BlockStack gap="300">
            <ProgressBar progress={progress} size="small" />
            <Text variant="bodySm" tone="subdued">
              {synced.toLocaleString()} / {total.toLocaleString()} products
              synced
            </Text>
          </BlockStack>
        )}

        {isDbComplete && (
          <BlockStack gap="400">
            <Banner title="Sync complete!" tone="success">
              All {total.toLocaleString()} products have been synced
              successfully.
            </Banner>
          </BlockStack>
        )}

        {job && (
          <BlockStack gap="200">
            <InlineStack align="space-between" blockAlign="center" wrap>
              <Text variant="bodyMd" as="span">
                AI Indexing Status
              </Text>
              <Badge tone={aiBadge.tone}>{aiBadge.label}</Badge>
            </InlineStack>

            <Text variant="bodySm" tone="subdued">
              AI indexed: {aiSynced.toLocaleString()} /{" "}
              {aiTotal.toLocaleString()} products
              {Number(job.aiTotalAiBatches || 0) > 0
                ? ` (${Number(job.aiCompletedBatches || 0)}/${Number(job.aiTotalAiBatches || 0)} batches)`
                : ""}
            </Text>

            {aiActive && (
              <ProgressBar progress={aiProgress} size="small" />
            )}

            {(job.aiStatus === "failed" ||
              job.aiStatus === "partial_failure") && (
              <Banner
                tone={job.aiStatus === "failed" ? "critical" : "warning"}
                title={
                  job.aiStatus === "failed"
                    ? "AI indexing failed"
                    : "AI indexing partially failed"
                }
              >
                <p>
                  {job.aiError ||
                    "Some products could not be indexed in the AI engine."}
                </p>
              </Banner>
            )}
          </BlockStack>
        )}
      </BlockStack>
    </Card>
  );
};

export default ProductSetting;
