import prisma from "../db.server.js";
import { aiRecommend, normalizeAiFilters } from "../services/ai.service.js";
import {
  ACTIVE_PRODUCT_STATUS_FILTER,
  hydrateProducts,
  PRODUCT_CARD_SELECT,
  resolveExplicitSorting,
  sortProductsByConfig,
} from "../services/recommendation.service.js";
import { getUserBehavior } from "../services/personalization.service.js";
import { resolveStoreRecommendationParams } from "../utils/personalizationConfig.js";

export const action = async ({ request }) => {
  try {
    const body = await request.json();

    const { shop, sessionId, customerId, filters = {}, sort } = body || {};

    if (!shop || typeof shop !== "string" || !shop.trim()) {
      return Response.json([], { status: 400 });
    }

    const normalizedShop = shop.trim();
    const safeFilters =
      filters && typeof filters === "object" && !Array.isArray(filters)
        ? filters
        : {};
    const normalizeAi = normalizeAiFilters(safeFilters);

    const store = await prisma.store.findUnique({
      where: { shop: normalizedShop },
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
    const normalizedCustomerId =
      customerId != null && typeof customerId !== "object"
        ? String(customerId)
        : null;
    const [behavior, sortingConfig] = await Promise.all([
      getUserBehavior(store.id, sessionId, normalizedCustomerId),
      resolveExplicitSorting(store.id, sort),
    ]);
    console.log("[Recommend] behavior lookup", {
      shop: normalizedShop,
      sessionId: sessionId || null,
      customerId: normalizedCustomerId,
      viewed: behavior.viewed.length,
      cart: behavior.cart.length,
      purchased: behavior.purchased.length,
    });
    const { weights, exclude_purchased, diversity_penalty } =
      resolveStoreRecommendationParams(store);

    let aiResults;

    try {
      // 🔥 Step 2: AI recommendation
      aiResults = await aiRecommend(
        normalizedShop,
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
  } catch (err) {
    console.error("Recommendations API Error:", err);
    return Response.json([], { status: 500 });
  }
};

// 🔥 fallback logic
async function fallbackProducts(storeId, sortingConfig) {
  const orderBy = sortingConfig
    ? { [sortingConfig.field]: sortingConfig.order }
    : { createdAt: "desc" };

  return prisma.product.findMany({
    where: {
      storeId,
      status: ACTIVE_PRODUCT_STATUS_FILTER,
    },
    orderBy,
    take: 12,
    select: PRODUCT_CARD_SELECT,
  });
}
