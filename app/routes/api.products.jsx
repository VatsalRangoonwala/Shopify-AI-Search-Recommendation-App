import prisma from "../db.server.js";
import { buildFilterQuery } from "../services/filter.service.js";
import {
  ACTIVE_PRODUCT_STATUS_FILTER,
  PRODUCT_CARD_SELECT,
} from "../services/recommendation.service.js";

const DEFAULT_PER_PAGE = 24;
const MAX_PER_PAGE = 48;

function clampPageSize(value) {
  const parsed = Number(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_PER_PAGE;
  }

  return Math.min(Math.floor(parsed), MAX_PER_PAGE);
}

export const action = async ({ request }) => {
  try {
    const body = await request.json();
    let {
      shop,
      page = 1,
      perPage = 24,
      excludeIds = [],
      filters = {},
      sort,
    } = body || {};

    if (!shop || typeof shop !== "string" || !shop.trim()) {
      return Response.json(
        {
          products: [],
          page: 1,
          perPage: clampPageSize(perPage),
          hasNextPage: false,
          hasPreviousPage: false,
        },
        { status: 400 },
      );
    }

    const store = await prisma.store.findUnique({
      where: { shop: shop.trim() },
      select: { id: true },
    });

    if (!store)
      return {
        products: [],
        page: Number(page),
        perPage: clampPageSize(perPage),
        hasNextPage: false,
        hasPreviousPage: Number(page) > 1,
      };

    const safeFilters =
      filters && typeof filters === "object" && !Array.isArray(filters)
        ? filters
        : {};
    const filtersKey = Object.keys(safeFilters);
    const hasFilters = filtersKey.length > 0;
    const normalizedSort =
      typeof sort === "string" ? sort.trim().toLowerCase() : "";
    const hasSort = normalizedSort.length === 0 ? "position" : normalizedSort;

    let filterQuery = {};
    let sortingQuery = { createdAt: "desc" };

    if (hasFilters || hasSort.length > 0) {
      const [filterConfig, sortingConfig] = await Promise.all([
        hasFilters
          ? prisma.filter.findMany({
              where: {
                storeId: store.id,
                status: "selected",
                key: { in: filtersKey },
              },
              select: {
                key: true,
                source: true,
                sourceField: true,
              },
            })
          : [],
        hasSort !== "position"
          ? prisma.sorting.findFirst({
              where: {
                storeId: store.id,
                isActive: true,
                name: normalizedSort,
              },
              select: {
                field: true,
                order: true,
              },
            })
          : prisma.sorting.findFirst({
              where: {
                storeId: store.id,
                isActive: true,
                position: 1,
              },
              select: {
                field: true,
                order: true,
              },
            }),
      ]);

      if (hasSort && sortingConfig) {
        sortingQuery = { [sortingConfig.field]: sortingConfig.order };
      }

      if (hasFilters) {
        filterQuery = buildFilterQuery(filterConfig, safeFilters);
      }
    }

    const safeExcludeIds = Array.isArray(excludeIds)
      ? excludeIds.map((id) => String(id)).filter(Boolean)
      : [];
    const where = {
      storeId: store.id,
      status: ACTIVE_PRODUCT_STATUS_FILTER,
      ...filterQuery,
    };
    if (safeExcludeIds.length) {
      where.shopifyProductId = { notIn: safeExcludeIds };
    }

    const pageNumber = Math.max(1, Number(page) || 1);
    const pageSize = clampPageSize(perPage);
    const skip = (pageNumber - 1) * pageSize;

    const rows = await prisma.product.findMany({
      where,
      orderBy: sortingQuery || { createdAt: "desc" },
      skip,
      take: pageSize + 1,
      select: PRODUCT_CARD_SELECT,
    });

    const hasNextPage = rows.length > pageSize;
    const products = hasNextPage ? rows.slice(0, pageSize) : rows;

    return {
      products,
      page: pageNumber,
      perPage: pageSize,
      hasNextPage,
      hasPreviousPage: pageNumber > 1,
    };
  } catch (err) {
    console.error("Products API Error:", err);
    return {
      products: [],
      page: 1,
      perPage: DEFAULT_PER_PAGE,
      hasNextPage: false,
      hasPreviousPage: false,
    };
  }
};
