import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import { HttpError, ok, toFailureResponse } from "../lib/api.server";
import { fetchErpListings } from "../lib/erp-listing.server";
import {
  getPreferredProductMappingKey,
  getProductMappingKeyCandidates,
} from "../lib/product-mapping.server";
import {
  getAdminClient,
  graphqlRequest,
  throwOnUserErrors,
} from "../lib/shopify-admin.server";
import { authenticate } from "../shopify.server";

type InventorySetMutation = {
  inventorySetQuantities: {
    userErrors: Array<{ field?: string[]; message: string }>;
  };
};

type PullRequestBody = {
  listingId?: string;
  itemId?: string;
  vendor?: string;
  bypassAutoSync?: boolean;
};

function normalizeBodyValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

async function readPullRequestBody(request: Request): Promise<PullRequestBody> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";

  if (contentType.includes("application/json")) {
    try {
      return (await request.json()) as PullRequestBody;
    } catch {
      throw new HttpError(400, "INVALID_JSON", "Request body must be valid JSON.");
    }
  }

  if (
    contentType.includes("application/x-www-form-urlencoded") ||
    contentType.includes("multipart/form-data") ||
    contentType === ""
  ) {
    const formData = await request.formData();
    return {
      listingId: normalizeBodyValue(formData.get("listingId")),
      itemId: normalizeBodyValue(formData.get("itemId")),
      vendor: normalizeBodyValue(formData.get("vendor")),
      bypassAutoSync: formData.get("bypassAutoSync") === "true",
    };
  }

  throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "Unsupported request content type.");
}

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    if (request.method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST");
    }

    const { session } = await authenticate.admin(request);
    const shop = session.shop;
    const policy = await db.syncPolicy.findUnique({
      where: { shop },
    });

    if (policy && !policy.manualRefreshEnabled) {
      throw new HttpError(
        403,
        "MANUAL_SYNC_DISABLED",
        "Manual Sync is disabled in Auto-Sync Settings.",
      );
    }

    const body = await readPullRequestBody(request);
    const bypassAutoSync = body.bypassAutoSync === true;

    const listings = await fetchErpListings(shop, {
      listingId: normalizeBodyValue(body.listingId),
      itemId: normalizeBodyValue(body.itemId),
      vendor: normalizeBodyValue(body.vendor),
    });

    if (listings.length === 0) {
      throw new HttpError(404, "ERP_LISTINGS_EMPTY", "No inventory returned from ERP.");
    }

    const vendorCodes = Array.from(new Set(listings.map((item) => item.vendor)));
    const skuLookupKeys = Array.from(
      new Set(
        listings.flatMap((item) => {
          const keys = [item.itemCode, item.itemId].filter(
            (value): value is string => Boolean(value?.trim()),
          );
          return keys;
        }),
      ),
    );

    const [locationMaps, skuMappings, enabledProductMappings] = await Promise.all([
      db.warehouseLocationMap.findMany({
        where: { shop, erpWarehouseCode: { in: vendorCodes } },
      }),
      db.skuVariantMap.findMany({
        where: { shop, sku: { in: skuLookupKeys } },
      }),
      db.productPushMapping.findMany({
        where: {
          shop,
          enabled: true,
        },
        select: {
          listingId: true,
          mappedProductId: true,
        },
      }),
    ]);

    const locationMapByCode = new Map(locationMaps.map((item) => [item.erpWarehouseCode, item]));
    const skuMapByCode = new Map(skuMappings.map((item) => [item.sku, item]));
    const enabledProductKeys = new Set(
      enabledProductMappings
        .map((item) => item.listingId.trim())
        .filter((item) => item.length > 0),
    );
    const enabledProductIds = new Set(
      enabledProductMappings
        .map((item) => item.mappedProductId?.trim())
        .filter((item): item is string => Boolean(item)),
    );

    const missingVendors = new Set<string>();
    const missingSkus = new Set<string>();
    const skippedAutoSyncProducts = new Set<string>();
    const quantities = listings.flatMap((item) => {
      const skuMap =
        (item.itemCode ? skuMapByCode.get(item.itemCode) : undefined) ??
        skuMapByCode.get(item.itemId);
      const matchesEnabledKey = getProductMappingKeyCandidates(item).some((key) =>
        enabledProductKeys.has(key),
      );

      if (
        !bypassAutoSync &&
        !matchesEnabledKey &&
        !enabledProductIds.has(skuMap?.productId ?? "")
      ) {
        skippedAutoSyncProducts.add(
          getPreferredProductMappingKey(item) ?? item.itemId,
        );
        return [];
      }

      const locationMap = locationMapByCode.get(item.vendor);
      if (!locationMap) {
        missingVendors.add(item.vendor);
        return [];
      }

      if (!skuMap) {
        missingSkus.add(item.itemCode ?? item.itemId);
        return [];
      }

      return [
        {
          inventoryItemId: skuMap.inventoryItemId,
          locationId: locationMap.shopifyLocationId,
          quantity: item.quantity,
        },
      ];
    });

    const job = await db.syncJob.create({
      data: {
        shop,
        jobType: "INVENTORY_PUSH",
        trigger: "MANUAL",
        payload: {
          source: "erp_inventory_pull",
          filters: {
            listingId: normalizeBodyValue(body.listingId),
            itemId: normalizeBodyValue(body.itemId),
            vendor: normalizeBodyValue(body.vendor),
          },
          fetchedCount: listings.length,
        },
      },
    });

    if (quantities.length === 0) {
      await db.syncJob.update({
        where: { id: job.id },
        data: {
          status: "FAILED",
          errorMessage: "No valid vendor or SKU mappings found",
          summary: {
            vendors: vendorCodes,
            fetchedCount: listings.length,
            missingVendors: Array.from(missingVendors),
            missingSkus: Array.from(missingSkus),
            skippedAutoSyncProducts: Array.from(skippedAutoSyncProducts),
          },
          finishedAt: new Date(),
        },
      });

      throw new HttpError(
        400,
        "ERP_PULL_MAPPING_NOT_FOUND",
        "No valid vendor or SKU mappings found for pulled ERP inventory.",
        {
          vendors: vendorCodes,
          missingVendors: Array.from(missingVendors),
          missingSkus: Array.from(missingSkus),
          skippedAutoSyncProducts: Array.from(skippedAutoSyncProducts),
        },
      );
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

    const summary = {
      vendors: vendorCodes,
      fetchedCount: listings.length,
      syncedCount: quantities.length,
      missingVendors: Array.from(missingVendors),
      missingSkus: Array.from(missingSkus),
      skippedAutoSyncProducts: Array.from(skippedAutoSyncProducts),
    };

    await db.syncJob.update({
      where: { id: job.id },
      data: {
        status: "SUCCESS",
        summary,
        finishedAt: new Date(),
      },
    });

    return ok({
      jobId: job.id,
      ...summary,
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
