import React from "react";
import { BlockStack, Card, Text, InlineStack, ProgressBar, Badge } from "@shopify/polaris";

const WEIGHTS = [
  {
    label: "Add to Cart",
    weight: 3.0,
    pct: 100,
    tone: "success",
    badge: "Strongest active intent",
    desc: "High active consideration signal leading recommendations",
  },
  {
    label: "View",
    weight: 2.0,
    pct: 67,
    tone: "info",
    badge: "Active browsing",
    desc: "Recent browsing intent weighted ahead of past orders",
  },
  {
    label: "Purchase",
    weight: 1.0,
    pct: 33,
    tone: "warning",
    badge: "Fulfilled intent",
    desc: "Default retail weight (customizable for replenishment stores)",
  },
];

const WeightModel = () => (
  <Card>
    <BlockStack gap="400">
      <BlockStack gap="100">
        <Text variant="headingSm" as="h3">
          User Interactions: The Engine of Personalization
        </Text>
        <Text variant="bodySm" as="p" tone="subdued">
          The AI learns customer preferences by analyzing behavior using a
          weighted model. As more interactions are tracked, the{" "}
          <Text as="span" fontWeight="semibold">
            User Interest Vector
          </Text>{" "}
          evolves to reflect individual preferences more accurately.
        </Text>
      </BlockStack>

      {WEIGHTS.map((item) => (
        <BlockStack key={item.label} gap="150">
          <InlineStack align="space-between" blockAlign="center">
            <InlineStack gap="200" blockAlign="center">
              <Text variant="bodyMd" as="span" fontWeight="semibold">
                {item.label}
              </Text>
              <Badge tone={item.tone}>{item.badge}</Badge>
            </InlineStack>
            <Text variant="bodyMd" as="span" fontWeight="semibold">
              {item.weight.toFixed(1)}×
            </Text>
          </InlineStack>
          <ProgressBar progress={item.pct} tone={item.tone} size="small" />
          <Text variant="bodySm" as="span" tone="subdued">
            {item.desc}
          </Text>
        </BlockStack>
      ))}
    </BlockStack>
  </Card>
);

export default WeightModel;