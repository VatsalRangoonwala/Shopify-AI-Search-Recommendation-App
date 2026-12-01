import { Worker } from "bullmq";
import { redis } from "../config/redis.js";
import prisma from "../db.server.js";
import { unauthenticated } from "../shopify.server.js";
import {
  fetchProductByGraphqlId,
  mergeExistingMetafields,
} from "../services/product.service.js";
import {
  addProductToFilters,
  generateStoreFilters,
  removeProductFromFilters,
  updateFiltersForProductChange,
} from "../services/filter.service.js";
import {
  deleteProductInAI,
  invalidateAiCacheForShop,
  normalizeAIProduct,
  onboardStoreInAI,
  syncProductsInAI,
} from "../services/ai.service.js";

const MAX_RATE_LIMIT_RETRIES = 5;
const DEFAULT_RETRY_AFTER_MS = 4000;
const MAX_RETRY_DELAY_MS = 60000;

function parseRetryAfterMs(retryAfter, attempt) {
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.min(Math.ceil(seconds * 1000), MAX_RETRY_DELAY_MS);
    }
    const targetMs = Date.parse(retryAfter);
    if (!Number.isNaN(targetMs)) {
      return Math.max(0, Math.min(targetMs - Date.now(), MAX_RETRY_DELAY_MS));
    }
  }
  return Math.min(DEFAULT_RETRY_AFTER_MS * 2 ** attempt, MAX_RETRY_DELAY_MS);
}

async function syncBatchWithRetry(shop, validProducts) {
  let onboarded = false;

  for (let attempt = 0; attempt <= MAX_RATE_LIMIT_RETRIES; attempt++) {
    try {
      return await syncProductsInAI(shop, validProducts);
    } catch (err) {
      if (err?.status === 404 && !onboarded) {
        console.warn(
          `Store ${shop} not yet onboarded in AI (404). Attempting auto-onboard fallback...`,
        );
        try {
          await onboardStoreInAI(shop, {});
          onboarded = true;
          continue;
        } catch (onboardErr) {
          console.error("Auto-onboard fallback retry failed:", onboardErr);
          throw new Error(
            `Onboarding failed: ${onboardErr?.message || "Failed to onboard store in AI"}`,
          );
        }
      }

      if (err?.status === 429 && attempt < MAX_RATE_LIMIT_RETRIES) {
        const delayMs = parseRetryAfterMs(err.retryAfter, attempt);
        console.warn(
          `⏳ AI sync rate limited (429) for ${shop}. Retrying in ${delayMs}ms (attempt ${attempt + 1}/${MAX_RATE_LIMIT_RETRIES})...`,
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }

      throw err;
    }
  }
}

const worker = new Worker(
  "product-sync",
  async (job) => {
    const { shop } = job.data;

    const store = await prisma.store.findUnique({
      where: { shop },
    });

    if (!store) return;

    // 🔥 HANDLE DIFFERENT JOB TYPES

    switch (job.name) {
      case "clean-productType": {
        // Legacy no-op so any previously queued jobs drain cleanly.
        break;
      }

      case "product-sync": {
        const { product, syncJobId } = job.data;

        await prisma.product.upsert({
          where: {
            // This matches the @@unique([storeId, shopifyProductId]) in your schema
            storeId_shopifyProductId: {
              storeId: store.id, // Ensure this variable is not undefined
              shopifyProductId: product.shopifyProductId, // Ensure this variable is not undefined
            },
          },
          update: product,
          create: {
            ...product,
            storeId: store.id,
          },
        });

        // update progress
        if (syncJobId) {
          const updated = await prisma.syncJob.update({
            where: { id: syncJobId },
            data: {
              processed: { increment: 1 },
            },
          });

          if (
            updated.processed + updated.failedProducts >= updated.totalProducts &&
            updated.totalProducts > 0 &&
            updated.aiDispatchDone &&
            updated.status !== "failed" &&
            updated.status !== "completed"
          ) {
            await prisma.syncJob.update({
              where: { id: syncJobId },
              data: {
                status: updated.failedProducts > 0 ? "failed" : "completed",
              },
            });
          }
        }

        break;
      }

      case "ai-sync": {
        const { aiRes, shop, syncJobId } = job.data;
        if (!process.env.AI_BASE_URL) {
          console.warn("⚠️ AI_BASE_URL is not set. Skipping external AI sync.");
          if (syncJobId) {
            await prisma.syncJob
              .update({
                where: { id: syncJobId },
                data: { aiStatus: "skipped" },
              })
              .catch(() => {});
          }
          break;
        }

        const validProducts = (aiRes || []).filter(Boolean);
        if (!validProducts.length) {
          break;
        }

        try {
          const syncResult = await syncBatchWithRetry(shop, validProducts);
          if (syncJobId) {
            if (!syncResult?.sync_id) {
              throw new Error("AI sync response did not include a sync_id");
            }
            await prisma.syncJob.update({
              where: { id: syncJobId },
              data: {
                aiSyncIds: { push: syncResult.sync_id },
                aiStatus: "processing",
              },
            });
          }
          await invalidateAiCacheForShop(shop);
          console.log(
            `✅ AI product sync accepted for ${shop}:`,
            syncResult?.sync_id || syncResult?.message || syncResult,
          );
        } catch (err) {
          console.error(
            `❌ AI product sync failed for ${shop}:`,
            err,
          );
          if (syncJobId) {
            await prisma.syncJob
              .update({
                where: { id: syncJobId },
                data: {
                  aiDispatchFailedBatches: { increment: 1 },
                  aiError: err?.message || "AI product sync encountered an error",
                },
              })
              .then(async (updated) => {
                if (
                  updated.aiDispatchDone &&
                  (updated.aiSyncIds?.length || 0) === 0 &&
                  updated.aiDispatchFailedBatches >= (updated.aiTotalBatches || 0)
                ) {
                  await prisma.syncJob.update({
                    where: { id: syncJobId },
                    data: { aiStatus: "failed" },
                  });
                }
              })
              .catch(() => {});
          }
          throw err;
        }
        break;
      }

      case "filter-sync": {
        const { shop } = job.data;
        const store = await prisma.store.findUnique({
          where: { shop },
        });

        if (!store) return;
        await generateStoreFilters(store.id);

        break;
      }

      case "track-event": {
        const { type, productId, sessionId, shop } = job.data;

        const store = await prisma.store.findUnique({
          where: { shop },
        });

        if (!store) return;

        await prisma.event.create({
          data: {
            storeId: store.id,
            sessionId,
            type,
            productId: productId.toString(),
          },
        });

        break;
      }

      case "webhook-product-update":
      case "webhook-product-create": {
        const fallbackProduct = job.data.product;
        const shopifyProductId = String(fallbackProduct.shopifyProductId);
        const graphqlId =
          fallbackProduct.shopifyGraphqlId ||
          `gid://shopify/Product/${shopifyProductId}`;

        // 1. Get the "before" state
        const existing = await prisma.product.findUnique({
          where: {
            storeId_shopifyProductId: {
              storeId: store.id,
              shopifyProductId,
            },
          },
        });

        // 2. Fetch authoritative GraphQL product (metafields, availableForSale, plain description)
        let productPayload = null;
        try {
          const { admin } = await unauthenticated.admin(shop);
          productPayload = await fetchProductByGraphqlId(admin, graphqlId);
        } catch (graphqlErr) {
          console.warn(
            `Webhook GraphQL fetch failed for ${shop} product ${shopifyProductId}, using webhook payload:`,
            graphqlErr?.message || graphqlErr,
          );
        }

        if (!productPayload) {
          productPayload = existing
            ? mergeExistingMetafields(existing, fallbackProduct)
            : fallbackProduct;
        }

        // 3. Perform the Upsert
        const saved = await prisma.product.upsert({
          where: {
            storeId_shopifyProductId: {
              storeId: store.id,
              shopifyProductId,
            },
          },
          update: productPayload,
          create: { ...productPayload, storeId: store.id },
        });

        // 4. Filter Sync
        try {
          if (existing) {
            await updateFiltersForProductChange(existing, saved);
          } else {
            await addProductToFilters(saved);
          }
        } catch (filterError) {
          console.error("DB saved, but Filter Sync failed:", filterError);
        }

        // 5. Invalidate cached AI storefront results & sync/delete product in AI engine
        await invalidateAiCacheForShop(shop);

        if (process.env.AI_BASE_URL) {
          const aiProduct = normalizeAIProduct(saved);
          if (aiProduct) {
            await syncBatchWithRetry(shop, [aiProduct]);
          } else {
            await deleteProductInAI(shop, shopifyProductId).catch((err) => {
              if (err?.status !== 404) throw err;
            });
          }
          await invalidateAiCacheForShop(shop);
        }

        break;
      }

      // case "webhook-product-update": {
      //   const { product } = job.data;

      //   const oldProduct = await prisma.product.findUnique({
      //     where: {
      //       storeId_shopifyProductId: {
      //         shopifyProductId: product.id.toString(),
      //         storeId: store.id,
      //       },
      //     },
      //   });

      //   const normalized = normalizeWebhookProduct(product);

      //   const newProduct = await prisma.product.upsert({
      //     where: {
      //       storeId_shopifyProductId: {
      //         storeId: store.id,
      //         shopifyProductId: normalized.shopifyProductId.toString(),
      //       },
      //     },
      //     update: normalized,
      //     create: {
      //       ...normalized,
      //       storeId: store.id,
      //     },
      //   });

      //   if (oldProduct) {
      //     await updateFiltersForProductChange(oldProduct, newProduct);
      //   } else {
      //     await addProductToFilters(newProduct);
      //   }

      //   break;
      // }

      case "webhook-product-delete": {
        const deletedProductId = String(job.data.productId);
        const existing = await prisma.product.findUnique({
          where: {
            storeId_shopifyProductId: {
              storeId: store.id,
              shopifyProductId: deletedProductId,
            },
          },
        });

        if (existing) {
          await removeProductFromFilters(existing);
          await prisma.product.delete({
            where: {
              storeId_shopifyProductId: {
                storeId: store.id,
                shopifyProductId: deletedProductId,
              },
            },
          });
        }

        await invalidateAiCacheForShop(shop);

        if (process.env.AI_BASE_URL) {
          await deleteProductInAI(shop, deletedProductId).catch((err) => {
            if (err?.status !== 404) throw err;
          });
          await invalidateAiCacheForShop(shop);
        }

        break;
      }
    }
  },
  {
    connection: redis,
    concurrency: 5, // 🔥 IMPORTANT for scaling
  },
);

worker.on("completed", (job) => {
  console.log(`✅ Job done: ${job.name}, Job ID: ${job.id}`);
});

worker.on("failed", async (job, err) => {
  console.error(`❌ Failed: ${job?.name}`, err);

  const maxAttempts = job?.opts?.attempts ?? 1;
  if (
    job?.name === "product-sync" &&
    job.data?.syncJobId &&
    job.attemptsMade >= maxAttempts
  ) {
    await prisma.syncJob
      .update({
        where: { id: job.data.syncJobId },
        data: {
          failedProducts: { increment: 1 },
          status: "failed",
          error: err?.message || "Product sync job failed",
        },
      })
      .catch((updateErr) => {
        console.error("Failed to update SyncJob failure state:", updateErr);
      });
  }
});
