import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import { HttpError, ok, toFailureResponse } from "../lib/api.server";
import { fetchErpListings } from "../lib/erp-listing.server";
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

    const body = await readPullRequestBody(request);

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

    const [locationMaps, skuMappings] = await Promise.all([
      db.warehouseLocationMap.findMany({
        where: { shop, erpWarehouseCode: { in: vendorCodes } },
      }),
      db.skuVariantMap.findMany({
        where: { shop, sku: { in: skuLookupKeys } },
      }),
    ]);

    const locationMapByCode = new Map(locationMaps.map((item) => [item.erpWarehouseCode, item]));
    const skuMapByCode = new Map(skuMappings.map((item) => [item.sku, item]));

    const missingVendors = new Set<string>();
    const missingSkus = new Set<string>();
    const quantities = listings.flatMap((item) => {
      const locationMap = locationMapByCode.get(item.vendor);
      if (!locationMap) {
        missingVendors.add(item.vendor);
        return [];
      }

      const skuMap =
        (item.itemCode ? skuMapByCode.get(item.itemCode) : undefined) ??
        skuMapByCode.get(item.itemId);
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
            fetchedCount: listings.length,
            missingVendors: Array.from(missingVendors),
            missingSkus: Array.from(missingSkus),
          },
          finishedAt: new Date(),
        },
      });

      throw new HttpError(
        400,
        "ERP_PULL_MAPPING_NOT_FOUND",
        "No valid vendor or SKU mappings found for pulled ERP inventory.",
        {
          missingVendors: Array.from(missingVendors),
          missingSkus: Array.from(missingSkus),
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
      fetchedCount: listings.length,
      syncedCount: quantities.length,
      missingVendors: Array.from(missingVendors),
      missingSkus: Array.from(missingSkus),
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
