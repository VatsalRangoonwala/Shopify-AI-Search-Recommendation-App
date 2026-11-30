import prisma from "../db.server.js";
import { authenticate } from "../shopify.server.js";
import { generateStoreFilters } from "../services/filter.service.js";

export const loader = async ({ request }) => {
  try {
    const { session } = await authenticate.admin(request);

    const store = await prisma.store.findUnique({
      where: { shop: session.shop },
      select: { id: true },
    });

    if (!store) {
      return Response.json(
        { success: false, error: "Store not found" },
        { status: 404 },
      );
    }

    await generateStoreFilters(store.id);

    return { success: true };
  } catch (error) {
    console.error("Update Filter Error:", error);
    return Response.json(
      { success: false, error: "Something went wrong while updating filter" },
      { status: 500 },
    );
  }
};
