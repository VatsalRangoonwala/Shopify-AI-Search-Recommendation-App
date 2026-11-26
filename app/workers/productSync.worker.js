import { Worker } from "bullmq";
import { redis } from "../config/redis.js";
import prisma from "../db.server.js";
import {
  addProductToFilters,
  generateStoreFilters,
  removeProductFromFilters,
  updateFiltersForProductChange,
} from "../services/filter.service.js";
import {
  fetchProductType,
  normalizeWebhookProduct,
} from "../services/product.service.js";
import {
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
        const { storeId, allType } = job.data;
        if (!process.env.AI_BASE_URL) {
          console.warn("⚠️ AI_BASE_URL is not set. Skipping normalize-attributes.");
          break;
        }

        const categories = (allType || []).filter(
          (t) => typeof t === "string" && t.trim().length > 0,
        );

        if (!categories.length) {
          console.log("ℹ️ No valid categories to normalize.");
          break;
        }

        try {
          const response = await fetch(
            `${process.env.AI_BASE_URL}/utils/normalize-attributes`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                attributes: {
                  category: categories,
                },
              }),
            },
          );

          if (!response.ok) {
            const errText = await response.text();
            console.error(
              `❌ Failed to normalize attributes (${response.status}):`,
              errText,
            );
            break;
          }

          const data = await response.json();
          const categoryGroups =
            data?.normalized_groups?.category || data?.normalized_groups || null;

          if (categoryGroups && Object.keys(categoryGroups).length > 0) {
            await prisma.normalizedValue.upsert({
              where: {
                storeId,
              },
              update: {
                productType: categoryGroups,
              },
              create: {
                storeId,
                productType: categoryGroups,
              },
            });
            console.log(`✅ Normalized categories updated for storeId: ${storeId}`);
          }
        } catch (err) {
          console.error("❌ Error calling /utils/normalize-attributes:", err);
        }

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
            updated.processed >= updated.totalProducts &&
            updated.totalProducts > 0 &&
            updated.aiDispatchDone
          ) {
            await prisma.syncJob.update({
              where: { id: syncJobId },
              data: { status: "completed" },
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
          if (syncJobId && syncResult?.sync_id) {
            await prisma.syncJob.update({
              where: { id: syncJobId },
              data: {
                aiSyncIds: { push: syncResult.sync_id },
                aiStatus: "processing",
              },
            });
          }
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
                  aiStatus: "failed",
                  aiError: err?.message || "AI product sync encountered an error",
                },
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
        const normalized = job.data.product;

        // 1. Get the "before" state
        const existing = await prisma.product.findUnique({
          where: {
            storeId_shopifyProductId: {
              storeId: store.id,
              shopifyProductId: normalized.shopifyProductId,
            },
          },
        });

        // 2. Perform the Upsert
        const saved = await prisma.product.upsert({
          where: {
            storeId_shopifyProductId: {
              storeId: store.id,
              shopifyProductId: normalized.shopifyProductId,
            },
          },
          update: normalized,
          create: { ...normalized, storeId: store.id },
        });

        // 3. Logic Branching
        try {
          if (existing) {
            await updateFiltersForProductChange(existing, saved);
          } else {
            await addProductToFilters(saved);
          }
        } catch (filterError) {
          console.error("DB saved, but Filter Sync failed:", filterError);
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
        const existing = await prisma.product.findUnique({
          where: {
            storeId_shopifyProductId: {
              storeId: store.id,
              shopifyProductId: String(job.data.productId),
            },
          },
        });

        if (!existing) break;

        await removeProductFromFilters(existing);
        await prisma.product.delete({
          where: {
            storeId_shopifyProductId: {
              storeId: store.id,
              shopifyProductId: String(job.data.productId),
            },
          },
        });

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

worker.on("failed", (job, err) => {
  console.error(`❌ Failed: ${job.name}`, err);
});
