import prisma from "../db.server.js";
import { authenticate } from "../shopify.server.js";
import { resolveSyncJobStatus } from "../services/syncStatus.service.js";

export const loader = async ({ request }) => {
  const { session } = await authenticate.admin(request);

  const store = await prisma.store.findUnique({
    where: { shop: session.shop },
    select: { id: true },
  });

  if (!store) {
    return Response.json({ error: "Store not found" }, { status: 404 });
  }

  const url = new URL(request.url);
  const jobId = url.searchParams.get("jobId");

  const job = jobId
    ? await prisma.syncJob.findFirst({
        where: { id: jobId, storeId: store.id },
      })
    : await prisma.syncJob.findFirst({
        where: { storeId: store.id },
        orderBy: { createdAt: "desc" },
      });

  const resolved = await resolveSyncJobStatus(session.shop, job);
  return Response.json(resolved);
};
