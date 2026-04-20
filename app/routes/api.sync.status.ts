import type { LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import { HttpError, ok, requireErpAuth, requireShopDomain, toFailureResponse } from "../lib/api.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    if (request.method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET");
    }
    requireErpAuth(request);
    const shop = requireShopDomain(request);

    const url = new URL(request.url);
    const rawLimit = Number(url.searchParams.get("limit") ?? "20");
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 20;

    const [policy, latestJobs, cursors] = await Promise.all([
      db.syncPolicy.findUnique({ where: { shop } }),
      db.syncJob.findMany({
        where: { shop },
        orderBy: { startedAt: "desc" },
        take: limit,
      }),
      db.syncCursor.findMany({ where: { shop } }),
    ]);

    return ok({
      policy,
      cursors,
      jobs: latestJobs,
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
