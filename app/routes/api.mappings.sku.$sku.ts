import type { LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import {
  HttpError,
  ok,
  requireErpAuth,
  requireShopDomain,
  toFailureResponse,
} from "../lib/api.server";

export const loader = async ({ request, params }: LoaderFunctionArgs) => {
  try {
    if (request.method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET");
    }
    requireErpAuth(request);
    const shop = requireShopDomain(request);
    const sku = params.sku?.trim();
    if (!sku) {
      throw new HttpError(400, "MISSING_SKU", "sku path parameter is required");
    }

    const mapping = await db.skuVariantMap.findUnique({
      where: {
        shop_sku: {
          shop,
          sku,
        },
      },
    });

    if (!mapping) {
      throw new HttpError(404, "SKU_MAPPING_NOT_FOUND", `SKU ${sku} not mapped`);
    }

    return ok(mapping);
  } catch (error) {
    return toFailureResponse(error);
  }
};
