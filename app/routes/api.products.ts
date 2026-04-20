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

type ProductVariantInput = {
  sku: string;
  price?: string;
  barcode?: string;
  inventory?: {
    locationCode: string;
    available: number;
  };
};

type ProductUpsertBody = {
  title: string;
  status?: "ACTIVE" | "DRAFT" | "ARCHIVED";
  vendor?: string;
  productType?: string;
  tags?: string[];
  variants: ProductVariantInput[];
};

type ProductCreateMutation = {
  productCreate: {
    product: {
      id: string;
      variants: {
        edges: Array<{
          node: {
            id: string;
            sku: string | null;
            title: string;
            inventoryItem: { id: string };
          };
        }>;
      };
    } | null;
    userErrors: Array<{ field?: string[]; message: string }>;
  };
};

type ProductVariantsBulkUpdateMutation = {
  productVariantsBulkUpdate: {
    productVariants: Array<{
      id: string;
      sku: string | null;
      title: string;
      inventoryItem: { id: string };
    }>;
    userErrors: Array<{ field?: string[]; message: string }>;
  };
};

type ProductVariantsBulkCreateMutation = {
  productVariantsBulkCreate: {
    productVariants: Array<{
      id: string;
      sku: string | null;
      title: string;
      inventoryItem: { id: string };
    }>;
    userErrors: Array<{ field?: string[]; message: string }>;
  };
};

type ProductUpdateMutation = {
  productUpdate: {
    userErrors: Array<{ field?: string[]; message: string }>;
  };
};

type InventorySetMutation = {
  inventorySetQuantities: {
    userErrors: Array<{ field?: string[]; message: string }>;
  };
};

async function setInitialInventory(
  shop: string,
  admin: Awaited<ReturnType<typeof getAdminClient>>,
  pairs: Array<{
    inventoryItemId: string;
    locationCode: string;
    available: number;
  }>,
) {
  if (!pairs.length) return { synced: 0, skipped: [] as string[] };
  const locationCodes = [...new Set(pairs.map((item) => item.locationCode))];
  const maps = await db.warehouseLocationMap.findMany({
    where: { shop, erpWarehouseCode: { in: locationCodes } },
  });
  const mapByCode = new Map(maps.map((m) => [m.erpWarehouseCode, m]));

  const skipped: string[] = [];
  const quantities = pairs.flatMap((item) => {
    const map = mapByCode.get(item.locationCode);
    if (!map) {
      skipped.push(item.locationCode);
      return [];
    }
    return [
      {
        inventoryItemId: item.inventoryItemId,
        locationId: map.shopifyLocationId,
        quantity: item.available,
      },
    ];
  });

  if (!quantities.length) return { synced: 0, skipped };

  const inventoryResult = await graphqlRequest<InventorySetMutation>(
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
  throwOnUserErrors(inventoryResult.inventorySetQuantities.userErrors);
  return { synced: quantities.length, skipped };
}

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    if (request.method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST");
    }
    const shop = requireShopDomain(request);
    const body = await readAuthedJson<ProductUpsertBody>(request);
    if (!body.title?.trim()) {
      throw new HttpError(400, "INVALID_TITLE", "title is required");
    }
    if (!Array.isArray(body.variants) || body.variants.length === 0) {
      throw new HttpError(400, "EMPTY_VARIANTS", "variants must be non-empty");
    }

    const admin = await getAdminClient(shop);
    const primarySku = body.variants[0]!.sku;

    const existing = await db.skuVariantMap.findUnique({
      where: { shop_sku: { shop, sku: primarySku } },
    });

    const job = await db.syncJob.create({
      data: {
        shop,
        jobType: "PRODUCT_PUSH",
        trigger: "ERP",
        payload: body,
      },
    });

    let productId = existing?.productId;
    const inventoryQueue: Array<{
      inventoryItemId: string;
      locationCode: string;
      available: number;
    }> = [];
    const upsertedSkus: string[] = [];

    if (existing) {
      const update = await graphqlRequest<ProductUpdateMutation>(
        admin,
        `#graphql
        mutation updateProduct($input: ProductUpdateInput!) {
          productUpdate(product: $input) {
            userErrors {
              field
              message
            }
          }
        }`,
        {
          input: {
            id: existing.productId,
            title: body.title,
            status: body.status ?? "ACTIVE",
            vendor: body.vendor,
            productType: body.productType,
            tags: body.tags ?? [],
          },
        },
      );
      throwOnUserErrors(update.productUpdate.userErrors);
    } else {
      const create = await graphqlRequest<ProductCreateMutation>(
        admin,
        `#graphql
        mutation createProduct($product: ProductCreateInput!) {
          productCreate(product: $product) {
            product {
              id
              variants(first: 1) {
                edges {
                  node {
                    id
                    sku
                    title
                    inventoryItem {
                      id
                    }
                  }
                }
              }
            }
            userErrors {
              field
              message
            }
          }
        }`,
        {
          product: {
            title: body.title,
            status: body.status ?? "ACTIVE",
            vendor: body.vendor,
            productType: body.productType,
            tags: body.tags ?? [],
          },
        },
      );
      throwOnUserErrors(create.productCreate.userErrors);
      if (!create.productCreate.product) {
        throw new HttpError(502, "PRODUCT_CREATE_EMPTY", "Shopify did not return created product");
      }
      productId = create.productCreate.product.id;
    }

    if (!productId) {
      throw new HttpError(500, "MISSING_PRODUCT_ID", "Unable to resolve productId");
    }

    const knownMappings = await db.skuVariantMap.findMany({
      where: {
        shop,
        sku: { in: body.variants.map((v) => v.sku) },
      },
    });
    const knownBySku = new Map(knownMappings.map((m) => [m.sku, m]));

    const toUpdate = body.variants
      .filter((variant) => knownBySku.has(variant.sku))
      .map((variant) => {
        const mapping = knownBySku.get(variant.sku)!;
        return {
          id: mapping.variantId,
          sku: variant.sku,
          price: variant.price,
          barcode: variant.barcode,
        };
      });

    if (toUpdate.length) {
      const updated = await graphqlRequest<ProductVariantsBulkUpdateMutation>(
        admin,
        `#graphql
        mutation updateVariants($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) {
            productVariants {
              id
              sku
              title
              inventoryItem {
                id
              }
            }
            userErrors {
              field
              message
            }
          }
        }`,
        {
          productId,
          variants: toUpdate,
        },
      );
      throwOnUserErrors(updated.productVariantsBulkUpdate.userErrors);

      for (const row of updated.productVariantsBulkUpdate.productVariants) {
        const sku = row.sku;
        if (!sku) continue;
        upsertedSkus.push(sku);
        await db.skuVariantMap.upsert({
          where: { shop_sku: { shop, sku } },
          update: {
            productId,
            variantId: row.id,
            inventoryItemId: row.inventoryItem.id,
            variantTitle: row.title,
          },
          create: {
            shop,
            sku,
            productId,
            variantId: row.id,
            inventoryItemId: row.inventoryItem.id,
            variantTitle: row.title,
          },
        });
      }
    }

    const toCreate = body.variants.filter((variant) => !knownBySku.has(variant.sku));
    if (toCreate.length) {
      const created = await graphqlRequest<ProductVariantsBulkCreateMutation>(
        admin,
        `#graphql
        mutation createVariants($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkCreate(productId: $productId, variants: $variants) {
            productVariants {
              id
              sku
              title
              inventoryItem {
                id
              }
            }
            userErrors {
              field
              message
            }
          }
        }`,
        {
          productId,
          variants: toCreate.map((variant) => ({
            sku: variant.sku,
            price: variant.price,
            barcode: variant.barcode,
          })),
        },
      );
      throwOnUserErrors(created.productVariantsBulkCreate.userErrors);

      const sourceBySku = new Map(toCreate.map((variant) => [variant.sku, variant]));
      for (const row of created.productVariantsBulkCreate.productVariants) {
        const sku = row.sku;
        if (!sku) continue;
        upsertedSkus.push(sku);
        await db.skuVariantMap.upsert({
          where: { shop_sku: { shop, sku } },
          update: {
            productId,
            variantId: row.id,
            inventoryItemId: row.inventoryItem.id,
            variantTitle: row.title,
          },
          create: {
            shop,
            sku,
            productId,
            variantId: row.id,
            inventoryItemId: row.inventoryItem.id,
            variantTitle: row.title,
          },
        });

        const source = sourceBySku.get(sku);
        if (source?.inventory) {
          inventoryQueue.push({
            inventoryItemId: row.inventoryItem.id,
            locationCode: source.inventory.locationCode,
            available: source.inventory.available,
          });
        }
      }
    }

    for (const variant of body.variants) {
      if (!variant.inventory) continue;
      const mapping = await db.skuVariantMap.findUnique({
        where: { shop_sku: { shop, sku: variant.sku } },
      });
      if (!mapping) continue;
      inventoryQueue.push({
        inventoryItemId: mapping.inventoryItemId,
        locationCode: variant.inventory.locationCode,
        available: variant.inventory.available,
      });
    }

    const inventoryResult = await setInitialInventory(shop, admin, inventoryQueue);

    await db.syncJob.update({
      where: { id: job.id },
      data: {
        status: "SUCCESS",
        summary: {
          productId,
          upsertedSkus: [...new Set(upsertedSkus)],
          inventorySynced: inventoryResult.synced,
          skippedLocations: inventoryResult.skipped,
        },
        finishedAt: new Date(),
      },
    });

    return ok({
      jobId: job.id,
      productId,
      upsertedSkus: [...new Set(upsertedSkus)],
      inventorySynced: inventoryResult.synced,
      skippedLocations: inventoryResult.skipped,
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
