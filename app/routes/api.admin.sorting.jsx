import prisma from "../db.server.js";
import { authenticate } from "../shopify.server.js";
import { seedSorting } from "../services/sorting.seed.js";

export const action = async ({ request }) => {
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

    await seedSorting(session.shop);

    const body = await request.json();
    const sortOrder = Array.isArray(body?.sortOrder) ? body.sortOrder : [];
    const sortOptionsEnabled = body?.sortOptionsEnabled ?? {};
    const defaultSort =
      typeof body?.defaultSort === "string" ? body.defaultSort : sortOrder[0];

    if (sortOrder.length === 0) {
      return Response.json(
        { success: false, error: "Invalid data: sortOrder is required" },
        { status: 400 },
      );
    }

    const orderedSorts = [
      defaultSort,
      ...sortOrder.filter((sortId) => sortId !== defaultSort),
    ];

    await prisma.$transaction(
      orderedSorts.map((sortId, index) =>
        prisma.sorting.updateMany({
          where: {
            storeId: store.id,
            name: sortId,
          },
          data: {
            position: index + 1,
            isActive: Boolean(sortOptionsEnabled[sortId]),
          },
        }),
      ),
    );

    return Response.json({ success: true });
  } catch (error) {
    console.error("Update Sorting Error:", error);
    return Response.json(
      { success: false, error: error.message || "Failed to update sorting" },
      { status: 500 },
    );
  }
};
