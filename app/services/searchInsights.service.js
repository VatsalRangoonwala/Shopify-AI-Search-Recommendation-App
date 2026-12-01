import prisma from "../db.server.js";

const SEARCH_ATTRIBUTION_WINDOW_MS = 15 * 60 * 1000;
const CLICK_EVENT_TYPES = new Set([
  "view",
  "add_to_cart",
  "recommendation_click",
]);

export async function getSearchInsights(storeId) {
  const events = await prisma.event.findMany({
    where: {
      storeId,
      type: {
        in: ["search", "view", "add_to_cart", "recommendation_click"],
      },
    },
    select: {
      type: true,
      productId: true,
      sessionId: true,
      timestamp: true,
    },
    orderBy: { timestamp: "asc" },
  });

  const queryMap = new Map();
  const lastSearchBySession = new Map();

  for (const event of events) {
    if (event.type === "search") {
      const rawQuery = String(event.productId ?? "").trim();
      if (!rawQuery) continue;

      const queryKey = rawQuery.toLowerCase();
      if (!queryMap.has(queryKey)) {
        queryMap.set(queryKey, {
          query: rawQuery,
          searches: 0,
          clicks: 0,
        });
      }

      const entry = queryMap.get(queryKey);
      entry.searches += 1;

      if (event.sessionId) {
        lastSearchBySession.set(event.sessionId, {
          queryKey,
          timestampMs: new Date(event.timestamp).getTime(),
          attributed: false,
        });
      }
      continue;
    }

    if (CLICK_EVENT_TYPES.has(event.type) && event.sessionId) {
      const pending = lastSearchBySession.get(event.sessionId);
      if (!pending || pending.attributed) continue;

      const elapsedMs =
        new Date(event.timestamp).getTime() - pending.timestampMs;
      if (elapsedMs >= 0 && elapsedMs <= SEARCH_ATTRIBUTION_WINDOW_MS) {
        const entry = queryMap.get(pending.queryKey);
        if (entry) {
          entry.clicks += 1;
        }
        pending.attributed = true;
      }
    }
  }

  return Array.from(queryMap.values())
    .map((entry) => {
      const clickRate =
        entry.searches > 0
          ? `${((entry.clicks / entry.searches) * 100).toFixed(1)}%`
          : "0%";

      return {
        query: entry.query,
        results: entry.searches,
        clickRate,
        status: entry.searches > 0 ? "ok" : "no-results",
      };
    })
    .sort((a, b) => b.results - a.results)
    .slice(0, 10);
}
