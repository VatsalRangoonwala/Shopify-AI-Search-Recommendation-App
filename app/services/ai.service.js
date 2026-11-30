import { deleteCacheByPattern, getCache, setCache } from "../utils/cache.js";

const AI_BASE_URL = process.env.AI_BASE_URL;
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 20000);
const AI_SYNC_TIMEOUT_MS = Math.max(AI_TIMEOUT_MS, 60000);

export function getAiAdminHeaders() {
  return {
    "Content-Type": "application/json",
    "X-Admin-Token": process.env.AI_ADMIN_TOKEN || "",
  };
}

function buildCacheKey(prefix, shop, input) {
  return `${prefix}:${shop}:${Buffer.from(JSON.stringify(input)).toString("base64url")}`;
}

function summarizeAiPayload(path, payload) {
  if (Array.isArray(payload)) {
    return { batchSize: payload.length };
  }

  if (!payload || typeof payload !== "object") {
    return undefined;
  }

  if (path.startsWith("/search/")) {
    return {
      ...(payload.query_text !== undefined
        ? { query: payload.query_text }
        : {}),
      limit: payload.limit,
      filters: payload.filters,
      ...(payload.diversity_penalty !== undefined
        ? { diversity_penalty: payload.diversity_penalty }
        : {}),
    };
  }

  if (path.startsWith("/recommend/")) {
    return {
      viewedCount: Array.isArray(payload.viewed_ids)
        ? payload.viewed_ids.length
        : 0,
      cartCount: Array.isArray(payload.added_to_cart_ids)
        ? payload.added_to_cart_ids.length
        : 0,
      purchasedCount: Array.isArray(payload.purchased_ids)
        ? payload.purchased_ids.length
        : 0,
      limit: payload.limit,
      diversity_penalty: payload.diversity_penalty,
      filters: payload.filters,
    };
  }

  return undefined;
}

function summarizeAiResponse(data) {
  if (!data || typeof data !== "object") {
    return undefined;
  }

  const summary = {};
  if (Array.isArray(data.results)) summary.resultCount = data.results.length;
  if (data.sync_id !== undefined) summary.sync_id = data.sync_id;
  if (data.status !== undefined) summary.status = data.status;
  if (data.product_count !== undefined) {
    summary.product_count = data.product_count;
  }
  if (data.synced_products !== undefined) {
    summary.synced_products = data.synced_products;
  }
  if (data.total_batches !== undefined) {
    summary.total_batches = data.total_batches;
  }
  if (data.completed_batches !== undefined) {
    summary.completed_batches = data.completed_batches;
  }
  if (data.failed_batches !== undefined) {
    summary.failed_batches = data.failed_batches;
  }
  if (data.message !== undefined) summary.message = data.message;

  return Object.keys(summary).length > 0 ? summary : undefined;
}

function shouldLogAiPath(path) {
  return (
    path.startsWith("/search/") ||
    path.startsWith("/recommend/") ||
    path.startsWith("/sync/")
  );
}

function buildTimedSignal(parentSignal, timeoutMs = AI_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(new Error("AI request timed out"));
  }, timeoutMs);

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

async function fetchWithAiLogging(
  method,
  path,
  { headers, body, signal, timeoutMs, requestSummary } = {},
) {
  const logEnabled = shouldLogAiPath(path);
  const startedAt = Date.now();

  if (logEnabled) {
    const summary = requestSummary ?? summarizeAiPayload(path, body);
    if (summary) {
      console.log(`[AI] -> ${method} ${path}`, summary);
    } else {
      console.log(`[AI] -> ${method} ${path}`);
    }
  }

  const useTimeout = timeoutMs !== null;
  const timed = useTimeout ? buildTimedSignal(signal, timeoutMs) : null;

  try {
    const response = await fetch(`${AI_BASE_URL}${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      ...(timed ? { signal: timed.signal } : signal ? { signal } : {}),
    });

    return {
      response,
      durationMs: Date.now() - startedAt,
      logEnabled,
    };
  } catch (err) {
    if (logEnabled) {
      const durationMs = Date.now() - startedAt;
      console.error(
        `[AI] !! ${method} ${path} failed (${durationMs}ms):`,
        err?.message || err,
      );
    }
    throw err;
  } finally {
    timed?.cleanup();
  }
}

function logAiResponse(method, path, status, durationMs, data, logEnabled) {
  if (!logEnabled) return;
  const summary = summarizeAiResponse(data);
  if (summary) {
    console.log(`[AI] <- ${status} ${method} ${path} (${durationMs}ms)`, summary);
  } else {
    console.log(`[AI] <- ${status} ${method} ${path} (${durationMs}ms)`);
  }
}

function logAiHttpError(method, path, status, durationMs, errBody, logEnabled) {
  if (!logEnabled) return;
  console.error(
    `[AI] !! ${status} ${method} ${path} (${durationMs}ms):`,
    errBody || `HTTP ${status}`,
  );
}

async function fetchAiJson(path, input, { signal, cacheKey, ttl } = {}) {
  if (!AI_BASE_URL) {
    throw new Error("AI_BASE_URL is not configured");
  }

  const cached = cacheKey ? await getCache(cacheKey) : null;

  if (cached) {
    if (shouldLogAiPath(path)) {
      console.log(`[AI] CACHE HIT POST ${path}`, {
        ...summarizeAiPayload(path, input),
        ...summarizeAiResponse(cached),
      });
    }
    return cached;
  }

  const { response, durationMs, logEnabled } = await fetchWithAiLogging(
    "POST",
    path,
    {
      headers: {
        "Content-Type": "application/json",
      },
      body: input,
      signal,
    },
  );

  if (response.status != 200) {
    const errBody = await response.text().catch(() => "");
    logAiHttpError(
      "POST",
      path,
      response.status,
      durationMs,
      errBody,
      logEnabled,
    );
    throw buildAiHttpError("AI request failed", response, errBody);
  }

  const data = await response.json();
  logAiResponse("POST", path, response.status, durationMs, data, logEnabled);

  if (cacheKey && data) {
    void setCache(cacheKey, data, ttl);
  }

  return data;
}

// Search
export async function aiSearch(shop, input, options = {}) {
  return fetchAiJson(`/search/${encodeURIComponent(shop)}`, input, {
    ...options,
    cacheKey: buildCacheKey("ai:search", shop, input),
    ttl: 60,
  });
}

// Recommend
export async function aiRecommend(shop, input, options = {}) {
  return fetchAiJson(`/recommend/${encodeURIComponent(shop)}`, input, {
    ...options,
    cacheKey: buildCacheKey("ai:recommend", shop, input),
    ttl: 120,
  });
}

// Similar
export async function aiSimilar(shop, productId, input, options = {}) {
  return fetchAiJson(
    `/search/${encodeURIComponent(shop)}/similar/${encodeURIComponent(productId)}`,
    input,
    {
      ...options,
      cacheKey: buildCacheKey("ai:similar", shop, { productId, ...input }),
      ttl: 180,
    },
  );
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

export async function invalidateAiCacheForShop(shop) {
  if (!shop) return 0;
  return deleteCacheByPattern(`ai:*:${shop}:*`);
}

// Store Teardown / Deletion (Drops isolated Qdrant collection & Meilisearch index in <10ms)
export async function deleteStoreInAI(shop) {
  if (!AI_BASE_URL) return null;
  const path = `/sync/${encodeURIComponent(shop)}/delete-store`;
  const { response, durationMs, logEnabled } = await fetchWithAiLogging(
    "DELETE",
    path,
    {
      headers: getAiAdminHeaders(),
    },
  );

  if (!response.ok) {
    const err = await response.text().catch(() => "");
    logAiHttpError("DELETE", path, response.status, durationMs, err, logEnabled);
    throw buildAiHttpError("Failed to delete store in AI", response, err);
  }

  const data = await response.json();
  logAiResponse("DELETE", path, response.status, durationMs, data, logEnabled);
  return data;
}

function buildAiHttpError(messagePrefix, response, errBody) {
  const err = new Error(`${messagePrefix} (${response.status}): ${errBody}`);
  err.status = response.status;
  err.body = errBody;
  err.retryAfter = response.headers.get("retry-after");
  return err;
}

/**
 * Syncs a batch of normalized products to the AI engine (`POST /sync/{store_id}/products`).
 */
export async function syncProductsInAI(shop, products, { signal } = {}) {
  if (!AI_BASE_URL) return null;

  const path = `/sync/${encodeURIComponent(shop)}/products`;
  const { response, durationMs, logEnabled } = await fetchWithAiLogging(
    "POST",
    path,
    {
      headers: {
        "Content-Type": "application/json",
      },
      body: products,
      signal,
      timeoutMs: AI_SYNC_TIMEOUT_MS,
    },
  );

  if (!response.ok) {
    const errBody = await response.text();
    logAiHttpError("POST", path, response.status, durationMs, errBody, logEnabled);
    throw buildAiHttpError("AI product sync failed", response, errBody);
  }

  const data = await response.json();
  logAiResponse("POST", path, response.status, durationMs, data, logEnabled);
  return data;
}

async function fetchAiGet(
  path,
  errorPrefix,
  { signal, allowNotFound = false } = {},
) {
  if (!AI_BASE_URL) return null;

  const { response, durationMs, logEnabled } = await fetchWithAiLogging(
    "GET",
    path,
    {
      headers: {
        Accept: "application/json",
      },
      signal,
    },
  );

  if (allowNotFound && response.status === 404) {
    logAiResponse("GET", path, response.status, durationMs, null, logEnabled);
    return null;
  }

  if (!response.ok) {
    const errBody = await response.text();
    logAiHttpError("GET", path, response.status, durationMs, errBody, logEnabled);
    throw buildAiHttpError(errorPrefix, response, errBody);
  }

  const data = await response.json();
  logAiResponse("GET", path, response.status, durationMs, data, logEnabled);
  return data;
}

/**
 * Fetches asynchronous AI sync status (`GET /sync/{store_id}/status/{sync_id}`).
 */
export async function getAiSyncStatus(shop, syncId, { signal } = {}) {
  if (!syncId) return null;
  return fetchAiGet(
    `/sync/${encodeURIComponent(shop)}/status/${encodeURIComponent(syncId)}`,
    "AI sync status failed",
    { signal },
  );
}

/**
 * Fetches tenant product count and status from Qdrant (`GET /sync/{store_id}/stats`).
 */
export async function getAiStoreStats(shop, { signal } = {}) {
  return fetchAiGet(
    `/sync/${encodeURIComponent(shop)}/stats`,
    "AI store stats failed",
    { signal, allowNotFound: true },
  );
}

/**
 * Deletes a single product from the AI engine (`DELETE /sync/{store_id}/products/{product_id}`).
 */
export async function deleteProductInAI(shop, productId, { signal } = {}) {
  if (!AI_BASE_URL) return null;

  const path = `/sync/${encodeURIComponent(shop)}/products/${encodeURIComponent(productId)}`;
  const { response, durationMs, logEnabled } = await fetchWithAiLogging(
    "DELETE",
    path,
    {
      headers: {
        "Content-Type": "application/json",
      },
      signal,
    },
  );

  if (!response.ok) {
    const errBody = await response.text();
    logAiHttpError(
      "DELETE",
      path,
      response.status,
      durationMs,
      errBody,
      logEnabled,
    );
    const err = new Error(
      `Failed to delete product ${productId} in AI (${response.status}): ${errBody}`,
    );
    err.status = response.status;
    err.body = errBody;
    throw err;
  }

  const data = await response.json();
  logAiResponse("DELETE", path, response.status, durationMs, data, logEnabled);
  return data;
}

function stripHtml(html) {
  if (!html || typeof html !== "string") return "";
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export function isAiIndexableProduct(product) {
  if (!product || typeof product !== "object") return false;

  const status = String(product?.status || "").trim().toUpperCase();
  if (status && status !== "ACTIVE") {
    return false;
  }

  const title = String(product?.title || "").trim();
  const description = String(
    product?.description || stripHtml(product?.bodyHtml) || "",
  ).trim();

  return Boolean(title || description);
}

export const normalizeAIProduct = (product) => {
  try {
    if (!isAiIndexableProduct(product)) {
      return null;
    }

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
  if (!filters || typeof filters !== "object" || Array.isArray(filters)) {
    return {};
  }

  const normalized = { ...filters };

  if (Array.isArray(normalized.price)) {
    const price = normalized.price.map((p) => parseFloat(p) + 0.0000001);
    normalized.price = { min: price[0], max: price[1] };
  }
  if (Array.isArray(normalized.productType)) {
    normalized.category = normalized.productType;
    delete normalized.productType;
  }

  if (Array.isArray(normalized.vendor)) {
    normalized.brand = normalized.vendor;
    delete normalized.vendor;
  }

  if (Array.isArray(normalized.availability)) {
    normalized.is_available = normalized.availability[0] == "In Stock";
    delete normalized.availability;
  }
  return normalized;
};
