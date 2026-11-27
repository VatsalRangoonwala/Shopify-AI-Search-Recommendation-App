import prisma from "../db.server.js";
import { aiSimilar } from "../services/ai.service.js";
import { hydrateProducts } from "../services/recommendation.service.js";
import {
  DEFAULT_DIVERSITY_PENALTY,
  normalizeDiversity,
} from "../utils/personalizationConfig.js";

export const action = async ({ request }) => {
  const body = await request.json();
  const { shop, productId, limit } = body;

  const store = await prisma.store.findUnique({
    where: { shop },
    select: {
      id: true,
      diversity: true,
    },
  });

  if (!store) {
    return [];
  }

  try {
    const aiResults = await aiSimilar(
      shop,
      productId,
      {
        filters: {},
        limit,
        diversity_penalty: normalizeDiversity(
          store.diversity,
          DEFAULT_DIVERSITY_PENALTY,
        ),
      },
      { signal: request.signal },
    );

    return hydrateProducts(store.id, aiResults);
  } catch (err) {
    console.error("AI similar failed → fallback empty", err);
    return [];
  }
};
