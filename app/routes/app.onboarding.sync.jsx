import React, { useState, useEffect, useRef } from "react";
import { useNavigate } from "react-router";
import {
  Card,
  Text,
  BlockStack,
  Button,
  ProgressBar,
  Banner,
} from "@shopify/polaris";
import OnboardingLayout from "../components/onboarding/OnboardingLayout";

import { requireOnboarding } from "../utils/onboarding-guard.js";

export const loader = async ({ request }) => {
  await requireOnboarding(request);
  return null;
};

const Sync = () => {
  const navigate = useNavigate();

  const [syncing, setSyncing] = useState(false);
  const [synced, setSynced] = useState(0);
  const [total, setTotal] = useState(0);
  const [jobId, setJobId] = useState(null);
  const [error, setError] = useState(null);
  const [jobStatus, setJobStatus] = useState(null);

  const intervalRef = useRef(null);

  const progress = total ? Math.round((synced / total) * 100) : 0;
  const isComplete =
    !error && jobStatus === "completed" && total > 0 && synced >= total;

  const startSync = async () => {
    setSyncing(true);
    setError(null);
    setSynced(0);
    setTotal(0);
    setJobStatus("running");

    try {
      const res = await fetch("/api/sync", {
        method: "POST",
        headers: {
          "ngrok-skip-browser-warning": "true",
        },
      });

      const data = await res.json();

      if (!res.ok || data.success === false) {
        setSyncing(false);
        setJobStatus("failed");
        setError(
          data.error || "Onboarding failed: unable to initialize AI engine.",
        );
        return;
      }

      setJobId(data.jobId);
    } catch (err) {
      setSyncing(false);
      setJobStatus("failed");
      setError(err?.message || "Failed to start sync. Please try again.");
    }
  };

  useEffect(() => {
    if (!jobId) return;

    intervalRef.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/sync-status?jobId=${jobId}`);
        if (!res.ok) return;
        const job = await res.json();

        if (!job) return;

        setTotal(job.totalProducts || 0);
        setSynced(job.processed || 0);
        setJobStatus(job.status);

        if (job.status === "failed") {
          clearInterval(intervalRef.current);
          setSyncing(false);
          setError(
            job.error ||
              "Onboarding failed: AI catalog synchronization failed.",
          );
        } else if (job.status === "completed") {
          clearInterval(intervalRef.current);
          setSyncing(false);
        }
      } catch (err) {
        console.error("Polling error:", err);
      }
    }, 2000); // every 2 sec

    return () => clearInterval(intervalRef.current);
  }, [jobId]);

  return (
    <OnboardingLayout currentStep={3}>
      <Card>
        <BlockStack gap="500">
          <BlockStack gap="200">
            <Text variant="headingXl" as="h2">
              Sync Your Products
            </Text>
            <Text variant="bodyMd" tone="subdued">
              We'll import your product catalog to power AI search and
              recommendations.
            </Text>
          </BlockStack>

          {error && (
            <BlockStack gap="400">
              <Banner title="Onboarding Failed" tone="critical">
                <p>{error}</p>
              </Banner>
              <Button variant="primary" onClick={startSync} loading={syncing}>
                Try Again
              </Button>
            </BlockStack>
          )}

          {!isComplete && !error && (
            <Button
              variant="primary"
              onClick={startSync}
              loading={syncing} // This adds the spinner
              disabled={syncing} // This prevents double-clicks
            >
              {syncing ? "Syncing products..." : "Start Sync"}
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

          {isComplete && (
            <BlockStack gap="400">
              <Banner title="Sync complete!" tone="success">
                All {total.toLocaleString()} products have been synced
                successfully.
              </Banner>
              <Button
                variant="primary"
                onClick={() => navigate("/app/onboarding/filters")}
              >
                Continue
              </Button>
            </BlockStack>
          )}
        </BlockStack>
      </Card>
    </OnboardingLayout>
  );
};

export default Sync;
