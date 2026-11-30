import prisma from "../db.server.js";
import { aiRecommend, normalizeAiFilters } from "../services/ai.service.js";
import {
  hydrateProducts,
  PRODUCT_CARD_SELECT,
  resolveExplicitSorting,
  sortProductsByConfig,
} from "../services/recommendation.service.js";
import { getUserBehavior } from "../services/personalization.service.js";
import { resolveStoreRecommendationParams } from "../utils/personalizationConfig.js";

export const action = async ({ request }) => {
  const body = await request.json();

  const { shop, sessionId, filters = {}, sort } = body;

  const normalizeAi = normalizeAiFilters(filters);

  const store = await prisma.store.findUnique({
    where: { shop },
    select: {
      id: true,
      diversity: true,
      storeType: true,
      excludePurchased: true,
      recommendWeights: true,
    },
  });

  if (!store) return [];

  // 🔥 Step 1: Extract behavior (ordered oldest -> newest) & resolve explicit sort
  const [behavior, sortingConfig] = await Promise.all([
    getUserBehavior(store.id, sessionId),
    resolveExplicitSorting(store.id, sort),
  ]);
  const { weights, exclude_purchased, diversity_penalty } =
    resolveStoreRecommendationParams(store);

  let aiResults;

  try {
    // 🔥 Step 2: AI recommendation
    aiResults = await aiRecommend(
      shop,
      {
        viewed_ids: behavior.viewed.slice(-10),
        added_to_cart_ids: behavior.cart.slice(-10),
        purchased_ids: behavior.purchased.slice(-10),
        exclude_purchased,
        weights,
        filters: normalizeAi,
        limit: 12,
        diversity_penalty,
      },
      { signal: request.signal },
    );
  } catch (err) {
    console.error("AI recommend failed → fallback to DB", err);

    return fallbackProducts(store.id, sortingConfig);
  }

  // 🔥 Step 3: Hydrate
  const products = await hydrateProducts(store.id, aiResults);

  // 🔥 Step 4: Fallback if empty
  if (!products.length) {
    return fallbackProducts(store.id, sortingConfig);
  }

  return sortProductsByConfig(products, sortingConfig);
};

// 🔥 fallback logic
async function fallbackProducts(storeId, sortingConfig) {
  const orderBy = sortingConfig
    ? { [sortingConfig.field]: sortingConfig.order }
    : { createdAt: "desc" };

  return prisma.product.findMany({
    where: { storeId },
    orderBy,
    take: 12,
    select: PRODUCT_CARD_SELECT,
  });
}
