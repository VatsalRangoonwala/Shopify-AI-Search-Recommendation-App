import { useState } from "react";
import {
  Banner,
  BlockStack,
  Button,
  Card,
  Checkbox,
  InlineGrid,
  RadioButton,
  Text,
  TextField,
} from "@shopify/polaris";
import {
  normalizeRecommendWeights,
  normalizeStoreType,
  STORE_BEHAVIOR_PRESETS,
  validateRecommendWeights,
} from "../../utils/personalizationConfig.js";

export function buildPersonalizationPayload({
  storeType,
  excludePurchased,
  useCustomWeights,
  weights,
}) {
  return {
    storeType: normalizeStoreType(storeType),
    excludePurchased: Boolean(excludePurchased),
    recommendWeights: useCustomWeights
      ? {
          view: Number(weights?.view),
          cart: Number(weights?.cart),
          purchase: Number(weights?.purchase),
        }
      : null,
  };
}

export async function savePersonalizationConfig(payload) {
  if (payload.recommendWeights) {
    const validationError = validateRecommendWeights(payload.recommendWeights);
    if (validationError) {
      throw new Error(validationError);
    }
  }

  const response = await fetch("/api/admin/personalization", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.success) {
    throw new Error(
      data.error || `Failed to save personalization settings (HTTP ${response.status})`,
    );
  }

  return data;
}

export default function RecommendationBehaviorCard({
  initialConfig,
  showSaveButton = true,
  onPayloadChange,
}) {
  const initialStoreType = normalizeStoreType(initialConfig?.storeType);
  const initialPreset = STORE_BEHAVIOR_PRESETS[initialStoreType];

  const [storeType, setStoreType] = useState(initialStoreType);
  const [excludePurchased, setExcludePurchased] = useState(
    typeof initialConfig?.excludePurchased === "boolean"
      ? initialConfig.excludePurchased
      : initialPreset.excludePurchased,
  );
  const [useCustomWeights, setUseCustomWeights] = useState(
    Boolean(initialConfig?.recommendWeights),
  );
  const [weights, setWeights] = useState(() => {
    const resolved = normalizeRecommendWeights(
      initialConfig?.recommendWeights,
      initialStoreType,
    );
    return {
      cart: String(resolved.cart),
      view: String(resolved.view),
      purchase: String(resolved.purchase),
    };
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [savedBanner, setSavedBanner] = useState(false);

  const emitChange = (next) => {
    if (onPayloadChange) {
      onPayloadChange(buildPersonalizationPayload(next));
    }
  };

  const handleStoreTypeChange = (nextType) => {
    const normalized = normalizeStoreType(nextType);
    const preset = STORE_BEHAVIOR_PRESETS[normalized];
    const nextWeights = {
      cart: String(preset.weights.cart),
      view: String(preset.weights.view),
      purchase: String(preset.weights.purchase),
    };

    setStoreType(normalized);
    setExcludePurchased(preset.excludePurchased);
    if (!useCustomWeights) {
      setWeights(nextWeights);
    }
    setSavedBanner(false);
    setError(null);

    emitChange({
      storeType: normalized,
      excludePurchased: preset.excludePurchased,
      useCustomWeights,
      weights: useCustomWeights ? weights : nextWeights,
    });
  };

  const handleExcludeChange = (checked) => {
    setExcludePurchased(checked);
    setSavedBanner(false);
    emitChange({
      storeType,
      excludePurchased: checked,
      useCustomWeights,
      weights,
    });
  };

  const handleCustomWeightsToggle = (checked) => {
    setUseCustomWeights(checked);
    const nextWeights = checked
      ? weights
      : {
          cart: String(STORE_BEHAVIOR_PRESETS[storeType].weights.cart),
          view: String(STORE_BEHAVIOR_PRESETS[storeType].weights.view),
          purchase: String(STORE_BEHAVIOR_PRESETS[storeType].weights.purchase),
        };
    if (!checked) {
      setWeights(nextWeights);
    }
    setSavedBanner(false);
    setError(null);
    emitChange({
      storeType,
      excludePurchased,
      useCustomWeights: checked,
      weights: nextWeights,
    });
  };

  const handleWeightFieldChange = (field, value) => {
    const nextWeights = { ...weights, [field]: value };
    setWeights(nextWeights);
    setSavedBanner(false);
    setError(null);
    emitChange({
      storeType,
      excludePurchased,
      useCustomWeights,
      weights: nextWeights,
    });
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setError(null);
      setSavedBanner(false);

      const rawWeights = useCustomWeights
        ? {
            view: Number(weights.view),
            cart: Number(weights.cart),
            purchase: Number(weights.purchase),
          }
        : null;

      if (rawWeights) {
        const validationError = validateRecommendWeights(rawWeights);
        if (validationError) {
          throw new Error(validationError);
        }
      }

      await savePersonalizationConfig({
        storeType,
        excludePurchased,
        recommendWeights: rawWeights,
      });
      setSavedBanner(true);
    } catch (err) {
      setError(err?.message || "Failed to save recommendation behavior");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <BlockStack gap="400">
        <BlockStack gap="100">
          <Text variant="headingSm" as="h3">
            Recommendation Behavior &amp; Intent Weights
          </Text>
          <Text variant="bodySm" as="p" tone="subdued">
            Choose how the recommendation engine balances active browsing versus
            past purchases for your store catalog.
          </Text>
        </BlockStack>

        {error && (
          <Banner tone="critical" onDismiss={() => setError(null)}>
            <p>{error}</p>
          </Banner>
        )}

        {savedBanner && (
          <Banner tone="success" onDismiss={() => setSavedBanner(false)}>
            <p>Recommendation behavior settings saved.</p>
          </Banner>
        )}

        <BlockStack gap="200">
          <RadioButton
            label={STORE_BEHAVIOR_PRESETS.standard.label}
            helpText={`${STORE_BEHAVIOR_PRESETS.standard.description} (Cart 3.0×, View 2.0×, Purchase 1.0×)`}
            checked={storeType === "standard"}
            id="store-behavior-standard"
            name="storeBehaviorType"
            onChange={() => handleStoreTypeChange("standard")}
          />
          <RadioButton
            label={STORE_BEHAVIOR_PRESETS.replenishment.label}
            helpText={`${STORE_BEHAVIOR_PRESETS.replenishment.description} (Purchase 3.0×, Cart 3.0×, View 1.5×)`}
            checked={storeType === "replenishment"}
            id="store-behavior-replenishment"
            name="storeBehaviorType"
            onChange={() => handleStoreTypeChange("replenishment")}
          />
        </BlockStack>

        <Checkbox
          label="Exclude already-purchased products from recommendations"
          helpText="Recommended for apparel, electronics, and home stores. Disable for consumables and repeat-purchase catalogs."
          checked={excludePurchased}
          onChange={handleExcludeChange}
        />

        <Checkbox
          label="Customize intent weights"
          helpText="Override the preset weights (must be greater than 0)."
          checked={useCustomWeights}
          onChange={handleCustomWeightsToggle}
        />

        {useCustomWeights && (
          <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
            <TextField
              label="Add to Cart weight"
              type="number"
              min={0.1}
              step={0.5}
              value={weights.cart}
              onChange={(value) => handleWeightFieldChange("cart", value)}
              autoComplete="off"
            />
            <TextField
              label="View weight"
              type="number"
              min={0.1}
              step={0.5}
              value={weights.view}
              onChange={(value) => handleWeightFieldChange("view", value)}
              autoComplete="off"
            />
            <TextField
              label="Purchase weight"
              type="number"
              min={0.1}
              step={0.5}
              value={weights.purchase}
              onChange={(value) => handleWeightFieldChange("purchase", value)}
              autoComplete="off"
            />
          </InlineGrid>
        )}

        {showSaveButton && (
          <div>
            <Button variant="primary" loading={saving} onClick={handleSave}>
              Save Recommendation Behavior
            </Button>
          </div>
        )}
      </BlockStack>
    </Card>
  );
}
