import prisma from "../db.server.js";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, ngrok-skip-browser-warning",
  "Content-Type": "application/json",
};

function jsonResponse(payload, init = {}) {
  return new Response(JSON.stringify(payload), {
    ...init,
    headers: {
      ...corsHeaders,
      ...(init.headers || {}),
    },
  });
}

export const loader = async ({ request }) => {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  return jsonResponse({ error: "Method not allowed" }, { status: 405 });
};

export const action = async ({ request }) => {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  try {
    const rawBody = await request.text();
    const body = rawBody ? JSON.parse(rawBody) : {};

    const { type, productId, sessionId, customerId, shop } = body;

    if (!type || !productId || !shop) {
      console.warn("[Events] <- 400 missing fields", {
        type: type ?? null,
        productId: productId ?? null,
        shop: shop ?? null,
        hasSessionId: Boolean(sessionId),
      });
      return jsonResponse(
        { success: false, error: "Missing required tracking fields" },
        { status: 400 },
      );
    }

    const store = await prisma.store.findUnique({
      where: { shop },
      select: { id: true },
    });

    if (!store) {
      console.warn("[Events] <- 404 store not found", { shop, type });
      return jsonResponse(
        { success: false, error: "Store not found" },
        { status: 404 },
      );
    }

    const normalizedSessionId =
      typeof sessionId === "string" && sessionId.trim()
        ? sessionId.trim()
        : null;
    const normalizedCustomerId =
      customerId != null && String(customerId).trim()
        ? String(customerId).trim()
        : null;
    const normalizedProductId = String(productId);

    if (type === "view" || type === "add_to_cart") {
      const identityConditions = [];
      if (normalizedSessionId) {
        identityConditions.push({ sessionId: normalizedSessionId });
      }
      if (normalizedCustomerId) {
        identityConditions.push({ customerId: normalizedCustomerId });
      }

      if (identityConditions.length > 0) {
        const recentDuplicate = await prisma.event.findFirst({
          where: {
            storeId: store.id,
            type,
            productId: normalizedProductId,
            OR: identityConditions,
            timestamp: { gte: new Date(Date.now() - 10_000) },
          },
          select: { id: true },
        });

        if (recentDuplicate) {
          return jsonResponse({ success: true, deduplicated: true });
        }
      }
    }

    await prisma.event.create({
      data: {
        storeId: store.id,
        sessionId: normalizedSessionId,
        customerId: normalizedCustomerId,
        type,
        productId: normalizedProductId,
      },
    });

    return jsonResponse({ success: true });
  } catch (error) {
    console.error("Event tracking API error:", error);
    return jsonResponse(
      { success: false, error: "Failed to track event" },
      { status: 500 },
    );
  }
};
