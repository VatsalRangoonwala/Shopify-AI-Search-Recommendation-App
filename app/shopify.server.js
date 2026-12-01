import "@shopify/shopify-app-react-router/adapters/node";
import {
  ApiVersion,
  AppDistribution,
  shopifyApp,
} from "@shopify/shopify-app-react-router/server";
import { PrismaSessionStorage } from "@shopify/shopify-app-session-storage-prisma";
import prisma from "./db.server.js";
import { seedSorting } from "./services/sorting.seed.js";

const appUrl = process.env.SHOPIFY_APP_URL || process.env.APP_URL || "";

async function runAdminGraphql(admin, query, variables = {}) {
  const response = await admin.graphql(query, { variables });
  const payload = await response.json();

  if (payload.errors?.length) {
    throw new Error(payload.errors.map(({ message }) => message).join(", "));
  }

  return payload.data;
}

function assertNoUserErrors(
  userErrors = [],
  context = "Shopify Admin GraphQL",
) {
  if (!userErrors.length) return;

  const message = userErrors
    .map(({ field, message: errorMessage }) =>
      field?.length ? `${field.join(".")}: ${errorMessage}` : errorMessage,
    )
    .join(", ");

  throw new Error(`${context} failed: ${message}`);
}

function isMissingWebPixelError(error) {
  return error?.message?.includes("No web pixel was found for this app.");
}

const syncedPixelEndpoints = new Map();

function parseWebPixelSettings(rawSettings) {
  if (!rawSettings) return {};
  if (typeof rawSettings === "object") return rawSettings;
  try {
    return JSON.parse(rawSettings);
  } catch {
    return {};
  }
}

async function enableTrackingPixel(admin, shop) {
  const normalizedAppUrl = appUrl.replace(/\/+$/, "");
  const targetEndpoint = `${normalizedAppUrl}/api/events`;
  const webPixel = {
    settings: JSON.stringify({
      shopDomain: shop,
      apiEndpoint: targetEndpoint,
    }),
  };

  let data = { webPixel: null };

  try {
    data = await runAdminGraphql(
      admin,
      `#graphql
        query {
          webPixel {
            id
            settings
          }
        }
      `,
    );
  } catch (error) {
    if (!isMissingWebPixelError(error)) {
      throw error;
    }
  }

  if (data.webPixel?.id) {
    const currentSettings = parseWebPixelSettings(data.webPixel.settings);
    if (
      currentSettings.shopDomain === shop &&
      currentSettings.apiEndpoint === targetEndpoint
    ) {
      syncedPixelEndpoints.set(shop, normalizedAppUrl);
      return data.webPixel;
    }

    const updateData = await runAdminGraphql(
      admin,
      `#graphql
        mutation webPixelUpdate($id: ID!, $webPixel: WebPixelInput!) {
          webPixelUpdate(id: $id, webPixel: $webPixel) {
            webPixel {
              id
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      { id: data.webPixel.id, webPixel },
    );

    assertNoUserErrors(updateData.webPixelUpdate.userErrors, "webPixelUpdate");
    syncedPixelEndpoints.set(shop, normalizedAppUrl);

    return updateData.webPixelUpdate.webPixel;
  }

  const createData = await runAdminGraphql(
    admin,
    `#graphql
      mutation WebPixelCreate($webPixel: WebPixelInput!) {
        webPixelCreate(webPixel: $webPixel) {
          webPixel {
            id
            settings
          }
          userErrors {
            field
            message
            code
          }
        }
      }
    `,
    { webPixel },
  );

  assertNoUserErrors(createData.webPixelCreate.userErrors, "webPixelCreate");
  syncedPixelEndpoints.set(shop, normalizedAppUrl);

  return createData.webPixelCreate.webPixel;
}

export async function ensureTrackingPixelSynced(admin, shop) {
  if (!admin || !shop || !appUrl) return null;
  const normalizedAppUrl = appUrl.replace(/\/+$/, "");
  if (syncedPixelEndpoints.get(shop) === normalizedAppUrl) {
    return null;
  }

  try {
    return await enableTrackingPixel(admin, shop);
  } catch (error) {
    console.error(`⚠️ Failed to sync tracking pixel for ${shop}:`, error.message);
    return null;
  }
}

const PRODUCT_WEBHOOK_TOPICS = [
  { topic: "PRODUCTS_CREATE", callbackPath: "/webhooks/products/create" },
  { topic: "PRODUCTS_UPDATE", callbackPath: "/webhooks/products/update" },
  { topic: "PRODUCTS_DELETE", callbackPath: "/webhooks/products/delete" },
];

async function listProductWebhookSubscriptions(admin) {
  const data = await runAdminGraphql(
    admin,
    `#graphql
      query ListProductWebhooks($topics: [WebhookSubscriptionTopic!]) {
        webhookSubscriptions(first: 20, topics: $topics) {
          edges {
            node {
              id
              topic
              endpoint {
                __typename
                ... on WebhookHttpEndpoint {
                  callbackUrl
                }
              }
            }
          }
        }
      }
    `,
    { topics: PRODUCT_WEBHOOK_TOPICS.map(({ topic }) => topic) },
  );

  return (data?.webhookSubscriptions?.edges || []).map((edge) => edge.node);
}

async function ensureProductWebhookSubscriptions(admin) {
  if (!appUrl) {
    throw new Error(
      "Missing SHOPIFY_APP_URL/APP_URL. Cannot register webhook subscriptions.",
    );
  }

  const normalizedBaseUrl = appUrl.replace(/\/+$/, "");
  const existing = await listProductWebhookSubscriptions(admin);
  const existingByTopic = new Map();
  for (const sub of existing) {
    if (!existingByTopic.has(sub.topic)) {
      existingByTopic.set(sub.topic, sub);
    }
  }

  for (const { topic, callbackPath } of PRODUCT_WEBHOOK_TOPICS) {
    const targetUrl = `${normalizedBaseUrl}${callbackPath}`;
    const current = existingByTopic.get(topic);
    const currentUrl =
      current?.endpoint?.__typename === "WebhookHttpEndpoint"
        ? current.endpoint.callbackUrl
        : null;

    if (current && currentUrl === targetUrl) {
      continue;
    }

    if (current?.id) {
      const updateData = await runAdminGraphql(
        admin,
        `#graphql
          mutation UpdateWebhook($id: ID!, $webhookSubscription: WebhookSubscriptionInput!) {
            webhookSubscriptionUpdate(
              id: $id
              webhookSubscription: $webhookSubscription
            ) {
              webhookSubscription {
                id
              }
              userErrors {
                field
                message
              }
            }
          }
        `,
        {
          id: current.id,
          webhookSubscription: {
            callbackUrl: targetUrl,
            format: "JSON",
          },
        },
      );

      const updateErrors = updateData.webhookSubscriptionUpdate.userErrors || [];
      const remainingUpdateErrors = updateErrors.filter(
        (err) => !err?.message?.toLowerCase().includes("already been taken"),
      );
      assertNoUserErrors(
        remainingUpdateErrors,
        `webhookSubscriptionUpdate(${topic})`,
      );
      continue;
    }

    const createData = await runAdminGraphql(
      admin,
      `#graphql
        mutation RegisterWebhook($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
          webhookSubscriptionCreate(
            topic: $topic
            webhookSubscription: $webhookSubscription
          ) {
            webhookSubscription {
              id
            }
            userErrors {
              field
              message
            }
          }
        }
      `,
      {
        topic,
        webhookSubscription: {
          callbackUrl: targetUrl,
          format: "JSON",
        },
      },
    );

    const userErrors = createData.webhookSubscriptionCreate.userErrors || [];
    const remainingErrors = userErrors.filter(
      (err) => !err?.message?.toLowerCase().includes("already been taken"),
    );
    assertNoUserErrors(remainingErrors, `webhookSubscriptionCreate(${topic})`);
  }
}

const shopify = shopifyApp({
  apiKey: process.env.SHOPIFY_API_KEY,
  apiSecretKey: process.env.SHOPIFY_API_SECRET || "",
  apiVersion: ApiVersion.October25,
  scopes: process.env.SCOPES?.split(","),
  appUrl,
  authPathPrefix: "/auth",
  sessionStorage: new PrismaSessionStorage(prisma),
  distribution: AppDistribution.AppStore,
  future: {
    expiringOfflineAccessTokens: true,
  },
  ...(process.env.SHOP_CUSTOM_DOMAIN
    ? { customShopDomains: [process.env.SHOP_CUSTOM_DOMAIN] }
    : {}),

  hooks: {
    afterAuth: async ({ session, admin }) => {
      const { shop, accessToken } = session;

      // Save store
      await prisma.store.upsert({
        where: { shop },
        update: { accessToken },
        create: {
          shop,
          accessToken,
        },
      });

      await seedSorting(shop);
      try {
        await enableTrackingPixel(admin, shop);
        console.log(`Pixel enabled successfully for ${shop}`);
      } catch (error) {
        console.error(`⚠️ Failed to enable pixel for ${shop}:`, error.message);
        // App installation continues even if pixel fails
      }

      // Register Webhooks idempotently
      await ensureProductWebhookSubscriptions(admin);
    },
  },
});

export default shopify;
export const apiVersion = ApiVersion.October25;
export const addDocumentResponseHeaders = shopify.addDocumentResponseHeaders;
export const authenticate = shopify.authenticate;
export const unauthenticated = shopify.unauthenticated;
export const login = shopify.login;
export const registerWebhooks = shopify.registerWebhooks;
export const sessionStorage = shopify.sessionStorage;
