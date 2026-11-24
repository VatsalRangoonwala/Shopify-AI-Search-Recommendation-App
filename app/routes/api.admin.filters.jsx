import prisma from "../db.server.js";
import { authenticate } from "../shopify.server.js";
import { registerAttributeInAI } from "../services/ai.service.js";

// Core default indexes already configured on onboard:
const CORE_ATTRIBUTES = new Set([
  "product_id",
  "id",
  "brand",
  "vendor",
  "category",
  "producttype",
  "product_type",
  "tags",
  "tag",
  "price",
  "minprice",
  "maxprice",
  "minprice,maxprice",
  "min_price",
  "max_price",
  "is_available",
  "availableforsale",
  "availability",
  "status",
]);

function isCoreAttribute(filter) {
  if (filter.source === "system") return true;
  const key = String(filter.key || "").toLowerCase();
  const sourceField = String(filter.sourceField || "").toLowerCase();
  if (CORE_ATTRIBUTES.has(key) || CORE_ATTRIBUTES.has(sourceField)) return true;
  if (key.includes("price") || sourceField.includes("price")) return true;
  if (key.includes("vendor") || sourceField.includes("vendor")) return true;
  if (key.includes("producttype") || sourceField.includes("producttype")) return true;
  return false;
}

function mapFilterToAiType(filter) {
  const vType = String(filter.valueType || "").toLowerCase();
  if (vType === "number" || vType === "range" || vType === "float") {
    return "float";
  }
  if (vType === "integer" || vType === "int") {
    return "integer";
  }
  if (vType === "boolean" || vType === "bool") {
    return "boolean";
  }
  return "keyword";
}

export const action = async ({ request }) => {
  try {
    const { session } = await authenticate.admin(request);
    const { filterIds = [] } = await request.json();

    if (!Array.isArray(filterIds) || filterIds.length === 0) {
      return Response.json(
        { success: false, error: "filterIds is required" },
        { status: 400 },
      );
    }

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

    const existingFilters = await prisma.filter.findMany({
      where: { storeId: store.id },
      select: {
        id: true,
        key: true,
        label: true,
        source: true,
        sourceField: true,
        valueType: true,
      },
    });

    const validFiltersMap = new Map(existingFilters.map((f) => [f.id, f]));
    const selectedIds = filterIds.filter((id) => validFiltersMap.has(id));
    const unselectedIds = existingFilters
      .filter((f) => !selectedIds.includes(f.id))
      .map((f) => f.id);

    await prisma.$transaction([
      prisma.filter.updateMany({
        where: { storeId: store.id, id: { in: selectedIds } },
        data: { status: "selected", isVisible: true },
      }),
      prisma.filter.updateMany({
        where: { storeId: store.id, id: { in: unselectedIds } },
        data: { status: "detected", isVisible: false },
      }),
    ]);

    // Dynamically register ONLY user-selected custom attributes in AI engine
    const selectedFilters = selectedIds
      .map((id) => validFiltersMap.get(id))
      .filter(Boolean);

    console.log(
      `ℹ️ Processing ${selectedFilters.length} selected filter(s) for ${session.shop}`,
    );

    const failedAttributes = [];
    for (const filter of selectedFilters) {
      if (isCoreAttribute(filter)) {
        console.log(
          `ℹ️ Skipping core attribute '${filter.label}' (key: ${filter.key}, sourceField: ${filter.sourceField}) - automatically indexed by AI engine on onboard`,
        );
        continue; // Skip core fields already indexed by default
      }

      // Sanitize attribute name for AI engine regex ^[a-zA-Z0-9_]{1,64}$
      const rawName = filter.sourceField || filter.key || "";
      const attributeName = rawName
        .replace(/[^a-zA-Z0-9_]/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 64);

      if (!attributeName || CORE_ATTRIBUTES.has(attributeName.toLowerCase())) {
        continue;
      }

      const aiType = mapFilterToAiType(filter);
      try {
        console.log(
          `🚀 Calling POST /admin/${session.shop}/attributes for custom attribute '${attributeName}' (${aiType})`,
        );
        await registerAttributeInAI(session.shop, attributeName, aiType);
        console.log(
          `✅ Registered user-selected filter '${attributeName}' (${aiType}) in AI for ${session.shop}`,
        );
      } catch (attrErr) {
        console.error(
          `⚠️ Failed to register attribute '${attributeName}' in AI:`,
          attrErr,
        );
        failedAttributes.push({ attribute: attributeName, error: attrErr.message });
      }
    }

    if (failedAttributes.length > 0) {
      const errorMsg = `Failed to register attributes in AI: ${failedAttributes
        .map((f) => `${f.attribute} (${f.error})`)
        .join("; ")}`;
      return Response.json(
        { success: false, error: errorMsg },
        { status: 500 },
      );
    }

    return Response.json({ success: true });
  } catch (error) {
    console.error("Update Filter Error:", error);
    return Response.json(
      { success: false, error: "Something went wrong while updating filter" },
      { status: 500 },
    );
  }
};
export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);

  const store = await prisma.store.findUnique({
    where: { shop: session.shop },
  });

  const filters = await prisma.filter.findMany({
    where: { storeId: store.id },
    orderBy: [{ label: "asc" }],
  });

  return { filters };
};
