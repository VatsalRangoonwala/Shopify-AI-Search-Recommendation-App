export default {
  // Allow only official Shopify admin and merchant store domains to submit actions to embedded UI routes
  allowedActionOrigins: [
    "admin.shopify.com",
    "*.myshopify.com",
    "*.shopify.com",
    "*.spin.dev",
  ],
};
