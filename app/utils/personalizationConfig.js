export const DEFAULT_DIVERSITY_PENALTY = 0.25;

export const STORE_BEHAVIOR_PRESETS = {
  standard: {
    label: "Standard Retail",
    description:
      "Prioritize active cart and browsing intent, and exclude items the customer has already purchased.",
    excludePurchased: true,
    weights: {
      cart: 3.0,
      view: 2.0,
      purchase: 1.0,
    },
  },
  replenishment: {
    label: "Replenishment / Consumables",
    description:
      "Boost repeat-purchase signals and keep previously purchased consumables eligible for recommendations.",
    excludePurchased: false,
    weights: {
      purchase: 3.0,
      cart: 3.0,
      view: 1.5,
    },
  },
};

export function normalizeStoreType(value) {
  return value === "replenishment" ? "replenishment" : "standard";
}

export function normalizeDiversity(value, fallback = DEFAULT_DIVERSITY_PENALTY) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(1, Math.max(0, parsed));
}

export function normalizeRecommendWeights(
  weights,
  storeType = "standard",
) {
  const preset = STORE_BEHAVIOR_PRESETS[normalizeStoreType(storeType)].weights;

  const pickPositive = (candidate, defaultValue) => {
    const parsed = Number(candidate);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : defaultValue;
  };

  return {
    view: pickPositive(weights?.view, preset.view),
    cart: pickPositive(weights?.cart, preset.cart),
    purchase: pickPositive(weights?.purchase, preset.purchase),
  };
}

export function validateRecommendWeights(weights) {
  if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
    return "weights must be an object with view, cart, and purchase values";
  }

  for (const key of ["view", "cart", "purchase"]) {
    const parsed = Number(weights[key]);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return `${key} weight must be a number greater than 0`;
    }
  }

  return null;
}

export function resolveStoreRecommendationParams(store) {
  const storeType = normalizeStoreType(store?.storeType);
  const preset = STORE_BEHAVIOR_PRESETS[storeType];

  const weights = store?.recommendWeights
    ? normalizeRecommendWeights(store.recommendWeights, storeType)
    : { ...preset.weights };

  const exclude_purchased =
    typeof store?.excludePurchased === "boolean"
      ? store.excludePurchased
      : preset.excludePurchased;

  const diversity_penalty = normalizeDiversity(
    store?.diversity,
    DEFAULT_DIVERSITY_PENALTY,
  );

  return {
    storeType,
    weights,
    exclude_purchased,
    diversity_penalty,
  };
}
