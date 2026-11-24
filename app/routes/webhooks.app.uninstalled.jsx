import { authenticate } from "../shopify.server";
import db from "../db.server";
import { deleteStoreInAI } from "../services/ai.service.js";

export const action = async ({ request }) => {
  const { shop, session, topic } = await authenticate.webhook(request);

  console.log(`Received ${topic} webhook for ${shop}`);

  // Webhook requests can trigger multiple times and after an app has already been uninstalled.
  // If this webhook already ran, the session may have been deleted previously.
  if (session) {
    await db.session.deleteMany({ where: { shop } });
  }

  // Teardown isolated AI collection & Meilisearch index (<10ms)
  try {
    await deleteStoreInAI(shop);
    console.log(`✅ Teardown completed for store in AI engine: ${shop}`);
  } catch (err) {
    console.error(`⚠️ Failed to teardown AI store collection for ${shop}:`, err);
  }

  return new Response();
};
