import prisma from "../db.server.js";

export async function getUserBehavior(storeId, sessionId, customerId = null) {
  const normalizedSessionId =
    typeof sessionId === "string" ? sessionId.trim() : "";
  const normalizedCustomerId =
    typeof customerId === "string" ? customerId.trim() : "";

  const identityConditions = [];
  if (normalizedSessionId) {
    identityConditions.push({ sessionId: normalizedSessionId });
  }
  if (normalizedCustomerId) {
    identityConditions.push({ customerId: normalizedCustomerId });
  }

  if (!storeId || identityConditions.length === 0) {
    return {
      cart: [],
      viewed: [],
      purchased: [],
    };
  }

  const fetchRecentByType = (type) =>
    prisma.event.findMany({
      where: {
        storeId,
        OR: identityConditions,
        type,
      },
      orderBy: { timestamp: "desc" },
      take: 10,
      select: {
        productId: true,
      },
    });

  const [cart, viewed, purchased] = await Promise.all([
    fetchRecentByType("add_to_cart"),
    fetchRecentByType("view"),
    fetchRecentByType("purchase"),
  ]);

  // Reverse each slice so arrays are ordered oldest -> newest as required by /recommend recency weighting.
  return {
    cart: cart.map((e) => e.productId).filter(Boolean).reverse(),
    viewed: viewed.map((e) => e.productId).filter(Boolean).reverse(),
    purchased: purchased.map((e) => e.productId).filter(Boolean).reverse(),
  };
}
