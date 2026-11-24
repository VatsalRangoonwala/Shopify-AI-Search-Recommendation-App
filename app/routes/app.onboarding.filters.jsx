import React, { useState } from "react";
import { useNavigate, useLoaderData } from "react-router";
import {
  Card,
  Text,
  BlockStack,
  Button,
  Checkbox,
  InlineStack,
  Divider,
  Box,
  Banner,
} from "@shopify/polaris";
import OnboardingLayout from "../components/onboarding/OnboardingLayout";
import { requireOnboarding } from "../utils/onboarding-guard.js";
import prisma from "../db.server.js";

export const loader = async ({ request }) => {
  const { store } = await requireOnboarding(request);

  const filters = await prisma.filter.findMany({
    where: { storeId: store.id },
    orderBy: [{ label: "asc" }],
  });

  return { filters };
};

const Filters = () => {
  const navigate = useNavigate();
  const loaderData = useLoaderData();

  const [filters, setFilters] = useState(() =>
    (loaderData?.filters || []).map((f) => ({
      id: f.id,
      label: f.label,
      description: `${f.source} - ${f.sourceField || ""}`,
      checked: f.status === "selected",
      enabled: f.status !== "disabled",
    })),
  );
  const [loading, setLoading] = useState(false);
  const [syncLoader, setSyncLoader] = useState(false);
  const [error, setError] = useState(null);

  // 🔹 Step 1 + 2 combined
  const handleSyncFilters = async () => {
    try {
      setError(null);
      setSyncLoader(true);

      // 1️⃣ Trigger background sync
      const syncRes = await fetch("/api/onboarding/filters");
      if (!syncRes.ok) {
        console.warn("Filters sync triggered with non-200 status");
      }

      // 2️⃣ Fetch updated filters
      const res = await fetch("/api/admin/filters");
      if (!res.ok) {
        throw new Error(`Failed to fetch filters (HTTP ${res.status})`);
      }
      const data = await res.json();

      // 3️⃣ Map API response to UI format
      const formattedFilters = (data.filters || []).map((f) => ({
        id: f.id,
        label: f.label,
        description: `${f.source} - ${f.sourceField || ""}`,
        checked: f.status === "selected",
        enabled: f.status !== "disabled",
      }));

      setFilters(formattedFilters);
    } catch (err) {
      console.error("Sync error:", err);
      setError(err.message || "Failed to sync filters. Please try again.");
    } finally {
      setSyncLoader(false);
    }
  };

  const toggleFilter = (id) => {
    setFilters((prev) =>
      prev.map((f) => (f.id === id ? { ...f, checked: !f.checked } : f)),
    );
  };

  const handleContinue = async () => {
    try {
      setError(null);
      setLoading(true);

      // get selected filter IDs
      const selectedFilters = filters.filter((f) => f.checked).map((f) => f.id);

      if (selectedFilters.length === 0) {
        setError("Please select at least one filter before continuing.");
        setLoading(false);
        return;
      }

      const res = await fetch("/api/admin/filters", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ filterIds: selectedFilters }),
      });

      const data = await res.json().catch(() => ({}));

      if (!res.ok || !data.success) {
        throw new Error(
          data.error || `Failed to save filters (HTTP ${res.status})`,
        );
      }

      navigate("/app/onboarding/sorting");
    } catch (err) {
      console.error("Error saving filters:", err);
      setError(
        err.message ||
          "Something went wrong while saving filters. Please try again.",
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <OnboardingLayout currentStep={4}>
      <Card>
        <BlockStack gap="500">
          <BlockStack gap="200">
            <Text variant="headingXl" as="h2">
              Configure Filters
            </Text>
            <Text variant="bodyMd" as="p" tone="subdued">
              Choose which filters to enable for your storefront search
              experience.
            </Text>
          </BlockStack>

          {error && (
            <Banner
              tone="critical"
              title="Filter Configuration Failed"
              onDismiss={() => setError(null)}
            >
              <p>{error}</p>
            </Banner>
          )}

          <Divider />

          {/* 🔹 New Button */}
          <Button
            variant="primary"
            loading={syncLoader}
            onClick={handleSyncFilters}
          >
            Sync Filters
          </Button>

          <BlockStack gap="400">
            {filters.map((filter) => (
              <Box key={filter.id} padding="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Checkbox
                    label={filter.label}
                    helpText={filter.description}
                    checked={filter.checked}
                    // disabled={!filter.enabled}
                    onChange={() => toggleFilter(filter.id)}
                  />
                </InlineStack>
              </Box>
            ))}
          </BlockStack>

          <Box paddingBlockStart="200">
            <InlineStack gap="300">
              <Button
                variant="primary"
                loading={loading}
                onClick={handleContinue}
              >
                Continue
              </Button>
              {error && (
                <Button onClick={handleContinue} loading={loading}>
                  Try Again
                </Button>
              )}
            </InlineStack>
          </Box>
        </BlockStack>
      </Card>
    </OnboardingLayout>
  );
};

export default Filters;
