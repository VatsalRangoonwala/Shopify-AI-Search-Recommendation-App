import { normalizeWebhookProduct } from "../services/product.service.js";
import { productSyncQueue } from "../queues/queue.js";
import { verifyWebhook } from "../utils/webhook.js";
import { deleteProductInAI, normalizeAIProduct } from "../services/ai.service.js";

export const action = async ({ request }) => {
  const rawBody = await request.text();
  const hmac = request.headers.get("x-shopify-hmac-sha256");

  if (!verifyWebhook(rawBody, hmac)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const payload = JSON.parse(rawBody);
  //   const payload = await request.json();

  const shop = request.headers.get("x-shopify-shop-domain");
  const normalized = normalizeWebhookProduct(payload);

  await productSyncQueue.add("webhook-product-update", {
    product: normalized,
    shop,
  });

  const aiProduct = normalizeAIProduct(normalized);
  if (aiProduct) {
    await productSyncQueue.add("ai-sync", {
      aiRes: [aiProduct],
      shop,
    });
  } else {
    await deleteProductInAI(shop, String(payload.id)).catch((err) => {
      if (err?.status !== 404) {
        console.error("AI product delete on non-active update failed:", err);
      }
    });
  }

  return new Response("Queued");
};
