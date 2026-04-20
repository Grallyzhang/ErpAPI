import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import {
  HttpError,
  ok,
  readAuthedJson,
  requireShopDomain,
  toFailureResponse,
} from "../lib/api.server";

type BulkMappingBody = {
  mappings: Array<{
    sku: string;
    productId: string;
    variantId: string;
    inventoryItemId: string;
    barcode?: string;
    variantTitle?: string;
  }>;
};

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    if (request.method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST");
    }

    const shop = requireShopDomain(request);
    const body = await readAuthedJson<BulkMappingBody>(request);
    if (!Array.isArray(body.mappings) || body.mappings.length === 0) {
      throw new HttpError(400, "EMPTY_MAPPINGS", "mappings must be non-empty");
    }

    const results = await Promise.all(
      body.mappings.map((item) =>
        db.skuVariantMap.upsert({
          where: { shop_sku: { shop, sku: item.sku } },
          update: {
            productId: item.productId,
            variantId: item.variantId,
            inventoryItemId: item.inventoryItemId,
            barcode: item.barcode,
            variantTitle: item.variantTitle,
          },
          create: {
            shop,
            sku: item.sku,
            productId: item.productId,
            variantId: item.variantId,
            inventoryItemId: item.inventoryItemId,
            barcode: item.barcode,
            variantTitle: item.variantTitle,
          },
        }),
      ),
    );

    return ok({
      upserted: results.length,
      skus: results.map((item) => item.sku),
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
