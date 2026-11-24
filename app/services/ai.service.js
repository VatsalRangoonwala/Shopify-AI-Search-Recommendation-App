import { getCache, setCache } from "../utils/cache.js";

const AI_BASE_URL = process.env.AI_BASE_URL;
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 20000);

export function getAiAdminHeaders() {
  return {
    "Content-Type": "application/json",
    "X-Admin-Token": process.env.AI_ADMIN_TOKEN || "",
  };
}

function buildCacheKey(prefix, shop, input) {
  return `${prefix}:${shop}:${Buffer.from(JSON.stringify(input)).toString("base64url")}`;
}

function buildTimedSignal(parentSignal) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(new Error("AI request timed out"));
  }, AI_TIMEOUT_MS);

  const abortFromParent = () => {
    controller.abort(parentSignal?.reason || new Error("Request aborted"));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      abortFromParent();
    } else {
      parentSignal.addEventListener("abort", abortFromParent, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timeoutId);
      parentSignal?.removeEventListener("abort", abortFromParent);
    },
  };
}

async function fetchAiJson(path, input, { signal, cacheKey, ttl } = {}) {
  if (!AI_BASE_URL) {
    throw new Error("AI_BASE_URL is not configured");
  }

  const cached = cacheKey ? await getCache(cacheKey) : null;

  if (cached) {
    return cached;
  }

  const { signal: timedSignal, cleanup } = buildTimedSignal(signal);

  try {
    const response = await fetch(`${AI_BASE_URL}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
      signal: timedSignal,
    });

    if (response.status != 200) {
      throw new Error(`AI request failed with status ${response.status}`);
    }

    const data = await response.json();

    if (cacheKey && data) {
      void setCache(cacheKey, data, ttl);
    }

    return data;
  } finally {
    cleanup();
  }
}

// Search
export async function aiSearch(shop, input, options = {}) {
  return fetchAiJson(`/search/v2/${shop}`, input, {
    ...options,
    cacheKey: buildCacheKey("ai:search", shop, input),
    ttl: 60,
  });
}

// Recommend
export async function aiRecommend(shop, input, options = {}) {
  return fetchAiJson(`/recommend/${shop}`, input, {
    ...options,
    cacheKey: buildCacheKey("ai:recommend", shop, input),
    ttl: 120,
  });
}

// Similar
export async function aiSimilar(shop, productId, input, options = {}) {
  return fetchAiJson(`/search/${shop}/similar/${productId}`, input, {
    ...options,
    cacheKey: buildCacheKey("ai:similar", shop, { productId, ...input }),
    ttl: 180,
  });
}

// Store Onboarding (Creates dedicated Qdrant collection & Meilisearch index)
export async function onboardStoreInAI(shop, customAttributes = {}) {
  if (!AI_BASE_URL) return null;
  const response = await fetch(
    `${AI_BASE_URL}/admin/${encodeURIComponent(shop)}/onboard`,
    {
      method: "POST",
      headers: getAiAdminHeaders(),
      body: JSON.stringify({
        custom_attributes: customAttributes,
      }),
    },
  );

  if (!response.ok) {
    const err = await response.text();
    throw new Error(`Failed to onboard store in AI (${response.status}): ${err}`);
  }

  return response.json();
}

// Dynamic Schema Evolution (Registers new filterable attribute in AI engine)
export async function registerAttributeInAI(
  shop,
  attributeName,
  type = "keyword",
) {
  if (!AI_BASE_URL) return null;
  const response = await fetch(
    `${AI_BASE_URL}/admin/${encodeURIComponent(shop)}/attributes`,
    {
      method: "POST",
      headers: getAiAdminHeaders(),
      body: JSON.stringify({
        attribute_name: attributeName,
        type,
      }),
    },
  );

  if (!response.ok) {
    const err = await response.text();
    console.error(
      `Failed to register attribute '${attributeName}' in AI (${response.status}):`,
      err,
    );
    throw new Error(`AI error (${response.status}): ${err}`);
  }

  return response.json();
}

// Store Teardown / Deletion (Drops isolated Qdrant collection & Meilisearch index in <10ms)
export async function deleteStoreInAI(shop) {
  if (!AI_BASE_URL) return null;
  const response = await fetch(
    `${AI_BASE_URL}/sync/${encodeURIComponent(shop)}/delete-store`,
    {
      method: "DELETE",
      headers: getAiAdminHeaders(),
    },
  );

  if (!response.ok) {
    const err = await response.text();
    console.error(`Failed to delete store in AI (${response.status}):`, err);
    return null;
  }

  return response.json();
}

function stripHtml(html) {
  if (!html || typeof html !== "string") return "";
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export const normalizeAIProduct = (product) => {
  try {
    const rawMinPrice = parseFloat(product?.minPrice);
    const price = !isNaN(rawMinPrice) ? rawMinPrice : 0.0;

    const compP = parseFloat(product?.compareAtMinPrice || 0);
    const discount =
      compP > price && compP > 0
        ? parseFloat((((compP - price) / compP) * 100).toFixed(1))
        : 0.0;

    const description =
      product?.description || stripHtml(product?.bodyHtml) || "";

    const category =
      product?.productType || product?.attributes?.productType?.[0] || "";

    const metadata = {
      price,
      discount,
      is_available: Boolean(product?.availableForSale),
      color: product?.attributes?.color ?? [],
      size: product?.attributes?.size ?? [],
      material:
        product?.attributes?.material ?? product?.attributes?.fabric ?? [],
      gender: product?.attributes?.gender ?? [],
      age_group: product?.attributes?.ageGroup ?? [],
      season: product?.attributes?.season ?? [],
      collection: product?.collection ?? [],
    };

    if (product?.weight) {
      const parsedWeight = parseFloat(product.weight);
      if (!isNaN(parsedWeight)) metadata.weight = parsedWeight;
    }

    if (product?.rating) {
      const parsedRating = parseFloat(product.rating);
      if (!isNaN(parsedRating)) metadata.rating = parsedRating;
    }

    // Include any additional attributes dynamically
    if (product?.attributes && typeof product.attributes === "object") {
      for (const [key, val] of Object.entries(product.attributes)) {
        if (
          ![
            "productType",
            "color",
            "size",
            "material",
            "fabric",
            "gender",
            "ageGroup",
            "season",
          ].includes(key) &&
          val !== undefined &&
          val !== null
        ) {
          metadata[key] = Array.isArray(val) && val.length === 1 ? val[0] : val;
        }
      }
    }

    return {
      product_id: String(product?.shopifyProductId || product?.id || ""),
      title: product?.title || "",
      description,
      brand: product?.vendor || "",
      category,
      tags: Array.isArray(product?.tags) ? product.tags : [],
      metadata,
    };
  } catch (error) {
    console.error("Error in normalizeAIProduct:", error);
    return null;
  }
};

export const normalizeAiFilters = (filters) => {
  if (Array.isArray(filters.price)) {
    const price = filters.price.map((p) => parseFloat(p) + 0.0000001);
    filters.price = { min: price[0], max: price[1] };
  }
  if (Array.isArray(filters.productType)) {
    filters.category = filters.productType;
    delete filters["productType"];
  }

  if (Array.isArray(filters.vendor)) {
    filters.brand = filters.vendor;
    delete filters["vendor"];
  }

  if (Array.isArray(filters.availability)) {
    filters.is_available = filters.availability[0] == "In Stock" ? true : false;
    delete filters["availability"];
  }
  return filters;
};
