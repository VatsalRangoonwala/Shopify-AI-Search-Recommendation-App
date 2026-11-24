import { authenticate } from "../shopify.server.js";
import prisma from "../db.server.js";
import { fetchProductsBatch } from "../services/product.service.js";
import { productSyncQueue } from "../queues/queue.js";
import { normalizeAIProduct, onboardStoreInAI } from "../services/ai.service.js";

export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);

  const store = await prisma.store.findUnique({
    where: { shop: session.shop },
  });

  if (!store) {
    return Response.json(
      { success: false, error: "Store not found" },
      { status: 404 },
    );
  }

  // Ensure store collection is initialized in AI engine before sync
  try {
    await onboardStoreInAI(session.shop, {});
    console.log(`✅ Dedicated AI collection initialized for ${session.shop}`);
  } catch (onboardError) {
    console.error("AI store onboarding error:", onboardError);
    return Response.json(
      {
        success: false,
        error: `Onboarding failed: ${onboardError.message || "Failed to initialize AI engine"}`,
      },
      { status: 500 },
    );
  }

  // Create Sync Job
  const job = await prisma.syncJob.create({
    data: {
      storeId: store.id,
      status: "running",
    },
  });

  const normalizedRecord = await prisma.normalizedValue.findUnique({
    where: {
      storeId: store.id,
    },
    select: {
      productType: true,
    },
  });

  const normalizedCategoryMap = normalizedRecord?.productType || null;

  let cursor = null;
  let total = 0;

  do {
    const { products, nextCursor, hasNextPage } = await fetchProductsBatch(
      admin,
      cursor,
      normalizedCategoryMap,
    );

    total += products.length;

    const aiRes = [];
    for (const product of products) {
      const normalizedAi = normalizeAIProduct(product);
      if (normalizedAi) {
        aiRes.push(normalizedAi);
      }

      await productSyncQueue.add("product-sync", {
        product,
        shop: session.shop,
        syncJobId: job.id,
      });
    }

    if (aiRes.length > 0) {
      await productSyncQueue.add("ai-sync", {
        aiRes,
        shop: session.shop,
        syncJobId: job.id,
      });
    }

    cursor = nextCursor;

    // Update total count
    await prisma.syncJob.update({
      where: { id: job.id },
      data: { totalProducts: total },
    });

    if (!hasNextPage) break;
  } while (true);

  return { success: true, jobId: job.id };
};
