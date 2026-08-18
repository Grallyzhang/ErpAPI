import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import {
  HttpError,
  ok,
  readAuthedJson,
  requireShopDomain,
  toFailureResponse,
} from "../lib/api.server";
import {
  getAdminClient,
  graphqlRequest,
  throwOnUserErrors,
} from "../lib/shopify-admin.server";

type InventorySyncBody = {
  locationCode: string;
  items: Array<{
    sku: string;
    available: number;
  }>;
};

type InventorySetMutation = {
  inventorySetQuantities: {
    userErrors: Array<{ field?: string[]; message: string }>;
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    if (request.method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST");
    }

    const shop = requireShopDomain(request);
    const body = await readAuthedJson<InventorySyncBody>(request);
    const policy = await db.syncPolicy.findUnique({
      where: { shop },
    });

    if (policy && !policy.realtimeEnabled) {
      throw new HttpError(
        403,
        "AUTO_SYNC_DISABLED",
        "Auto Sync is disabled in Auto-Sync Settings.",
      );
    }

    if (!body.locationCode?.trim()) {
      throw new HttpError(
        400,
        "INVALID_LOCATION_CODE",
        "locationCode is required",
      );
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new HttpError(400, "EMPTY_ITEMS", "items must be a non-empty array");
    }

    const locationMap = await db.warehouseLocationMap.findUnique({
      where: {
        shop_erpWarehouseCode: {
          shop,
          erpWarehouseCode: body.locationCode,
        },
      },
    });

    if (!locationMap) {
      throw new HttpError(
        400,
        "WAREHOUSE_MAPPING_NOT_FOUND",
        `No Shopify location mapping found for ${body.locationCode}`,
      );
    }

    const skuList = body.items.map((item) => item.sku);
    const [skuMappings, enabledProductMappings] = await Promise.all([
      db.skuVariantMap.findMany({
        where: {
          shop,
          sku: { in: skuList },
        },
      }),
      db.productPushMapping.findMany({
        where: {
          shop,
          enabled: true,
        },
        select: {
          mappedProductId: true,
        },
      }),
    ]);
    const mappingBySku = new Map(skuMappings.map((m) => [m.sku, m]));
    const enabledProductIds = new Set(
      enabledProductMappings
        .map((item) => item.mappedProductId?.trim())
        .filter((item): item is string => Boolean(item)),
    );

    const missingSkus: string[] = [];
    const skippedAutoSyncSkus: string[] = [];
    const quantities = body.items.flatMap((item) => {
      const mapping = mappingBySku.get(item.sku);
      if (!mapping) {
        missingSkus.push(item.sku);
        return [];
      }
      if (!enabledProductIds.has(mapping.productId)) {
        skippedAutoSyncSkus.push(item.sku);
        return [];
      }
      return [
        {
          inventoryItemId: mapping.inventoryItemId,
          locationId: locationMap.shopifyLocationId,
          quantity: item.available,
        },
      ];
    });

    const job = await db.syncJob.create({
      data: {
        shop,
        jobType: "INVENTORY_PUSH",
        trigger: "ERP",
        payload: body,
      },
    });

    if (quantities.length === 0) {
      await db.syncJob.update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          errorMessage: "No valid SKU mappings found",
          summary: { locationCode: body.locationCode, missingSkus, skippedAutoSyncSkus },
          finishedAt: new Date(),
        },
      });
      throw new HttpError(400, "SKU_MAPPING_NOT_FOUND", "No valid SKU mappings found", {
        locationCode: body.locationCode,
        missingSkus,
        skippedAutoSyncSkus,
      });
    }

    const admin = await getAdminClient(shop);
    const data = await graphqlRequest<InventorySetMutation>(
      admin,
      `#graphql
      mutation inventorySet($input: InventorySetQuantitiesInput!) {
        inventorySetQuantities(input: $input) {
          userErrors {
            field
            message
          }
        }
      }`,
      {
        input: {
          name: "available",
          reason: "correction",
          ignoreCompareQuantity: true,
          quantities,
        },
      },
    );

    throwOnUserErrors(data.inventorySetQuantities.userErrors);

    await db.syncJob.update({
      where: { id: job.id },
      data: {
        status: "SUCCESS",
        summary: {
          locationCode: body.locationCode,
          syncedCount: quantities.length,
          missingSkus,
          skippedAutoSyncSkus,
        },
        finishedAt: new Date(),
      },
    });

    return ok({
      jobId: job.id,
      locationCode: body.locationCode,
      syncedCount: quantities.length,
      missingSkus,
      skippedAutoSyncSkus,
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
