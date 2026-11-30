import { authenticate } from "../shopify.server";
import { deleteStoreOnUninstall } from "../services/admin.service.js";
import { deleteStoreInAI } from "../services/ai.service.js";

export const action = async ({ request }) => {
  const { shop, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Remove sessions, store record, all related Postgres tables, and Redis cache.
  const deletedStore = await deleteStoreOnUninstall(shop);
  console.log(
    deletedStore
      ? `✅ Deleted Postgres store data and sessions for ${shop}`
      : `ℹ️ Store record already absent for ${shop}; cleaned up sessions and cache`,
  );

  // Teardown isolated AI collection & Meilisearch index (<10ms).
  try {
    const aiResult = await deleteStoreInAI(shop);
    if (aiResult) {
      console.log(`✅ Teardown completed for store in AI engine: ${shop}`);
    } else {
      console.warn(
        `⚠️ AI_BASE_URL is not configured; skipped AI teardown for ${shop}`,
      );
    }
  } catch (err) {
    console.error(`⚠️ Failed to teardown AI store collection for ${shop}:`, err);
    return new Response("AI teardown failed", { status: 500 });
  }

  return new Response();
};
