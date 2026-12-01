import prisma from "../db.server.js";

export const ACTIVE_PRODUCT_STATUS_FILTER = { in: ["ACTIVE", "active"] };

export const PRODUCT_CARD_SELECT = {
  id: true,
  shopifyProductId: true,
  handle: true,
  title: true,
  vendor: true,
  featuredImage: true,
  maxPrice: true,
  compareAtMaxPrice: true,
  defaultVariantId: true,
  createdAt: true,
};

export async function resolveExplicitSorting(storeId, sortName) {
  const normalized =
    typeof sortName === "string" ? sortName.trim().toLowerCase() : "";

  if (!storeId || !normalized || normalized === "position") {
    return null;
  }

  const config = await prisma.sorting.findFirst({
    where: {
      storeId,
      isActive: true,
      name: normalized,
    },
    select: {
      name: true,
      field: true,
      order: true,
    },
  });

  if (!config || config.field === "id") {
    return null;
  }

  return config;
}

export function sortProductsByConfig(products, sortingConfig) {
  if (
    !Array.isArray(products) ||
    products.length <= 1 ||
    !sortingConfig?.field ||
    sortingConfig.field === "id"
  ) {
    return products;
  }

  const { field, order } = sortingConfig;
  const direction = String(order).toLowerCase() === "desc" ? -1 : 1;

  return [...products].sort((a, b) => {
    const aVal = a?.[field];
    const bVal = b?.[field];

    if (aVal == null && bVal == null) return 0;
    if (aVal == null) return 1;
    if (bVal == null) return -1;

    if (typeof aVal === "number" && typeof bVal === "number") {
      return (aVal - bVal) * direction;
    }

    if (aVal instanceof Date || bVal instanceof Date) {
      return (new Date(aVal).getTime() - new Date(bVal).getTime()) * direction;
    }

    return (
      String(aVal).localeCompare(String(bVal), undefined, {
        sensitivity: "base",
      }) * direction
    );
  });
}

export async function hydrateProducts(storeId, aiResults) {
  const ids = Array.isArray(aiResults?.results)
    ? aiResults.results
        .map((result) => result?.product_id?.toString())
        .filter(Boolean)
    : [];

  if (!ids.length) {
    return [];
  }

  const products = await prisma.product.findMany({
    where: {
      shopifyProductId: { in: ids },
      storeId,
      status: ACTIVE_PRODUCT_STATUS_FILTER,
    },
    select: PRODUCT_CARD_SELECT,
  });

  const productsById = new Map(
    products.map((product) => [product.shopifyProductId, product]),
  );

  return ids
    .map((id) => productsById.get(id))
    .filter(Boolean)
    .map((product) => ({ ...product, isRecommended: true }));
}
