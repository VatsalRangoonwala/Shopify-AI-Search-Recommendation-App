import prisma from "../db.server.js";
import { authenticate } from "../shopify.server.js";
import {
  normalizeRecommendWeights,
  normalizeStoreType,
  resolveStoreRecommendationParams,
  STORE_BEHAVIOR_PRESETS,
  validateRecommendWeights,
} from "../utils/personalizationConfig.js";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);

  const store = await prisma.store.findUnique({
    where: { shop: session.shop },
    select: {
      diversity: true,
      storeType: true,
      excludePurchased: true,
      recommendWeights: true,
    },
  });

  if (!store) {
    return Response.json({ error: "Store not found" }, { status: 404 });
  }

  return Response.json({
    success: true,
    ...resolveStoreRecommendationParams(store),
    recommendWeights: store.recommendWeights,
  });
};

export const action = async ({ request }) => {
  try {
    const { session } = await authenticate.admin(request);
    const body = await request.json();

    const store = await prisma.store.findUnique({
      where: { shop: session.shop },
      select: { id: true },
    });

    if (!store) {
      return Response.json(
        { success: false, error: "Store not found" },
        { status: 404 },
      );
    }

    const storeType = normalizeStoreType(body?.storeType);
    const preset = STORE_BEHAVIOR_PRESETS[storeType];
    const excludePurchased =
      typeof body?.excludePurchased === "boolean"
        ? body.excludePurchased
        : preset.excludePurchased;

    let recommendWeights = null;
    if (body?.recommendWeights !== undefined && body?.recommendWeights !== null) {
      const validationError = validateRecommendWeights(body.recommendWeights);
      if (validationError) {
        return Response.json(
          { success: false, error: validationError },
          { status: 400 },
        );
      }
      recommendWeights = normalizeRecommendWeights(
        body.recommendWeights,
        storeType,
      );
    }

    const updated = await prisma.store.update({
      where: { id: store.id },
      data: {
        storeType,
        excludePurchased,
        recommendWeights,
      },
      select: {
        diversity: true,
        storeType: true,
        excludePurchased: true,
        recommendWeights: true,
      },
    });

    return Response.json({
      success: true,
      ...resolveStoreRecommendationParams(updated),
      recommendWeights: updated.recommendWeights,
    });
  } catch (error) {
    console.error("Personalization config update error:", error);
    return Response.json(
      {
        success: false,
        error: error.message || "Failed to update personalization settings",
      },
      { status: 500 },
    );
  }
};
