import { authenticate } from "../shopify.server.js";
import prisma from "../db.server.js";
import { fetchProductsBatch } from "../services/product.service.js";
import { productSyncQueue } from "../queues/queue.js";
import {
  invalidateAiCacheForShop,
  normalizeAIProduct,
  onboardStoreInAI,
} from "../services/ai.service.js";

const AI_SYNC_BATCH_SIZE = 500;
const AI_SYNC_JOB_OPTIONS = {
  removeOnComplete: 50,
  removeOnFail: 100,
};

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
      aiStatus: "queued",
    },
  });

  let cursor = null;
  let total = 0;
  let aiTotalProducts = 0;
  let aiBuffer = [];
  let aiTotalBatches = 0;

  const flushAiBuffer = async () => {
    if (aiBuffer.length === 0) return;
    const batch = aiBuffer;
    aiBuffer = [];
    aiTotalBatches += 1;
    await productSyncQueue.add(
      "ai-sync",
      {
        aiRes: batch,
        shop: session.shop,
        syncJobId: job.id,
      },
      AI_SYNC_JOB_OPTIONS,
    );
  };

  try {
    do {
      const { products, nextCursor, hasNextPage } = await fetchProductsBatch(
        admin,
        cursor,
      );

      total += products.length;

      for (const product of products) {
        const normalizedAi = normalizeAIProduct(product);
        if (normalizedAi) {
          aiTotalProducts += 1;
          aiBuffer.push(normalizedAi);
          if (aiBuffer.length >= AI_SYNC_BATCH_SIZE) {
            await flushAiBuffer();
          }
        }

        await productSyncQueue.add("product-sync", {
          product,
          shop: session.shop,
          syncJobId: job.id,
        });
      }

      cursor = nextCursor;

      // Update total count discovered so far
      await prisma.syncJob.update({
        where: { id: job.id },
        data: { totalProducts: total, aiTotalProducts },
      });

      if (!hasNextPage) break;
    } while (true);

    if (aiBuffer.length > 0) {
      await flushAiBuffer();
    }

    const finalizedJob = await prisma.syncJob.update({
      where: { id: job.id },
      data: {
        totalProducts: total,
        aiTotalProducts,
        aiTotalBatches,
        aiDispatchDone: true,
        ...(total === 0 ? { status: "completed" } : {}),
        ...(aiTotalBatches === 0 ? { aiStatus: "completed" } : {}),
      },
    });

    if (
      total > 0 &&
      finalizedJob.processed + finalizedJob.failedProducts >= total &&
      finalizedJob.status !== "completed" &&
      finalizedJob.status !== "failed"
    ) {
      await prisma.syncJob.update({
        where: { id: job.id },
        data: {
          status: finalizedJob.failedProducts > 0 ? "failed" : "completed",
        },
      });
    }

    if (aiTotalBatches === 0) {
      await invalidateAiCacheForShop(session.shop);
    }

    return { success: true, jobId: job.id };
  } catch (err) {
    console.error(`Catalog sync failed during dispatch for ${session.shop}:`, err);
    await prisma.syncJob
      .update({
        where: { id: job.id },
        data: {
          status: "failed",
          error: err?.message || "Failed to fetch or queue products",
          totalProducts: total,
          aiTotalProducts,
          aiTotalBatches,
          aiDispatchDone: true,
          ...(aiTotalBatches === 0
            ? {
                aiStatus: "failed",
                aiError: err?.message || "Sync aborted before AI dispatch",
              }
            : {}),
        },
      })
      .catch(() => {});

    return Response.json(
      {
        success: false,
        jobId: job.id,
        error: err?.message || "Failed to synchronize catalog",
      },
      { status: 500 },
    );
  }
};
