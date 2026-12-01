import prisma from "../db.server.js";
import { aiSearch, normalizeAiFilters } from "../services/ai.service.js";
import {
  ACTIVE_PRODUCT_STATUS_FILTER,
  hydrateProducts,
  PRODUCT_CARD_SELECT,
  resolveExplicitSorting,
  sortProductsByConfig,
} from "../services/recommendation.service.js";

export const action = async ({ request }) => {
  try {
    const body = await request.json();
    const { shop, query, filters = {}, sort } = body;

    // 🔹 1. Get Store
    const store = await prisma.store.findUnique({
      where: { shop },
      select: {
        id: true,
      },
    });

    if (!store) {
      return Response.json({ error: "Store not found" }, { status: 404 });
    }

    let products = [];

    const normalizeAi = normalizeAiFilters(filters);

    // =========================================================
    // 🔥 3. SEARCH FLOW (when query exists)
    // =========================================================
    if (query && query.trim().length > 0) {
      const sortingConfig = await resolveExplicitSorting(store.id, sort);

      try {
        const aiResults = await aiSearch(
          shop,
          {
            query_text: query,
            filters: normalizeAi,
            limit: 48,
          },
          { signal: request.signal },
        );

        products = await hydrateProducts(store.id, aiResults);
        return sortProductsByConfig(products, sortingConfig);
      } catch (err) {
        if (err?.status === 400) {
          let detail = "Invalid search filter or unregistered attribute";
          try {
            const parsed = err.body ? JSON.parse(err.body) : null;
            if (parsed?.detail) detail = parsed.detail;
            else if (err.body) detail = err.body;
          } catch {
            if (err.body) detail = err.body;
          }
          console.warn(`AI search returned 400 for ${shop}:`, detail);
          return Response.json({ error: detail }, { status: 400 });
        }

        console.error("AI search failed → fallback to DB", err);

        return await prisma.product.findMany({
          where: {
            storeId: store.id,
            status: ACTIVE_PRODUCT_STATUS_FILTER,
          },
          orderBy: sortingConfig
            ? { [sortingConfig.field]: sortingConfig.order }
            : { createdAt: "desc" },
          take: 12,
          select: PRODUCT_CARD_SELECT,
        });
      }
    }

    return [];
  } catch (error) {
    console.error("Search API Error:", error);
    return Response.json({ error: "Internal Server Error" }, { status: 500 });
  }
};
