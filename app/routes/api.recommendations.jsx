import prisma from "../db.server.js";
import { aiRecommend, normalizeAiFilters } from "../services/ai.service.js";
import {
  hydrateProducts,
  PRODUCT_CARD_SELECT,
} from "../services/recommendation.service.js";
import { getUserBehavior } from "../services/personalization.service.js";
import { resolveStoreRecommendationParams } from "../utils/personalizationConfig.js";

export const action = async ({ request }) => {
  const body = await request.json();

  const { shop, sessionId, filters = {} } = body;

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

  // 🔥 Step 1: Extract behavior (ordered oldest -> newest)
  const behavior = await getUserBehavior(store.id, sessionId);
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

    return fallbackProducts(store.id);
  }

  // 🔥 Step 3: Hydrate
  const products = await hydrateProducts(store.id, aiResults);

  // 🔥 Step 4: Fallback if empty
  if (!products.length) {
    return fallbackProducts(store.id);
  }

  return products;
};

// 🔥 fallback logic
async function fallbackProducts(storeId) {
  return prisma.product.findMany({
    where: { storeId },
    orderBy: { createdAt: "desc" },
    take: 12,
    select: PRODUCT_CARD_SELECT,
  });
}
