import prisma from "../db.server.js";
import { authenticate } from "../shopify.server.js";
import {
  DEFAULT_DIVERSITY_PENALTY,
  normalizeDiversity,
} from "../utils/personalizationConfig.js";

export const action = async ({ request }) => {
  const { session } = await authenticate.admin(request);
  const body = await request.json();

  const { diversity } = body;

  const store = await prisma.store.findUnique({
    where: {
      shop: session.shop,
    },
  });

  if (!store) {
    return Response.json({ error: "Store not found" }, { status: 404 });
  }

  await prisma.store.update({
    where: {
      id: store.id,
    },
    data: {
      diversity: normalizeDiversity(diversity, DEFAULT_DIVERSITY_PENALTY),
    },
  });

  return { success: true };
};
