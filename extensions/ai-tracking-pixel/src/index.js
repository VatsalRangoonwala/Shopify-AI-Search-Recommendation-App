import { register } from "@shopify/web-pixels-extension";

const CUSTOM_EVENT_TYPES = {
  ai_add_to_cart: "add_to_cart",
  ai_product_view: "view",
  ai_recommendation_click: "recommendation_click",
  ai_recommendation_view: "recommendation_view",
  ai_search: "search",
};

function getFromPaths(source, paths) {
  for (const path of paths) {
    const segments = path.split(".");
    let value = source;

    for (const segment of segments) {
      if (value == null) {
        value = undefined;
        break;
      }

      value = value[segment];
    }

    if (value != null && value !== "") {
      return value;
    }
  }

  return null;
}

function normalizeId(value) {
  if (value == null || value === "") {
    return null;
  }

  if (typeof value === "number") {
    return String(value);
  }

  if (typeof value === "string") {
    const trimmedValue = value.trim();
    const gidMatch = trimmedValue.match(/\/(\d+)(?:\?.*)?$/);
    return gidMatch ? gidMatch[1] : trimmedValue;
  }

  if (typeof value === "object") {
    return normalizeId(
      value.id ?? value.productId ?? value.handle ?? value.query,
    );
  }

  return String(value);
}

function getProductId(event) {
  return normalizeId(
    getFromPaths(event, [
      "data.productVariant.product.id",
      "data.productVariant.id",
      "data.product.id",
      "data.cartLine.merchandise.product.id",
      "data.cartLine.merchandise.id",
      "customData.productId",
      "data.customData.productId",
      "data.productId",
    ]),
  );
}

function getSearchQuery(event) {
  return normalizeId(
    getFromPaths(event, [
      "data.searchResult.query",
      "data.searchResult.searchTerm",
      "data.searchResult.term",
      "data.query",
      "data.searchTerm",
      "customData.query",
      "data.customData.query",
    ]),
  );
}

function getCustomerId(event) {
  return normalizeId(
    getFromPaths(event, [
      "data.checkout.order.customer.id",
      "data.customer.id",
      "context.customer.id",
      "customData.customerId",
      "data.customData.customerId",
    ]),
  );
}

register(({ analytics, settings, browser }) => {
  async function getOrCreateSessionId() {
    let sessionId = null;

    try {
      const cookieSessionId = await browser.cookie.get("ai_session_id");
      if (cookieSessionId) {
        sessionId = decodeURIComponent(cookieSessionId).trim() || null;
      }
    } catch {
      // Cookie access may be unavailable depending on privacy settings.
    }

    if (!sessionId) {
      sessionId = await browser.localStorage.getItem("ai_session_id");
    }

    if (!sessionId) {
      sessionId = crypto.randomUUID();
    }

    await browser.localStorage.setItem("ai_session_id", sessionId);
    try {
      await browser.cookie.set(
        `ai_session_id=${encodeURIComponent(sessionId)}; path=/; max-age=2592000; SameSite=Lax`,
      );
    } catch {
      // Ignore if cookie write is blocked.
    }

    return sessionId;
  }
  const endpoint = settings.apiEndpoint;
  const shop = settings.shopDomain;
  const appProxyEndpoint = shop ? `https://${shop}/apps/api/events` : null;

  async function postEvent(url, payload) {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "ngrok-skip-browser-warning": "true",
      },
      body: JSON.stringify(payload),
      keepalive: true,
      mode: "cors",
    });

    if (!response.ok) {
      throw new Error(`Tracking failed with status ${response.status}`);
    }
  }

  async function sendEvent({ type, productId, customerId = null }) {
    if (!shop || !type || !productId || (!endpoint && !appProxyEndpoint)) {
      return;
    }

    const sessionId = await getOrCreateSessionId();
    const payload = {
      type,
      productId,
      sessionId,
      ...(customerId ? { customerId } : {}),
      shop,
    };

    try {
      await postEvent(endpoint || appProxyEndpoint, payload);
    } catch (error) {
      if (appProxyEndpoint && endpoint && endpoint !== appProxyEndpoint) {
        try {
          await postEvent(appProxyEndpoint, payload);
          return;
        } catch (proxyError) {
          console.error("AI tracking pixel failed to send event", proxyError);
          return;
        }
      }
      console.error("AI tracking pixel failed to send event", error);
    }
  }

  analytics.subscribe("product_viewed", async (event) => {
    await sendEvent({
      type: "view",
      productId: getProductId(event),
      customerId: getCustomerId(event),
    });
  });

  analytics.subscribe("product_added_to_cart", async (event) => {
    await sendEvent({
      type: "add_to_cart",
      productId: getProductId(event),
      customerId: getCustomerId(event),
    });
  });
  analytics.subscribe("checkout_completed", async (event) => {
    const lineItems = event.data.checkout.lineItems;
    const customerId = getCustomerId(event);
    for (const item of lineItems) {
      if (!item?.variant?.product?.id) continue;

      await sendEvent({
        type: "purchase",
        productId: normalizeId(item.variant.product.id),
        customerId,
      });
    }
  });

  analytics.subscribe("search_submitted", async (event) => {
    await sendEvent({
      type: "search",
      productId: getSearchQuery(event),
      customerId: getCustomerId(event),
    });
  });

  Object.entries(CUSTOM_EVENT_TYPES).forEach(([eventName, type]) => {
    analytics.subscribe(eventName, async (event) => {
      const productId =
        type === "search" ? getSearchQuery(event) : getProductId(event);

      await sendEvent({
        type,
        productId,
        customerId: getCustomerId(event),
      });
    });
  });
});
