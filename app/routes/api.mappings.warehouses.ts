import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import {
  HttpError,
  ok,
  readAuthedJson,
  requireErpAuth,
  requireShopDomain,
  toFailureResponse,
} from "../lib/api.server";

type WarehouseMapBody = {
  mappings: Array<{
    erpWarehouseCode: string;
    shopifyLocationId: string;
    shopifyName?: string;
    isPrimary?: boolean;
  }>;
};

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    if (request.method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET");
    }
    requireErpAuth(request);
    const shop = requireShopDomain(request);
    const mappings = await db.warehouseLocationMap.findMany({
      where: { shop },
      orderBy: { erpWarehouseCode: "asc" },
    });
    return ok(mappings);
  } catch (error) {
    return toFailureResponse(error);
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    if (request.method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST");
    }
    const shop = requireShopDomain(request);
    const body = await readAuthedJson<WarehouseMapBody>(request);
    if (!Array.isArray(body.mappings) || body.mappings.length === 0) {
      throw new HttpError(400, "EMPTY_MAPPINGS", "mappings must be non-empty");
    }

    const upserted = await Promise.all(
      body.mappings.map((item) =>
        db.warehouseLocationMap.upsert({
          where: {
            shop_erpWarehouseCode: {
              shop,
              erpWarehouseCode: item.erpWarehouseCode,
            },
          },
          update: {
            shopifyLocationId: item.shopifyLocationId,
            shopifyName: item.shopifyName,
            isPrimary: item.isPrimary ?? false,
          },
          create: {
            shop,
            erpWarehouseCode: item.erpWarehouseCode,
            shopifyLocationId: item.shopifyLocationId,
            shopifyName: item.shopifyName,
            isPrimary: item.isPrimary ?? false,
          },
        }),
      ),
    );

    return ok({
      upsertedCount: upserted.length,
      mappings: upserted,
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
