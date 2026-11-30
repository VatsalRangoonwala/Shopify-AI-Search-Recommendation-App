import { normalizeWebhookProduct } from "../services/product.service.js";
import { productSyncQueue } from "../queues/queue.js";
import { verifyWebhook } from "../utils/webhook.js";
import { normalizeAIProduct } from "../services/ai.service.js";

export const action = async ({ request }) => {
  const rawBody = await request.text();
  const hmac = request.headers.get("x-shopify-hmac-sha256");

  if (!verifyWebhook(rawBody, hmac)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const payload = JSON.parse(rawBody);
  const shop = request.headers.get("x-shopify-shop-domain");

  const normalized = normalizeWebhookProduct(payload);
  await productSyncQueue.add("webhook-product-create", {
    product: normalized,
    shop,
  });

  const aiProduct = normalizeAIProduct(normalized);
  if (aiProduct) {
    await productSyncQueue.add("ai-sync", {
      aiRes: [aiProduct],
      shop,
    });
  }

  return new Response("Queued");
};
