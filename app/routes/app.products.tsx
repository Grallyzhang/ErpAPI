import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import type { Route } from "./+types/app.products";
import db from "../db.server";
import { fetchErpListings, type ErpListingRecord } from "../lib/erp-listing.server";
import { HttpError } from "../lib/api.server";
import {
  getAdminClient,
  setInventoryQuantitiesWithActivationRetry,
} from "../lib/shopify-admin.server";
import { authenticate } from "../shopify.server";

type VariantMappingRow = {
  listingId: string;
  listingName: string | null;
  listingImageUrl: string | null;
  sku: string;
  itemId: string;
  itemName: string | null;
  itemCode: string | null;
  quantity: number;
  mappedVariantId: string | null;
  mappedVariantTitle: string | null;
};

type ProductListRow = {
  listingId: string;
  sourceListingIds: string[];
  title: string;
  listingName: string;
  itemName: string;
  itemId: string;
  itemCode: string;
  listingImageUrl: string | null;
  vendor: string;
  quantity: number;
  enabled: boolean;
  mappedProductId: string | null;
  mappedProductTitle: string | null;
  items: VariantMappingRow[];
};

type LoaderData = {
  rows: ProductListRow[];
  shopAdminProductBaseUrl: string;
  loadError?: string;
};

type SearchProductItem = {
  id: string;
  title: string;
  status: string;
};

type ShopifyVariantOption = {
  id: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  inventoryItemId: string;
};

type ShopifyProductDetail = {
  id: string;
  title: string;
  status: string;
  variants: ShopifyVariantOption[];
};

type SearchProductsActionData = {
  ok: true;
  intent: "search-products";
  items: SearchProductItem[];
};

type LoadProductActionData = {
  ok: true;
  intent: "load-product";
  product: ShopifyProductDetail;
};

type SaveSelectionsActionData = {
  ok: true;
  intent: "save-selections";
  message: string;
  savedCount: number;
};

type SaveVariantMappingsActionData = {
  ok: true;
  intent: "save-variant-mappings";
  message: string;
};

type DeleteProductMappingActionData = {
  ok: true;
  intent: "delete-product-mapping";
  message: string;
};

type PushProductsActionData = {
  ok: true;
  intent: "push-products";
  message: string;
  createdCount: number;
  skippedMapped: string[];
  failedRows: Array<{
    title: string;
    message: string;
  }>;
};

type ManualSyncResult =
  | {
      ok: true;
      data: {
        jobId: string;
        fetchedCount: number;
        syncedCount: number;
        missingVendors: string[];
        missingSkus: string[];
        skippedAutoSyncProducts?: string[];
      };
    }
  | {
      ok: false;
      error: {
        code: string;
        message: string;
        details?: unknown;
      };
    };

type RowSyncStatus = {
  tone: "success" | "critical" | "info";
  message: string;
};

type ErrorActionData = {
  ok: false;
  message: string;
};

type ActionData =
  | SearchProductsActionData
  | LoadProductActionData
  | SaveSelectionsActionData
  | SaveVariantMappingsActionData
  | DeleteProductMappingActionData
  | PushProductsActionData
  | ErrorActionData;

type SelectionInputRow = {
  listingId: string;
  sourceListingIds: string[];
  title: string;
  enabled: boolean;
  mappedProductId: string | null;
  mappedProductTitle: string | null;
};

type VariantSaveRow = {
  sku: string;
  variantId: string | null;
  inventoryItemId: string | null;
  barcode: string | null;
  variantTitle: string | null;
};

type ProductPushItemInput = {
  listingId: string;
  listingImageUrl: string | null;
  itemId: string;
  listingName: string | null;
  itemName: string | null;
  itemCode: string | null;
  quantity: number;
};

type ProductPushRowInput = {
  listingId: string;
  sourceListingIds: string[];
  title: string;
  listingName: string;
  itemName: string;
  itemCode: string;
  listingImageUrl: string | null;
  vendor: string;
  enabled: boolean;
  mappedProductId: string | null;
  items: ProductPushItemInput[];
};

const DEFAULT_PUSH_PRODUCT_STATUS = "DRAFT";
const DEFAULT_PUSH_VARIANT_PRICE = "9999.00";

type ProductSearchQuery = {
  data?: {
    products: {
      nodes: Array<{
        id: string;
        title: string;
        status: string;
      }>;
    };
  };
  errors?: Array<{ message: string }>;
};

type ProductDetailQuery = {
  data?: {
    product: {
      id: string;
      title: string;
      status: string;
      variants: {
        nodes: Array<{
          id: string;
          title: string;
          sku: string | null;
          barcode: string | null;
          inventoryItem: {
            id: string;
          };
        }>;
      };
    } | null;
  };
  errors?: Array<{ message: string }>;
};

type ProductCreateMutation = {
  data?: {
    productCreate: {
      product: {
        id: string;
        title: string;
      } | null;
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  };
  errors?: Array<{ message: string }>;
};

type ProductCreateMediaMutation = {
  data?: {
    productCreateMedia: {
      media: Array<{
        id: string;
      }>;
      mediaUserErrors: Array<{ field?: string[]; message: string }>;
    };
  };
  errors?: Array<{ message: string }>;
};

type MediaNodesStatusQuery = {
  data?: {
    nodes: Array<
      | {
          id: string;
          status: "UPLOADED" | "PROCESSING" | "READY" | "FAILED";
        }
      | null
    >;
  };
  errors?: Array<{ message: string }>;
};

type ProductVariantAppendMediaMutation = {
  data?: {
    productVariantAppendMedia: {
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  };
  errors?: Array<{ message: string }>;
};

type ProductVariantsBulkCreateMutation = {
  data?: {
    productVariantsBulkCreate: {
      productVariants: Array<{
        id: string;
        title: string;
        sku: string | null;
        inventoryItem: {
          id: string;
        };
        selectedOptions: Array<{
          name: string;
          value: string;
        }>;
      }>;
      userErrors: Array<{ field?: string[]; message: string }>;
    };
  };
  errors?: Array<{ message: string }>;
};

type EditorState = {
  listingId: string;
  sourceListingIds: string[];
  listingName: string;
  title: string;
  enabled: boolean;
  vendor: string;
  items: VariantMappingRow[];
  searchTerm: string;
  showOnlyActiveProducts: boolean;
  searchResults: SearchProductItem[];
  mappedProductId: string | null;
  mappedProductTitle: string | null;
  product: ShopifyProductDetail | null;
  variantSelections: Record<string, string>;
};

type UnlinkProductState = {
  listingId: string;
  sourceListingIds: string[];
  productTitle: string;
  skuKeys: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
}

function getSkuKey(item: ErpListingRecord): string {
  return item.itemId;
}

function getProductMappingKey(item: ErpListingRecord): string {
  const listingName = item.listingName?.trim();
  const vendor = item.vendor?.trim();

  if (listingName) {
    return vendor ? `${vendor}::${listingName}` : listingName;
  }

  return item.listingId.trim() || item.itemCode?.trim() || item.itemId;
}

function getUniqueListingIds(items: Array<{ listingId: string }>): string[] {
  return Array.from(
    new Set(
      items
        .map((item) => item.listingId.trim())
        .filter((listingId) => listingId.length > 0),
    ),
  );
}

function getSingleDefaultVariant(product: ShopifyProductDetail | null): ShopifyVariantOption | null {
  if (!product || product.variants.length !== 1) return null;
  const [variant] = product.variants;
  return variant?.title === "Default Title" ? variant : null;
}

function normalizeMatchText(value: string | null | undefined): string {
  return (value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function getVariantDisplayName(item: { itemName: string | null; itemId: string }): string {
  return item.itemName?.trim() || item.itemId;
}

function getSortedVariantRows<T extends { quantity: number; itemName: string | null; itemId: string }>(
  items: T[],
): T[] {
  return [...items].sort((a, b) => {
    if (b.quantity !== a.quantity) return b.quantity - a.quantity;

    const nameCompare = (a.itemName ?? a.itemId).localeCompare(b.itemName ?? b.itemId, "en");
    if (nameCompare !== 0) return nameCompare;

    return a.itemId.localeCompare(b.itemId, "en");
  });
}

function getPushVariantBaseName(item: {
  itemName: string | null;
  itemCode: string | null;
  itemId: string;
}): string {
  return item.itemName?.trim() || item.itemCode?.trim() || item.itemId;
}

function buildPushVariantDisplayNameMap(
  items: Array<{
    itemName: string | null;
    itemCode: string | null;
    itemId: string;
  }>,
): Map<string, string> {
  const baseNameCounts = new Map<string, number>();
  for (const item of items) {
    const baseName = getPushVariantBaseName(item);
    baseNameCounts.set(baseName, (baseNameCounts.get(baseName) ?? 0) + 1);
  }

  const usedNames = new Set<string>();
  const displayNameMap = new Map<string, string>();

  for (const [index, item] of items.entries()) {
    const baseName = getPushVariantBaseName(item);
    const duplicateCount = baseNameCounts.get(baseName) ?? 0;
    const suffixSeed = item.itemCode?.trim() || item.itemId || String(index + 1);

    let candidate = duplicateCount > 1 ? `${baseName} (${suffixSeed})` : baseName;
    let suffixIndex = 2;

    while (usedNames.has(candidate)) {
      candidate = `${baseName} (${suffixSeed}-${suffixIndex})`;
      suffixIndex += 1;
    }

    usedNames.add(candidate);
    displayNameMap.set(item.itemId, candidate);
  }

  return displayNameMap;
}

function collectPushMediaInputs(
  row: Pick<ProductPushRowInput, "listingImageUrl" | "items">,
  variantDisplayNameByItemId: Map<string, string>,
): Array<{ source: string; alt: string }> {
  const mediaBySource = new Map<string, { source: string; alt: string }>();
  const pushMedia = (source: string | null, alt: string) => {
    const normalizedSource = source?.trim();
    if (!normalizedSource || mediaBySource.has(normalizedSource)) return;
    mediaBySource.set(normalizedSource, { source: normalizedSource, alt });
  };

  pushMedia(row.listingImageUrl, "ERP product image");

  for (const item of row.items) {
    pushMedia(
      item.listingImageUrl,
      variantDisplayNameByItemId.get(item.itemId) ?? getPushVariantBaseName(item),
    );
  }

  return Array.from(mediaBySource.values());
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForMediaReady(admin: Awaited<ReturnType<typeof getAdminClient>>, mediaIds: string[]) {
  if (mediaIds.length === 0) return;

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const statusResponse = await admin.graphql(
      `#graphql
      query MediaNodesStatus($ids: [ID!]!) {
        nodes(ids: $ids) {
          id
          ... on MediaImage {
            status
          }
        }
      }`,
      {
        variables: {
          ids: mediaIds,
        },
      },
    );

    const statusJson = (await statusResponse.json()) as MediaNodesStatusQuery;
    throwGraphQlErrors(
      statusJson.errors,
      "SHOPIFY_MEDIA_STATUS_QUERY_FAILED",
      "Failed to check media status.",
    );

    const nodes = statusJson.data?.nodes ?? [];
    const statuses = nodes
      .map((node) => (node && "status" in node ? node.status : null))
      .filter((status): status is "UPLOADED" | "PROCESSING" | "READY" | "FAILED" => Boolean(status));

    if (statuses.some((status) => status === "FAILED")) {
      throw new HttpError(
        502,
        "SHOPIFY_MEDIA_PROCESSING_FAILED",
        "Shopify failed to process one or more variant images.",
      );
    }

    if (statuses.length === mediaIds.length && statuses.every((status) => status === "READY")) {
      return;
    }

    await delay(1500);
  }

  throw new HttpError(
    502,
    "SHOPIFY_MEDIA_NOT_READY",
    "Shopify is still processing variant images. Please retry Push Product in a few seconds.",
  );
}

function getProductDisplayTitle(item: {
  listingName: string | null;
  itemName: string | null;
  itemCode: string | null;
  itemId: string;
}): string {
  return (
    item.listingName?.trim() ||
    item.itemName?.trim() ||
    item.itemCode?.trim() ||
    item.itemId
  );
}

function autoMatchVariantForItem(
  product: ShopifyProductDetail,
  item: Pick<VariantMappingRow, "itemId" | "itemName" | "itemCode">,
): ShopifyVariantOption | null {
  let bestMatch: ShopifyVariantOption | null = null;
  let bestScore = 0;
  const targetName = normalizeMatchText(item.itemName);
  const targetCode = normalizeMatchText(item.itemCode);
  const targetId = normalizeMatchText(item.itemId);

  for (const variant of product.variants) {
    let score = 0;
    const variantTitle = normalizeMatchText(variant.title);
    const variantSku = normalizeMatchText(variant.sku);
    const variantBarcode = normalizeMatchText(variant.barcode);

    if (targetName && variantTitle === targetName) score += 120;
    if (targetName && variantTitle.includes(targetName)) score += 70;
    if (targetName && targetName.includes(variantTitle) && variantTitle) score += 50;
    if (targetCode && (variantSku === targetCode || variantBarcode === targetCode)) score += 110;
    if (targetCode && variantTitle.includes(targetCode)) score += 40;
    if (targetId && variantTitle.includes(targetId)) score += 30;

    if (targetName && variantTitle && score === 0) {
      const targetTokens = new Set(targetName.split(" ").filter(Boolean));
      const overlap = variantTitle
        .split(" ")
        .filter((token) => token && targetTokens.has(token)).length;
      score += overlap * 15;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMatch = variant;
    }
  }

  return bestScore > 0 ? bestMatch : null;
}

function getManualSyncErrorMessage(response: Extract<ManualSyncResult, { ok: false }>): string {
  const details = isRecord(response.error.details) ? response.error.details : null;
  const missingVendors = readStringArray(details?.missingVendors);
  const missingSkus = readStringArray(details?.missingSkus);
  const skippedAutoSyncProducts = readStringArray(details?.skippedAutoSyncProducts);
  const parts = [response.error.message];

  if (missingVendors.length > 0) {
    parts.push(`Missing vendors: ${missingVendors.join(", ")}`);
  }
  if (missingSkus.length > 0) {
    parts.push(`Missing SKU mappings: ${missingSkus.join(", ")}`);
  }
  if (skippedAutoSyncProducts.length > 0) {
    parts.push(`Skipped by Auto Sync: ${skippedAutoSyncProducts.join(", ")}`);
  }

  return parts.join(" | ");
}

function getLoaderErrorMessage(error: unknown): string {
  const message =
    error instanceof HttpError
      ? error.message
      : error instanceof Error
        ? error.message
        : "Failed to load ERP product list.";

  if (/productpushmapping|no such table|does not exist/i.test(message)) {
    return "产品推送映射表还没有准备好，请先执行最新 Prisma migration。";
  }

  if (/erp/i.test(message)) {
    return message;
  }

  return "Failed to load ERP product list.";
}

function throwGraphQlErrors(
  errors: Array<{ message: string }> | undefined,
  code: string,
  fallbackMessage: string,
) {
  if (errors?.length) {
    throw new HttpError(502, code, errors.map((item) => item.message).join("; "));
  }

  if (!errors) return;
  if (errors.length === 0) return;
  throw new HttpError(502, code, fallbackMessage);
}

function throwGraphQlUserErrors(
  userErrors: Array<{ field?: string[]; message: string }> | undefined,
  code: string,
  fallbackMessage: string,
) {
  if (userErrors?.length) {
    throw new HttpError(400, code, userErrors.map((item) => item.message).join("; "));
  }

  if (!userErrors) return;
  if (userErrors.length === 0) return;
  throw new HttpError(400, code, fallbackMessage);
}

function parseSelectionRows(raw: FormDataEntryValue | null): SelectionInputRow[] {
  if (typeof raw !== "string") {
    throw new HttpError(400, "MISSING_ROWS", "rows is required");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "INVALID_ROWS", "rows must be valid JSON");
  }

  if (!Array.isArray(parsed)) {
    throw new HttpError(400, "INVALID_ROWS", "rows must be an array");
  }

  return parsed.map((item) => {
    const row = item as Partial<SelectionInputRow>;
    return {
      listingId: String(row.listingId ?? "").trim(),
      sourceListingIds: Array.isArray(row.sourceListingIds)
        ? row.sourceListingIds
            .map((listingId) => (typeof listingId === "string" ? listingId.trim() : ""))
            .filter((listingId) => listingId.length > 0)
        : [],
      title: String(row.title ?? "").trim(),
      enabled: Boolean(row.enabled),
      mappedProductId: row.mappedProductId ? String(row.mappedProductId).trim() : null,
      mappedProductTitle: row.mappedProductTitle ? String(row.mappedProductTitle).trim() : null,
    };
  });
}

function parseVariantSaveRows(raw: FormDataEntryValue | null): VariantSaveRow[] {
  if (typeof raw !== "string") {
    throw new HttpError(400, "MISSING_MAPPINGS", "mappings is required");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "INVALID_MAPPINGS", "mappings must be valid JSON");
  }

  if (!Array.isArray(parsed)) {
    throw new HttpError(400, "INVALID_MAPPINGS", "mappings must be an array");
  }

  return parsed.map((item) => {
    const row = item as Partial<VariantSaveRow>;
    return {
      sku: String(row.sku ?? "").trim(),
      variantId: row.variantId ? String(row.variantId).trim() : null,
      inventoryItemId: row.inventoryItemId ? String(row.inventoryItemId).trim() : null,
      barcode: row.barcode ? String(row.barcode).trim() : null,
      variantTitle: row.variantTitle ? String(row.variantTitle).trim() : null,
    };
  });
}

function parseStringRows(raw: FormDataEntryValue | null, fieldName: string): string[] {
  if (typeof raw !== "string") {
    throw new HttpError(400, "MISSING_ROWS", `${fieldName} is required`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "INVALID_ROWS", `${fieldName} must be valid JSON`);
  }

  if (!Array.isArray(parsed)) {
    throw new HttpError(400, "INVALID_ROWS", `${fieldName} must be an array`);
  }

  return parsed
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter((item) => item.length > 0);
}

function parseOptionalStringRows(raw: FormDataEntryValue | null, fieldName: string): string[] {
  if (typeof raw !== "string") return [];

  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (!trimmed.startsWith("[")) {
    return [trimmed];
  }

  return parseStringRows(trimmed, fieldName);
}

function parseProductPushRows(raw: FormDataEntryValue | null): ProductPushRowInput[] {
  if (typeof raw !== "string") {
    throw new HttpError(400, "MISSING_PUSH_ROWS", "rows is required");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "INVALID_PUSH_ROWS", "rows must be valid JSON");
  }

  if (!Array.isArray(parsed)) {
    throw new HttpError(400, "INVALID_PUSH_ROWS", "rows must be an array");
  }

  return parsed.map((item) => {
    const row = item as Partial<ProductPushRowInput>;
    return {
      listingId: String(row.listingId ?? "").trim(),
      sourceListingIds: Array.isArray(row.sourceListingIds)
        ? row.sourceListingIds
            .map((listingId) => (typeof listingId === "string" ? listingId.trim() : ""))
            .filter((listingId) => listingId.length > 0)
        : [],
      title: String(row.title ?? "").trim(),
      listingName: String(row.listingName ?? "").trim(),
      itemName: String(row.itemName ?? "").trim(),
      itemCode: String(row.itemCode ?? "").trim(),
      listingImageUrl: typeof row.listingImageUrl === "string" ? row.listingImageUrl.trim() : null,
      vendor: String(row.vendor ?? "").trim(),
      enabled: Boolean(row.enabled),
      mappedProductId: row.mappedProductId ? String(row.mappedProductId).trim() : null,
      items: Array.isArray(row.items)
        ? row.items.map((variant) => ({
            listingId: String(variant?.listingId ?? "").trim(),
            listingImageUrl:
              typeof variant?.listingImageUrl === "string" ? variant.listingImageUrl.trim() : null,
            itemId: String(variant?.itemId ?? "").trim(),
            listingName: variant?.listingName ? String(variant.listingName).trim() : null,
            itemName: variant?.itemName ? String(variant.itemName).trim() : null,
            itemCode: variant?.itemCode ? String(variant.itemCode).trim() : null,
            quantity: Number(variant?.quantity ?? 0),
          }))
        : [],
    };
  });
}

async function pushProductRowToShopify(shop: string, row: ProductPushRowInput) {
  if (!row.vendor) {
    throw new HttpError(400, "MISSING_VENDOR", "ERP vendor is required before pushing product.");
  }
  if (row.items.length === 0) {
    throw new HttpError(400, "EMPTY_VARIANTS", "ERP product must include at least one item_id.");
  }

  const locationMap = await db.warehouseLocationMap.findUnique({
    where: {
      shop_erpWarehouseCode: {
        shop,
        erpWarehouseCode: row.vendor,
      },
    },
  });

  if (!locationMap) {
    throw new HttpError(
      400,
      "WAREHOUSE_MAPPING_NOT_FOUND",
      `No warehouse mapping found for vendor ${row.vendor}.`,
    );
  }

  const title = row.listingName || row.title || row.itemName || row.itemCode || row.listingId;
  const variantDisplayNameByItemId = buildPushVariantDisplayNameMap(row.items);

  const job = await db.syncJob.create({
    data: {
      shop,
      jobType: "PRODUCT_PUSH",
      trigger: "MANUAL",
      payload: {
        source: "product_mapping_push",
        listingId: row.listingId,
        title,
        vendor: row.vendor,
        variantCount: row.items.length,
      },
    },
  });

  try {
    const admin = await getAdminClient(shop);
    const createResponse = await admin.graphql(
      `#graphql
      mutation createProduct($product: ProductCreateInput!) {
        productCreate(product: $product) {
          product {
            id
            title
          }
          userErrors {
            field
            message
          }
        }
      }`,
      {
        variables: {
          product: {
            title,
            status: DEFAULT_PUSH_PRODUCT_STATUS,
            vendor: row.vendor,
            productOptions: [
              {
                name: "Variant",
                values: row.items.map((item) => ({
                  name: variantDisplayNameByItemId.get(item.itemId) ?? getPushVariantBaseName(item),
                })),
              },
            ],
          },
        },
      },
    );
    const createJson = (await createResponse.json()) as ProductCreateMutation;
    throwGraphQlErrors(createJson.errors, "SHOPIFY_PRODUCT_CREATE_FAILED", "Failed to create product.");
    const createdProduct = createJson.data?.productCreate;
    throwGraphQlUserErrors(
      createdProduct?.userErrors,
      "SHOPIFY_PRODUCT_CREATE_FAILED",
      "Failed to create product.",
    );
    if (!createdProduct?.product) {
      throw new HttpError(502, "PRODUCT_CREATE_EMPTY", "Shopify did not return created product.");
    }

    const productId = createdProduct.product.id;

    const mediaInputs = collectPushMediaInputs(row, variantDisplayNameByItemId);
    const mediaIdBySource = new Map<string, string>();

    if (mediaInputs.length > 0) {
      const mediaResponse = await admin.graphql(
        `#graphql
        mutation addProductImage($productId: ID!, $media: [CreateMediaInput!]!) {
          productCreateMedia(productId: $productId, media: $media) {
            media {
              id
            }
            mediaUserErrors {
              field
              message
            }
          }
        }`,
        {
          variables: {
            productId,
            media: mediaInputs.map((media) => ({
              mediaContentType: "IMAGE",
              originalSource: media.source,
              alt: media.alt,
            })),
          },
        },
      );
      const mediaJson = (await mediaResponse.json()) as ProductCreateMediaMutation;
      throwGraphQlErrors(
        mediaJson.errors,
        "SHOPIFY_PRODUCT_MEDIA_CREATE_FAILED",
        "Failed to add product image.",
      );
      throwGraphQlUserErrors(
        mediaJson.data?.productCreateMedia.mediaUserErrors,
        "SHOPIFY_PRODUCT_MEDIA_CREATE_FAILED",
        "Failed to add product image.",
      );

      const createdMedia = mediaJson.data?.productCreateMedia.media ?? [];
      mediaInputs.forEach((media, index) => {
        const mediaId = createdMedia[index]?.id;
        if (mediaId) {
          mediaIdBySource.set(media.source, mediaId);
        }
      });

      await waitForMediaReady(admin, createdMedia.map((media) => media.id));
    }

    const variantsResponse = await admin.graphql(
      `#graphql
      mutation createProductVariants(
        $productId: ID!
        $variants: [ProductVariantsBulkInput!]!
        $strategy: ProductVariantsBulkCreateStrategy
      ) {
        productVariantsBulkCreate(
          productId: $productId
          variants: $variants
          strategy: $strategy
        ) {
          productVariants {
            id
            title
            sku
            inventoryItem {
              id
            }
            selectedOptions {
              name
              value
            }
          }
          userErrors {
            field
            message
          }
        }
      }`,
      {
        variables: {
          productId,
          strategy: "REMOVE_STANDALONE_VARIANT",
          variants: row.items.map((item) => ({
            optionValues: [
              {
                optionName: "Variant",
                name: variantDisplayNameByItemId.get(item.itemId) ?? getPushVariantBaseName(item),
              },
            ],
            price: DEFAULT_PUSH_VARIANT_PRICE,
            inventoryItem: {
              tracked: true,
              ...(item.itemCode ? { sku: item.itemCode } : {}),
            },
          })),
        },
      },
    );
    const variantsJson = (await variantsResponse.json()) as ProductVariantsBulkCreateMutation;
    throwGraphQlErrors(
      variantsJson.errors,
      "SHOPIFY_PRODUCT_VARIANTS_CREATE_FAILED",
      "Failed to create product variants.",
    );
    const createdVariants = variantsJson.data?.productVariantsBulkCreate;
    throwGraphQlUserErrors(
      createdVariants?.userErrors,
      "SHOPIFY_PRODUCT_VARIANTS_CREATE_FAILED",
      "Failed to create product variants.",
    );

    const variants = createdVariants?.productVariants ?? [];
    const variantByDisplayName = new Map(
      variants.map((variant) => [
        variant.selectedOptions.find((option) => option.name === "Variant")?.value ?? variant.title,
        variant,
      ]),
    );

    const quantities = [];
    for (const item of row.items) {
      const createdVariant = variantByDisplayName.get(
        variantDisplayNameByItemId.get(item.itemId) ?? getPushVariantBaseName(item),
      );
      if (!createdVariant) {
        throw new HttpError(
          502,
          "PRODUCT_VARIANT_MATCH_FAILED",
          `Created Shopify variant not found for item_id ${item.itemId}.`,
        );
      }

      for (const skuKey of new Set([item.itemCode?.trim(), item.itemId].filter(Boolean))) {
        await db.skuVariantMap.upsert({
          where: {
            shop_sku: {
              shop,
              sku: skuKey!,
            },
          },
          update: {
            productId,
            variantId: createdVariant.id,
            inventoryItemId: createdVariant.inventoryItem.id,
            barcode: item.itemCode,
            variantTitle: createdVariant.title,
          },
          create: {
            shop,
            sku: skuKey!,
            productId,
            variantId: createdVariant.id,
            inventoryItemId: createdVariant.inventoryItem.id,
            barcode: item.itemCode,
            variantTitle: createdVariant.title,
          },
        });
      }

      quantities.push({
        inventoryItemId: createdVariant.inventoryItem.id,
        locationId: locationMap.shopifyLocationId,
        quantity: item.quantity,
      });
    }

    const variantMedia = row.items.flatMap((item) => {
      const source = item.listingImageUrl?.trim();
      const mediaId = source ? mediaIdBySource.get(source) : null;
      const createdVariant = variantByDisplayName.get(
        variantDisplayNameByItemId.get(item.itemId) ?? getPushVariantBaseName(item),
      );

      if (!mediaId || !createdVariant) return [];

      return [
        {
          variantId: createdVariant.id,
          mediaIds: [mediaId],
        },
      ];
    });

    if (variantMedia.length > 0) {
      const appendMediaResponse = await admin.graphql(
        `#graphql
        mutation appendVariantMedia(
          $productId: ID!
          $variantMedia: [ProductVariantAppendMediaInput!]!
        ) {
          productVariantAppendMedia(productId: $productId, variantMedia: $variantMedia) {
            userErrors {
              field
              message
            }
          }
        }`,
        {
          variables: {
            productId,
            variantMedia,
          },
        },
      );
      const appendMediaJson = (await appendMediaResponse.json()) as ProductVariantAppendMediaMutation;
      throwGraphQlErrors(
        appendMediaJson.errors,
        "SHOPIFY_VARIANT_MEDIA_APPEND_FAILED",
        "Failed to attach variant images.",
      );
      throwGraphQlUserErrors(
        appendMediaJson.data?.productVariantAppendMedia.userErrors,
        "SHOPIFY_VARIANT_MEDIA_APPEND_FAILED",
        "Failed to attach variant images.",
      );
    }

    await setInventoryQuantitiesWithActivationRetry(admin, quantities);

    const targetListingIds = row.sourceListingIds.length > 0 ? row.sourceListingIds : [row.listingId];
    for (const listingId of targetListingIds) {
      await db.productPushMapping.upsert({
        where: {
          shop_listingId: {
            shop,
            listingId,
          },
        },
        update: {
          title: row.title || null,
          enabled: row.enabled,
          mappedProductId: productId,
          mappedProductTitle: title,
        },
        create: {
          shop,
          listingId,
          title: row.title || null,
          enabled: row.enabled,
          mappedProductId: productId,
          mappedProductTitle: title,
        },
      });
    }

    await db.syncJob.update({
      where: { id: job.id },
      data: {
        status: "SUCCESS",
        summary: {
          productId,
          title,
          syncedCount: quantities.length,
          locationCode: row.vendor,
        },
        finishedAt: new Date(),
      },
    });

    return {
      productId,
      productTitle: title,
      syncedCount: quantities.length,
    };
  } catch (error) {
    await db.syncJob.update({
      where: { id: job.id },
      data: {
        status: "FAILED",
        errorMessage: error instanceof Error ? error.message : "Failed to push product.",
        finishedAt: new Date(),
      },
    });
    throw error;
  }
}

async function searchShopifyProducts(
  admin: Awaited<ReturnType<typeof authenticate.admin>>["admin"],
  term: string,
  activeOnly: boolean,
): Promise<SearchProductItem[]> {
  const normalizedTerm = term.trim();
  const query = activeOnly
    ? [normalizedTerm, "status:ACTIVE"].filter(Boolean).join(" ")
    : normalizedTerm || undefined;

  const response = await admin.graphql(
    `#graphql
    query SearchProducts($query: String) {
      products(first: 20, query: $query, sortKey: TITLE) {
        nodes {
          id
          title
          status
        }
      }
    }`,
    {
      variables: {
        query,
      },
    },
  );

  const json = (await response.json()) as ProductSearchQuery;
  if (json.errors?.length) {
    throw new HttpError(
      500,
      "SHOPIFY_PRODUCTS_QUERY_FAILED",
      json.errors.map((item) => item.message).join("; "),
    );
  }

  return (json.data?.products.nodes ?? []).map((item) => ({
    id: item.id,
    title: item.title,
    status: item.status,
  }));
}

async function loadShopifyProduct(
  admin: Awaited<ReturnType<typeof authenticate.admin>>["admin"],
  productId: string,
): Promise<ShopifyProductDetail> {
  const response = await admin.graphql(
    `#graphql
    query ProductDetail($id: ID!) {
      product(id: $id) {
        id
        title
        status
        variants(first: 250) {
          nodes {
            id
            title
            sku
            barcode
            inventoryItem {
              id
            }
          }
        }
      }
    }`,
    {
      variables: { id: productId },
    },
  );

  const json = (await response.json()) as ProductDetailQuery;
  if (json.errors?.length) {
    throw new HttpError(
      500,
      "SHOPIFY_PRODUCT_QUERY_FAILED",
      json.errors.map((item) => item.message).join("; "),
    );
  }

  const product = json.data?.product;
  if (!product) {
    throw new HttpError(404, "PRODUCT_NOT_FOUND", "Selected Shopify product was not found.");
  }

  return {
    id: product.id,
    title: product.title,
    status: product.status,
    variants: product.variants.nodes.map((variant) => ({
      id: variant.id,
      title: variant.title,
      sku: variant.sku,
      barcode: variant.barcode,
      inventoryItemId: variant.inventoryItem.id,
    })),
  };
}

export async function loader({ request }: Route.LoaderArgs) {
  try {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;
    const [listings, savedMappings] = await Promise.all([
      fetchErpListings(shop),
      db.productPushMapping.findMany({
        where: { shop },
      }),
    ]);

    const skuKeys = Array.from(new Set(listings.map((item) => getSkuKey(item))));
    const skuMappings =
      skuKeys.length > 0
        ? await db.skuVariantMap.findMany({
            where: {
              shop,
              sku: { in: skuKeys },
            },
          })
        : [];

    const mappingByListingId = new Map(savedMappings.map((item) => [item.listingId, item]));
    const skuMapByKey = new Map(skuMappings.map((item) => [item.sku, item]));

    const groupedListings = new Map<string, ErpListingRecord[]>();
    for (const item of listings) {
      const groupKey = getProductMappingKey(item);
      const group = groupedListings.get(groupKey);
      if (group) {
        group.push(item);
        continue;
      }
      groupedListings.set(groupKey, [item]);
    }

    const rows: ProductListRow[] = Array.from(groupedListings.entries())
      .map(([groupKey, items]) => {
        const firstItem = items[0];
        const sourceListingIds = getUniqueListingIds(items);
        const primaryListingId = sourceListingIds[0] ?? firstItem?.listingId ?? groupKey;
        const savedMappingsForRow = sourceListingIds
          .map((sourceListingId) => mappingByListingId.get(sourceListingId))
          .filter((item): item is NonNullable<typeof item> => Boolean(item));
        const saved =
          savedMappingsForRow.find((item) => Boolean(item.mappedProductId)) ??
          savedMappingsForRow[0] ??
          mappingByListingId.get(firstItem?.listingId ?? "");
        const itemRows: VariantMappingRow[] = items.map((item) => {
          const sku = getSkuKey(item);
          const currentMapping = skuMapByKey.get(sku);

          return {
            listingId: item.listingId,
            listingName: item.listingName,
            listingImageUrl: item.listingImageUrl ?? null,
            sku,
            itemId: item.itemId,
            itemName: item.itemName,
            itemCode: item.itemCode,
            quantity: item.quantity,
            mappedVariantId: currentMapping?.variantId ?? null,
            mappedVariantTitle: currentMapping?.variantTitle ?? null,
          };
        });

        return {
          listingId: primaryListingId,
          sourceListingIds,
          title: getProductDisplayTitle(firstItem),
          listingName:
            firstItem?.listingName?.trim() ||
            firstItem?.itemName?.trim() ||
            firstItem?.itemCode?.trim() ||
            firstItem?.itemId ||
            primaryListingId,
          itemName:
            firstItem?.itemName?.trim() ||
            firstItem?.listingName?.trim() ||
            firstItem?.itemCode?.trim() ||
            firstItem?.itemId ||
            primaryListingId,
          itemId: firstItem?.itemId ?? "",
          itemCode: firstItem?.itemCode?.trim() || primaryListingId,
          listingImageUrl:
            items.find((item) => Boolean(item.listingImageUrl?.trim()))?.listingImageUrl ?? null,
          vendor: firstItem?.vendor ?? "",
          quantity: items.reduce((sum, item) => sum + item.quantity, 0),
          enabled: saved?.enabled ?? false,
          mappedProductId: saved?.mappedProductId ?? null,
          mappedProductTitle: saved?.mappedProductTitle ?? null,
          items: itemRows,
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title, "en"));

    return {
      rows,
      shopAdminProductBaseUrl: getShopAdminProductBaseUrl(shop),
    } satisfies LoaderData;
  } catch (error) {
    return {
      rows: [],
      shopAdminProductBaseUrl: "",
      loadError: getLoaderErrorMessage(error),
    } satisfies LoaderData;
  }
}

export async function action({ request }: Route.ActionArgs) {
  try {
    const { admin, session } = await authenticate.admin(request);
    const shop = session.shop;
    const formData = await request.formData();
    const intent = String(formData.get("intent") ?? "").trim();

    if (intent === "search-products") {
      const query = String(formData.get("query") ?? "").trim();
      const activeOnly = String(formData.get("activeOnly") ?? "true").trim() !== "false";
      const items = await searchShopifyProducts(admin, query, activeOnly);
      return Response.json({
        ok: true,
        intent,
        items,
      } satisfies SearchProductsActionData);
    }

    if (intent === "load-product") {
      const productId = String(formData.get("productId") ?? "").trim();
      if (!productId) {
        throw new HttpError(400, "MISSING_PRODUCT_ID", "productId is required");
      }

      const product = await loadShopifyProduct(admin, productId);
      return Response.json({
        ok: true,
        intent,
        product,
      } satisfies LoadProductActionData);
    }

    if (intent === "save-selections") {
      const rows = parseSelectionRows(formData.get("rows"));
      const invalidRows = rows.filter((row) => row.enabled && !row.mappedProductId);
      if (invalidRows.length > 0) {
        throw new HttpError(
          400,
          "MISSING_PRODUCT_MAPPING",
          `Enable auto sync only after mapping a Shopify product: ${invalidRows
            .map((row) => row.title || row.listingId)
            .join(", ")}`,
        );
      }

      await db.$transaction(async (tx) => {
        for (const row of rows) {
          const targetListingIds = row.sourceListingIds.length > 0 ? row.sourceListingIds : [row.listingId];
          if (targetListingIds.length === 0) continue;

          if (!row.enabled && !row.mappedProductId) {
            await tx.productPushMapping.deleteMany({
              where: {
                shop,
                listingId: { in: targetListingIds },
              },
            });
            continue;
          }

          for (const listingId of targetListingIds) {
            await tx.productPushMapping.upsert({
              where: {
                shop_listingId: {
                  shop,
                  listingId,
                },
              },
              update: {
                title: row.title || null,
                enabled: row.enabled,
                mappedProductId: row.mappedProductId,
                mappedProductTitle: row.mappedProductTitle,
              },
              create: {
                shop,
                listingId,
                title: row.title || null,
                enabled: row.enabled,
                mappedProductId: row.mappedProductId,
                mappedProductTitle: row.mappedProductTitle,
              },
            });
          }
        }
      });

      const savedCount = rows.filter((row) => row.enabled).length;
      return Response.json({
        ok: true,
        intent,
        savedCount,
        message: `Saved auto-sync settings for ${savedCount} products.`,
      } satisfies SaveSelectionsActionData);
    }

    if (intent === "save-variant-mappings") {
      const listingId = String(formData.get("listingId") ?? "").trim();
      const sourceListingIds = parseOptionalStringRows(
        formData.get("sourceListingIds"),
        "sourceListingIds",
      );
      const title = String(formData.get("title") ?? "").trim();
      const mappedProductId = String(formData.get("mappedProductId") ?? "").trim();
      const mappedProductTitle = String(formData.get("mappedProductTitle") ?? "").trim();
      const enabled = String(formData.get("enabled") ?? "").trim() === "true";
      const mappings = parseVariantSaveRows(formData.get("mappings"));

      if (!listingId) {
        throw new HttpError(400, "MISSING_LISTING_ID", "listingId is required");
      }
      if (!mappedProductId) {
        throw new HttpError(400, "MISSING_PRODUCT_MAPPING", "Select a Shopify product first.");
      }

      await db.$transaction(async (tx) => {
        const targetListingIds = sourceListingIds.length > 0 ? sourceListingIds : [listingId];
        const mappedRows = mappings.filter((item) => item.variantId && item.inventoryItemId);
        const clearSkus = mappings
          .filter((item) => item.sku && (!item.variantId || !item.inventoryItemId))
          .map((item) => item.sku);

        for (const item of mappedRows) {
          await tx.skuVariantMap.upsert({
            where: {
              shop_sku: {
                shop,
                sku: item.sku,
              },
            },
            update: {
              productId: mappedProductId,
              variantId: item.variantId!,
              inventoryItemId: item.inventoryItemId!,
              barcode: item.barcode,
              variantTitle: item.variantTitle,
            },
            create: {
              shop,
              sku: item.sku,
              productId: mappedProductId,
              variantId: item.variantId!,
              inventoryItemId: item.inventoryItemId!,
              barcode: item.barcode,
              variantTitle: item.variantTitle,
            },
          });
        }

        if (clearSkus.length > 0) {
          await tx.skuVariantMap.deleteMany({
            where: {
              shop,
              sku: { in: clearSkus },
            },
          });
        }

        for (const targetListingId of targetListingIds) {
          await tx.productPushMapping.upsert({
            where: {
              shop_listingId: {
                shop,
                listingId: targetListingId,
              },
            },
            update: {
              title: title || null,
              enabled,
              mappedProductId,
              mappedProductTitle: mappedProductTitle || null,
            },
            create: {
              shop,
              listingId: targetListingId,
              title: title || null,
              enabled,
              mappedProductId,
              mappedProductTitle: mappedProductTitle || null,
            },
          });
        }
      });

      return Response.json({
        ok: true,
        intent,
        message: "Saved product and variant mappings.",
      } satisfies SaveVariantMappingsActionData);
    }

    if (intent === "delete-product-mapping") {
      const listingId = String(formData.get("listingId") ?? "").trim();
      const sourceListingIds = parseOptionalStringRows(
        formData.get("sourceListingIds"),
        "sourceListingIds",
      );
      const skuKeys = parseStringRows(formData.get("skuKeys"), "skuKeys");

      if (!listingId) {
        throw new HttpError(400, "MISSING_LISTING_ID", "listingId is required");
      }

      await db.$transaction(async (tx) => {
        const targetListingIds = sourceListingIds.length > 0 ? sourceListingIds : [listingId];
        await tx.productPushMapping.deleteMany({
          where: {
            shop,
            listingId: { in: targetListingIds },
          },
        });

        if (skuKeys.length > 0) {
          await tx.skuVariantMap.deleteMany({
            where: {
              shop,
              sku: { in: skuKeys },
            },
          });
        }
      });

      return Response.json({
        ok: true,
        intent,
        message: "Removed Shopify product association.",
      } satisfies DeleteProductMappingActionData);
    }

    if (intent === "push-products") {
      const rawRows = parseProductPushRows(formData.get("rows"));
      const excludeZeroQtyItems = String(formData.get("excludeZeroQtyItems") ?? "true").trim() !== "false";
      const rows = rawRows.map((row) => ({
        ...row,
        items: excludeZeroQtyItems ? row.items.filter((item) => item.quantity > 0) : row.items,
      }));
      const skippedMapped = rows
        .filter((row) => Boolean(row.mappedProductId))
        .map((row) => row.itemCode || row.title || row.listingId);
      const rowsToCreate = rows.filter((row) => !row.mappedProductId);
      const emptyRows = rowsToCreate.filter((row) => row.items.length === 0);
      const pushableRows = rowsToCreate.filter((row) => row.items.length > 0);

      if (pushableRows.length === 0) {
        throw new HttpError(
          400,
          "NO_UNMAPPED_ROWS",
          emptyRows.length > 0
            ? `All selected ERP products were filtered out because every item_id has QTY=0: ${emptyRows
                .map((row) => row.itemCode || row.title || row.listingId)
                .join(", ")}`
            : "Select at least one unmapped ERP product to push.",
        );
      }

      const failedRows: Array<{ title: string; message: string }> = emptyRows.map((row) => ({
        title: row.itemCode || row.title || row.listingId,
        message: excludeZeroQtyItems
          ? "Skipped because all item_id rows have QTY=0 after filtering."
          : "ERP product has no pushable item_id rows.",
      }));
      let createdCount = 0;

      for (const row of pushableRows) {
        try {
          await pushProductRowToShopify(shop, row);
          createdCount += 1;
        } catch (error) {
          failedRows.push({
            title: row.itemCode || row.title || row.listingId,
            message:
              error instanceof HttpError
                ? error.message
                : error instanceof Error
                  ? error.message
                  : "Failed to push product.",
          });
        }
      }

      if (createdCount === 0 && failedRows.length > 0) {
        throw new HttpError(
          400,
          "PRODUCT_PUSH_FAILED",
          failedRows.map((item) => `${item.title}: ${item.message}`).join(" | "),
        );
      }

      return Response.json({
        ok: true,
        intent,
        createdCount,
        skippedMapped,
        failedRows,
        message: `Pushed ${createdCount} product${createdCount === 1 ? "" : "s"} to Shopify.`,
      } satisfies PushProductsActionData);
    }

    throw new HttpError(400, "INVALID_INTENT", "Unknown action intent.");
  } catch (error) {
    return Response.json(
      {
        ok: false,
        message: error instanceof HttpError ? error.message : "Failed to save product mapping.",
      } satisfies ErrorActionData,
      {
        status: error instanceof HttpError ? error.status : 500,
      },
    );
  }
}

function buildSelectionPayload(rows: ProductListRow[]): SelectionInputRow[] {
  return rows.map((row) => ({
    listingId: row.listingId,
    sourceListingIds: row.sourceListingIds,
    title: row.title,
    enabled: row.enabled,
    mappedProductId: row.mappedProductId,
    mappedProductTitle: row.mappedProductTitle,
  }));
}

function buildProductPushPayload(rows: ProductListRow[]): ProductPushRowInput[] {
  return rows.map((row) => ({
    listingId: row.listingId,
    sourceListingIds: row.sourceListingIds,
    title: row.title,
    listingName: row.listingName,
    itemName: row.itemName,
    itemCode: row.itemCode,
    listingImageUrl: row.listingImageUrl,
    vendor: row.vendor,
    enabled: row.enabled,
    mappedProductId: row.mappedProductId,
    items: row.items.map((item) => ({
      listingId: item.listingId,
      listingImageUrl: item.listingImageUrl,
      itemId: item.itemId,
      listingName: item.listingName,
      itemName: item.itemName,
      itemCode: item.itemCode,
      quantity: item.quantity,
    })),
  }));
}

function buildDeleteSkuKeys(row: ProductListRow): string[] {
  return Array.from(
    new Set(
      row.items.flatMap((item) =>
        [item.itemId, item.itemCode?.trim() ?? ""].filter((value): value is string => Boolean(value)),
      ),
    ),
  );
}

function extractShopifyResourceId(gid: string | null | undefined): string | null {
  const normalized = gid?.trim();
  if (!normalized) return null;
  const match = normalized.match(/\/(\d+)$/);
  return match?.[1] ?? null;
}

function getShopAdminProductBaseUrl(shopDomain: string): string {
  return `https://${shopDomain}/admin/products`;
}

function ProductEditorModal(props: {
  editor: EditorState;
  searchBusy: boolean;
  saveBusy: boolean;
  hideZeroQtyItems: boolean;
  onClose: () => void;
  onSearchTermChange: (value: string) => void;
  onToggleShowOnlyActiveProducts: (checked: boolean) => void;
  onSearch: () => void;
  onPickProduct: (product: SearchProductItem) => void;
  onVariantChange: (itemId: string, variantId: string) => void;
  onSave: () => void;
}) {
  const {
    editor,
    searchBusy,
    saveBusy,
    hideZeroQtyItems,
    onClose,
    onSearchTermChange,
    onToggleShowOnlyActiveProducts,
    onSearch,
    onPickProduct,
    onVariantChange,
    onSave,
  } = props;
  const selectedProduct = editor.product;
  const primaryItem = editor.items[0];
  const visibleEditorItems = getSortedVariantRows(
    hideZeroQtyItems ? editor.items.filter((item) => item.quantity > 0) : editor.items,
  );
  const hasSingleDefaultVariant =
    selectedProduct?.variants.length === 1 &&
    selectedProduct.variants[0]?.title === "Default Title";

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.48)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        zIndex: 1000,
      }}
    >
      <div
        style={{
          width: "min(1080px, 100%)",
          maxHeight: "90vh",
          overflow: "auto",
          background: "#fff",
          borderRadius: "16px",
          padding: "24px",
          boxShadow: "0 20px 48px rgba(0, 0, 0, 0.2)",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            gap: "16px",
            alignItems: "flex-start",
            marginBottom: "20px",
          }}
        >
          <div>
            <h2 style={{ margin: 0, fontSize: "20px" }}>Edit Variant Mapping</h2>
            <p style={{ margin: "8px 0 0", color: "#4a4a4a" }}>
              <strong>{editor.listingName || primaryItem?.listingName || "--"}</strong>
            </p>
            <p style={{ margin: "4px 0 0", color: "#6d7175", fontSize: "12px" }}>
              SourceListingIds:{" "}
              {editor.sourceListingIds.length > 0 ? editor.sourceListingIds.join(", ") : "--"}
            </p>
          </div>
          <s-button onClick={onClose}>Close</s-button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(280px, 360px) 1fr",
            gap: "20px",
          }}
        >
          <div>
            <h3 style={{ marginTop: 0 }}>Choose Shopify Product</h3>
            <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
              <input
                type="text"
                value={editor.searchTerm}
                onChange={(event) => onSearchTermChange(event.currentTarget.value)}
                placeholder="Search by title"
                style={{
                  flex: 1,
                  border: "1px solid #c9cccf",
                  borderRadius: "8px",
                  padding: "10px 12px",
                }}
              />
              <s-button variant="primary" onClick={onSearch} loading={searchBusy}>
                Search
              </s-button>
            </div>
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                marginBottom: "12px",
                fontSize: "13px",
                color: "#4a4a4a",
              }}
            >
              <input
                type="checkbox"
                checked={editor.showOnlyActiveProducts}
                onChange={(event) => onToggleShowOnlyActiveProducts(event.currentTarget.checked)}
              />
              Only show active products
            </label>

            <div
              style={{
                border: "1px solid #e1e3e5",
                borderRadius: "12px",
                overflow: "hidden",
              }}
            >
              {editor.searchResults.length > 0 ? (
                editor.searchResults.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onPickProduct(item)}
                    style={{
                      width: "100%",
                      textAlign: "left",
                      padding: "12px",
                      border: 0,
                      borderBottom: "1px solid #e1e3e5",
                      background:
                        editor.mappedProductId === item.id ? "rgba(0, 128, 96, 0.08)" : "#fff",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ fontWeight: 600 }}>{item.title}</div>
                    <div style={{ fontSize: "12px", color: "#6d7175" }}>{item.status}</div>
                  </button>
                ))
              ) : (
                <div style={{ padding: "12px", color: "#6d7175" }}>
                  Search and choose a Shopify product here.
                </div>
              )}
            </div>
          </div>

          <div>
            <h3 style={{ marginTop: 0 }}>Variant Mapping</h3>
            {selectedProduct ? (
              <>
                <p style={{ marginTop: 0, color: "#4a4a4a" }}>
                  Current mapped product: <strong>{selectedProduct.title}</strong>
                </p>
                <p style={{ marginTop: "4px", color: "#6d7175", fontSize: "12px" }}>
                  This step only saves mapping configuration. It does not run a sync job.
                </p>
                <p style={{ marginTop: "4px", color: "#6d7175", fontSize: "12px" }}>
                  You can leave some ERP rows as <strong>Unmapped</strong> and save only the
                  variant relationships you want to bind right now.
                </p>
                <p style={{ marginTop: "4px", color: "#6d7175", fontSize: "12px" }}>
                  After you choose a Shopify product, the app will try to auto-match Shopify
                  variants using ERP `item_name`, then fall back to SKU / barcode hints.
                </p>
                {hasSingleDefaultVariant ? (
                  <div
                    style={{
                      marginBottom: "12px",
                      padding: "10px 12px",
                      borderRadius: "8px",
                      border: "1px solid #e1e3e5",
                      background: "#f6f6f7",
                      color: "#4a4a4a",
                      fontSize: "12px",
                    }}
                  >
                    This Shopify product has only one variant: <strong>Default Title</strong>.
                    Selecting it maps the ERP row to the product&apos;s single inventory item. If
                    this ERP product has multiple item_id rows, do not map them all to the same
                    Default Title.
                  </div>
                ) : null}
                <table style={{ width: "100%", borderCollapse: "collapse" }}>
                  <thead>
                    <tr>
                      <th align="left" style={{ padding: "8px 0" }}>
                        ERP Variant
                      </th>
                      <th align="left" style={{ padding: "8px 0" }}>
                        Qty
                      </th>
                      <th align="left" style={{ padding: "8px 0" }}>
                        Shopify Variant
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleEditorItems.length > 0 ? (
                      visibleEditorItems.map((item) => (
                        <tr key={item.itemId}>
                          <td style={{ padding: "10px 0" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                              {item.listingImageUrl ? (
                                <img
                                  src={item.listingImageUrl}
                                  alt={item.itemName || item.itemId}
                                  style={{
                                    width: "40px",
                                    height: "40px",
                                    objectFit: "cover",
                                    borderRadius: "8px",
                                    border: "1px solid #e1e3e5",
                                    background: "#fff",
                                    flexShrink: 0,
                                  }}
                                />
                              ) : null}
                              <div>
                                <div style={{ fontWeight: 600 }}>{item.itemName || "--"}</div>
                                <div style={{ fontSize: "12px", color: "#6d7175" }}>
                                  item_code: {item.itemCode || "--"}
                                </div>
                                <div style={{ fontSize: "12px", color: "#6d7175" }}>
                                  item_id: {item.itemId}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td style={{ padding: "10px 0" }}>{item.quantity}</td>
                          <td style={{ padding: "10px 0" }}>
                            <select
                              value={editor.variantSelections[item.itemId] ?? ""}
                              onChange={(event) =>
                                onVariantChange(item.itemId, event.currentTarget.value)
                              }
                              style={{
                                width: "100%",
                                border: "1px solid #c9cccf",
                                borderRadius: "8px",
                                padding: "10px 12px",
                              }}
                            >
                              <option value="">Unmapped</option>
                              {selectedProduct.variants.map((variant) => (
                                <option key={variant.id} value={variant.id}>
                                  {variant.title}
                                  {variant.sku ? ` (${variant.sku})` : ""}
                                </option>
                              ))}
                            </select>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td
                          colSpan={3}
                          style={{ padding: "12px 0", fontSize: "12px", color: "#6d7175" }}
                        >
                          No ERP variants are visible under the current Variants view setting.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </>
            ) : (
              <p style={{ color: "#6d7175" }}>
                Choose a Shopify product first, then assign each ERP variant in this popup.
              </p>
            )}
          </div>
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "24px" }}>
          <s-button onClick={onClose}>Cancel</s-button>
          <s-button variant="primary" onClick={onSave} loading={saveBusy}>
            Save Mapping
          </s-button>
        </div>
      </div>
    </div>
  );
}

function ConfirmActionModal(props: {
  title: string;
  description: string;
  confirmLabel: string;
  confirmTone?: "critical" | "default";
  busy?: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { title, description, confirmLabel, confirmTone = "default", busy = false, onClose, onConfirm } =
    props;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0, 0, 0, 0.48)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        zIndex: 1100,
      }}
    >
      <div
        style={{
          width: "min(520px, 100%)",
          background: "#fff",
          borderRadius: "16px",
          padding: "24px",
          boxShadow: "0 20px 48px rgba(0, 0, 0, 0.2)",
        }}
      >
        <h2 style={{ marginTop: 0, marginBottom: "12px", fontSize: "20px" }}>{title}</h2>
        <p style={{ margin: 0, color: "#4a4a4a", lineHeight: 1.5 }}>{description}</p>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "24px" }}>
          <s-button onClick={onClose} disabled={busy}>
            Cancel
          </s-button>
          {confirmTone === "critical" ? (
            <button
              type="button"
              onClick={onConfirm}
              disabled={busy}
              style={{
                border: 0,
                borderRadius: "10px",
                padding: "10px 16px",
                background: busy ? "#d2d5d8" : "#d82c0d",
                color: "#fff",
                fontWeight: 600,
                cursor: busy ? "not-allowed" : "pointer",
              }}
            >
              {busy ? "Loading..." : confirmLabel}
            </button>
          ) : (
            <s-button variant="primary" onClick={onConfirm} loading={busy}>
              {confirmLabel}
            </s-button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function ProductPushPage() {
  const {
    rows: initialRows,
    shopAdminProductBaseUrl,
    loadError,
  } = useLoaderData<typeof loader>();
  const [rows, setRows] = useState<ProductListRow[]>(initialRows);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [erpItemFilter, setErpItemFilter] = useState("");
  const [shopifyProductFilter, setShopifyProductFilter] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const [currentPage, setCurrentPage] = useState(1);
  const [excludeZeroQtyItems, setExcludeZeroQtyItems] = useState(true);
  const [hideZeroQtyInVariantsView, setHideZeroQtyInVariantsView] = useState(true);
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [selectedRowIds, setSelectedRowIds] = useState<Record<string, boolean>>({});
  const [rowSyncStatusById, setRowSyncStatusById] = useState<Record<string, RowSyncStatus>>({});
  const [activeManualSyncRowId, setActiveManualSyncRowId] = useState<string | null>(null);
  const [activeProductPushRowId, setActiveProductPushRowId] = useState<string | null>(null);
  const [showReloadConfirm, setShowReloadConfirm] = useState(false);
  const [unlinkTarget, setUnlinkTarget] = useState<UnlinkProductState | null>(null);
  const shopify = useAppBridge();
  const revalidator = useRevalidator();
  const selectionFetcher = useFetcher<ActionData>();
  const productSearchFetcher = useFetcher<ActionData>();
  const productDetailFetcher = useFetcher<ActionData>();
  const mappingFetcher = useFetcher<ActionData>();
  const unlinkFetcher = useFetcher<ActionData>();
  const productPushFetcher = useFetcher<ActionData>();
  const manualSyncFetcher = useFetcher<ManualSyncResult>();
  const lastHandledSelectionRef = useRef<ActionData | null>(null);
  const lastHandledMappingRef = useRef<ActionData | null>(null);
  const lastHandledUnlinkRef = useRef<ActionData | null>(null);
  const lastHandledProductPushRef = useRef<ActionData | null>(null);
  const lastHandledManualSyncRef = useRef<ManualSyncResult | null>(null);

  useEffect(() => {
    setRows(initialRows);
    setExpandedRows({});
    setSelectedRowIds({});
  }, [initialRows]);

  useEffect(() => {
    if (!selectionFetcher.data || selectionFetcher.state !== "idle") return;
    if (lastHandledSelectionRef.current === selectionFetcher.data) return;

    lastHandledSelectionRef.current = selectionFetcher.data;

    if (!selectionFetcher.data.ok) {
      shopify.toast.show(selectionFetcher.data.message, { isError: true });
      return;
    }
    if (selectionFetcher.data.intent !== "save-selections") return;
    shopify.toast.show(selectionFetcher.data.message);
    revalidator.revalidate();
  }, [selectionFetcher.data, selectionFetcher.state, revalidator, shopify]);

  useEffect(() => {
    if (!mappingFetcher.data || mappingFetcher.state !== "idle") return;
    if (lastHandledMappingRef.current === mappingFetcher.data) return;

    lastHandledMappingRef.current = mappingFetcher.data;

    if (!mappingFetcher.data.ok) {
      shopify.toast.show(mappingFetcher.data.message, { isError: true });
      return;
    }
    if (mappingFetcher.data.intent !== "save-variant-mappings") return;
    shopify.toast.show(mappingFetcher.data.message);
    setEditor(null);
    revalidator.revalidate();
  }, [mappingFetcher.data, mappingFetcher.state, revalidator, shopify]);

  useEffect(() => {
    if (!unlinkFetcher.data || unlinkFetcher.state !== "idle") return;
    if (lastHandledUnlinkRef.current === unlinkFetcher.data) return;

    lastHandledUnlinkRef.current = unlinkFetcher.data;

    if (!unlinkFetcher.data.ok) {
      shopify.toast.show(unlinkFetcher.data.message, { isError: true });
      return;
    }
    if (unlinkFetcher.data.intent !== "delete-product-mapping") return;

    if (unlinkTarget) {
      setRows((current) =>
        current.map((row) =>
          row.listingId === unlinkTarget.listingId
            ? {
                ...row,
                enabled: false,
                mappedProductId: null,
                mappedProductTitle: null,
                items: row.items.map((item) => ({
                  ...item,
                  mappedVariantId: null,
                  mappedVariantTitle: null,
                })),
              }
            : row,
        ),
      );
      setEditor((current) => (current?.listingId === unlinkTarget.listingId ? null : current));
      setRowSyncStatusById((current) => {
        const next = { ...current };
        delete next[unlinkTarget.listingId];
        return next;
      });
    }

    shopify.toast.show(unlinkFetcher.data.message);
    setUnlinkTarget(null);
    revalidator.revalidate();
  }, [revalidator, shopify, unlinkFetcher.data, unlinkFetcher.state, unlinkTarget]);

  useEffect(() => {
    if (!productPushFetcher.data || productPushFetcher.state !== "idle") return;
    if (lastHandledProductPushRef.current === productPushFetcher.data) return;

    lastHandledProductPushRef.current = productPushFetcher.data;

    if (!productPushFetcher.data.ok) {
      const errorMessage = productPushFetcher.data.message;
      if (activeProductPushRowId) {
        setRowSyncStatusById((current) => ({
          ...current,
          [activeProductPushRowId]: {
            tone: "critical",
            message: errorMessage,
          },
        }));
      }
      shopify.toast.show(errorMessage, { isError: true });
      setActiveProductPushRowId(null);
      return;
    }

    if (productPushFetcher.data.intent !== "push-products") return;

    const summaryParts = [productPushFetcher.data.message];
    if (productPushFetcher.data.skippedMapped.length > 0) {
      summaryParts.push(`skipped mapped: ${productPushFetcher.data.skippedMapped.join(", ")}`);
    }
    if (productPushFetcher.data.failedRows.length > 0) {
      summaryParts.push(
        `failed: ${productPushFetcher.data.failedRows
          .slice(0, 3)
          .map((item) => item.title)
          .join(", ")}${productPushFetcher.data.failedRows.length > 3 ? "..." : ""}`,
      );
    }
    shopify.toast.show(summaryParts.join(" | "));

    if (activeProductPushRowId && productPushFetcher.data.createdCount > 0) {
      setRowSyncStatusById((current) => ({
        ...current,
        [activeProductPushRowId]: {
          tone: "success",
          message: "Product pushed to Shopify",
        },
      }));
    }

    setActiveProductPushRowId(null);
    revalidator.revalidate();
  }, [activeProductPushRowId, productPushFetcher.data, productPushFetcher.state, revalidator, shopify]);

  useEffect(() => {
    const response = manualSyncFetcher.data;
    if (!response || manualSyncFetcher.state !== "idle") return;
    if (lastHandledManualSyncRef.current === response) return;

    lastHandledManualSyncRef.current = response;

    if (!response.ok) {
      const errorMessage = getManualSyncErrorMessage(response);
      if (activeManualSyncRowId) {
        setRowSyncStatusById((current) => ({
          ...current,
          [activeManualSyncRowId]: {
            tone: "critical",
            message: errorMessage,
          },
        }));
        setActiveManualSyncRowId(null);
      }
      shopify.toast.show(errorMessage, { isError: true });
      return;
    }

    const { fetchedCount, syncedCount, missingVendors, missingSkus } = response.data;
    const extraMessages = [];
    if (missingVendors.length > 0) extraMessages.push(`missing vendors: ${missingVendors.join(", ")}`);
    if (missingSkus.length > 0) extraMessages.push(`missing SKUs: ${missingSkus.join(", ")}`);

    shopify.toast.show(
      [`Synced ${syncedCount}/${fetchedCount}`, ...extraMessages].join(" | "),
    );
    if (activeManualSyncRowId) {
      setRowSyncStatusById((current) => ({
        ...current,
        [activeManualSyncRowId]: {
          tone:
            missingVendors.length > 0 || missingSkus.length > 0 || syncedCount === 0
              ? "info"
              : "success",
          message:
            syncedCount === 0
              ? "No rows synced"
              : `Synced ${syncedCount}/${fetchedCount}`,
        },
      }));
      setActiveManualSyncRowId(null);
    }
    revalidator.revalidate();
  }, [
    activeManualSyncRowId,
    manualSyncFetcher.data,
    manualSyncFetcher.state,
    revalidator,
    shopify,
  ]);

  useEffect(() => {
    const response = productSearchFetcher.data;
    if (!response || productSearchFetcher.state !== "idle") return;
    if (!response.ok) {
      shopify.toast.show(response.message, { isError: true });
      return;
    }

    if (response.intent === "search-products") {
      setEditor((current) =>
        current
          ? {
              ...current,
              searchResults: response.items,
            }
          : current,
      );
    }
  }, [productSearchFetcher.data, productSearchFetcher.state, shopify]);

  useEffect(() => {
    const response = productDetailFetcher.data;
    if (!response || productDetailFetcher.state !== "idle") return;
    if (!response.ok) {
      shopify.toast.show(response.message, { isError: true });
      return;
    }

    if (response.intent === "load-product") {
      setEditor((current) => {
        if (!current) return current;

        const loadedProduct = response.product;
        const defaultVariant =
          current.items.length === 1 ? getSingleDefaultVariant(loadedProduct) : null;
        const nextSelections: Record<string, string> = {};
        const validVariantIds = new Set(
          loadedProduct.variants.map((variant: ShopifyVariantOption) => variant.id),
        );

        for (const item of current.items) {
          const preservedVariantId =
            current.variantSelections[item.itemId] || item.mappedVariantId || "";
          const autoMatchedVariant = autoMatchVariantForItem(loadedProduct, item);
          nextSelections[item.itemId] = validVariantIds.has(preservedVariantId)
            ? preservedVariantId
            : item.quantity <= 0
              ? ""
              : autoMatchedVariant?.id ?? defaultVariant?.id ?? "";
        }

        return {
          ...current,
          mappedProductId: loadedProduct.id,
          mappedProductTitle: loadedProduct.title,
          product: loadedProduct,
          variantSelections: nextSelections,
        };
      });
    }
  }, [productDetailFetcher.data, productDetailFetcher.state, shopify]);

  const selectionBusy = selectionFetcher.state !== "idle";
  const searchBusy = productSearchFetcher.state !== "idle";
  const saveBusy = mappingFetcher.state !== "idle";
  const unlinkBusy = unlinkFetcher.state !== "idle";
  const manualSyncBusy = manualSyncFetcher.state !== "idle";
  const productPushBusy = productPushFetcher.state !== "idle";
  const reloadBusy = revalidator.state !== "idle";
  const filteredRows = useMemo(() => {
    const normalizedErpItemFilter = erpItemFilter.trim().toLowerCase();
    const normalizedShopifyProductFilter = shopifyProductFilter.trim().toLowerCase();

    return [...rows]
      .filter((row) => {
        if (!normalizedErpItemFilter && !normalizedShopifyProductFilter) return true;

        const erpHaystack = [
          row.listingName,
          row.itemName,
          row.itemCode,
          row.itemId,
          row.listingId,
          row.vendor,
          row.title,
          ...row.items.flatMap((item) => [
            item.listingName ?? "",
            item.itemName ?? "",
            item.itemCode ?? "",
            item.itemId,
            item.listingId,
            item.sku,
          ]),
        ]
          .join(" ")
          .toLowerCase();

        const shopifyHaystack = [row.mappedProductTitle ?? "", row.mappedProductId ?? ""]
          .join(" ")
          .toLowerCase();

        if (normalizedErpItemFilter && !erpHaystack.includes(normalizedErpItemFilter)) {
          return false;
        }

        if (
          normalizedShopifyProductFilter &&
          !shopifyHaystack.includes(normalizedShopifyProductFilter)
        ) {
          return false;
        }

        return true;
      })
      .sort((a, b) => {
        if (b.quantity !== a.quantity) return b.quantity - a.quantity;
        return a.title.localeCompare(b.title, "en");
      });
  }, [erpItemFilter, rows, shopifyProductFilter]);
  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const pagedRows = useMemo(() => {
    const safePage = Math.min(currentPage, totalPages);
    const start = (safePage - 1) * pageSize;
    return filteredRows.slice(start, start + pageSize);
  }, [currentPage, filteredRows, pageSize, totalPages]);
  const selectedCount = useMemo(
    () => Object.values(selectedRowIds).filter(Boolean).length,
    [selectedRowIds],
  );

  useEffect(() => {
    setCurrentPage(1);
  }, [erpItemFilter, pageSize, shopifyProductFilter]);

  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const openEditor = (row: ProductListRow) => {
    setEditor({
      listingId: row.listingId,
      sourceListingIds: row.sourceListingIds,
      listingName: row.listingName,
      title: row.title,
      enabled: row.enabled,
      vendor: row.vendor,
      items: row.items,
      searchTerm: row.mappedProductTitle || row.listingName || row.title,
      showOnlyActiveProducts: true,
      searchResults: [],
      mappedProductId: row.mappedProductId,
      mappedProductTitle: row.mappedProductTitle,
      product: null,
      variantSelections: Object.fromEntries(
        row.items.map((item) => [item.itemId, item.mappedVariantId ?? ""]),
      ),
    });

    if (row.mappedProductId) {
      const formData = new FormData();
      formData.set("intent", "load-product");
      formData.set("productId", row.mappedProductId);
      productDetailFetcher.submit(formData, { method: "post" });
    }
  };

  const submitSelectionRows = (nextRows: ProductListRow[]) => {
    selectionFetcher.submit(
      {
        intent: "save-selections",
        rows: JSON.stringify(buildSelectionPayload(nextRows)),
      },
      { method: "post" },
    );
  };

  const applyAutoSyncToSelected = (enabled: boolean) => {
    const selectedIds = Object.entries(selectedRowIds)
      .filter(([, checked]) => checked)
      .map(([listingId]) => listingId);

    if (selectedIds.length === 0) {
      shopify.toast.show("Select at least one ERP item first.", { isError: true });
      return;
    }

    const selectedSet = new Set(selectedIds);
    const targetRows = rows.filter((row) => selectedSet.has(row.listingId));

    if (enabled) {
      const unmappedRows = targetRows.filter((row) => !row.mappedProductId);
      if (unmappedRows.length > 0) {
        shopify.toast.show(
          `Map Shopify products first: ${unmappedRows
            .slice(0, 3)
            .map((row) => row.listingName || row.itemCode)
            .join(", ")}${unmappedRows.length > 3 ? "..." : ""}`,
          { isError: true },
        );
        return;
      }
    }

    const nextRows = rows.map((row) =>
      selectedSet.has(row.listingId) ? { ...row, enabled } : row,
    );
    setRows(nextRows);
    submitSelectionRows(nextRows);
  };

  const applyAutoSyncToRow = (listingId: string, enabled: boolean) => {
    const row = rows.find((item) => item.listingId === listingId);
    if (!row) return;

    if (enabled && !row.mappedProductId) {
      shopify.toast.show("Choose a Shopify product before enabling Auto-Sync.", {
        isError: true,
      });
      return;
    }

    const nextRows = rows.map((item) =>
      item.listingId === listingId ? { ...item, enabled } : item,
    );
    setRows(nextRows);
    submitSelectionRows(nextRows);
  };

  const runManualSync = (row: ProductListRow) => {
    if (!row.mappedProductId) {
      shopify.toast.show("Choose a Shopify product before manual Sync.", {
        isError: true,
      });
      return;
    }

    const mappedItems = row.items.filter((item) => Boolean(item.mappedVariantId));
    if (mappedItems.length === 0) {
      shopify.toast.show("Map at least one ERP variant before manual Sync.", {
        isError: true,
      });
      return;
    }

    const primaryMappedItem = mappedItems[0];
    const listingId = (primaryMappedItem?.listingId || row.items[0]?.listingId || "").trim();
    if (!listingId) {
      shopify.toast.show("Missing ERP listing_id for this item.", { isError: true });
      return;
    }

    setActiveManualSyncRowId(row.listingId);
    setRowSyncStatusById((current) => ({
      ...current,
      [row.listingId]: {
        tone: "info",
        message: "Syncing...",
      },
    }));

    manualSyncFetcher.submit(
      {
        listingId,
        ...(mappedItems.length === 1 ? { itemId: primaryMappedItem.itemId } : {}),
        vendor: row.vendor,
        bypassAutoSync: "true",
      },
      {
        method: "post",
        action: "/api/erp/inventory/pull",
      },
    );
  };

  const saveVariantMappings = () => {
    if (!editor?.mappedProductId || !editor.product) {
      shopify.toast.show("Choose a Shopify product before saving.", { isError: true });
      return;
    }

    const singleDefaultVariant =
      editor.items.length === 1 ? getSingleDefaultVariant(editor.product) : null;
    const variantById = new Map(editor.product.variants.map((variant) => [variant.id, variant]));
    const mappings = editor.items.map((item) => {
      const selectedVariantId = editor.variantSelections[item.itemId] || null;
      const variant =
        (selectedVariantId ? variantById.get(selectedVariantId) : null) ?? singleDefaultVariant;

      return {
        sku: item.sku,
        variantId: variant?.id ?? null,
        inventoryItemId: variant?.inventoryItemId ?? null,
        barcode: variant?.barcode ?? null,
        variantTitle: variant?.title ?? null,
      };
    });

    mappingFetcher.submit(
      {
        intent: "save-variant-mappings",
        listingId: editor.listingId,
        sourceListingIds: JSON.stringify(editor.sourceListingIds),
        title: editor.title,
        enabled: String(editor.enabled),
        mappedProductId: editor.mappedProductId,
        mappedProductTitle: editor.mappedProductTitle ?? "",
        mappings: JSON.stringify(mappings),
      },
      { method: "post" },
    );
  };

  const pushProducts = (targetRows: ProductListRow[], activeRowId: string | null) => {
    if (targetRows.length === 0) {
      shopify.toast.show("Select at least one ERP item first.", { isError: true });
      return;
    }

    setActiveProductPushRowId(activeRowId);
    productPushFetcher.submit(
      {
        intent: "push-products",
        rows: JSON.stringify(buildProductPushPayload(targetRows)),
        excludeZeroQtyItems: String(excludeZeroQtyItems),
      },
      { method: "post" },
    );
  };

  const pushSelectedProducts = () => {
    const selectedIds = new Set(
      Object.entries(selectedRowIds)
        .filter(([, checked]) => checked)
        .map(([listingId]) => listingId),
    );
    const targetRows = rows.filter((row) => selectedIds.has(row.listingId));
    pushProducts(targetRows, null);
  };

  const pushSingleProduct = (row: ProductListRow) => {
    if (row.mappedProductId) {
      shopify.toast.show("This ERP product is already mapped to Shopify.", { isError: true });
      return;
    }
    pushProducts([row], row.listingId);
  };

  return (
    <s-page heading="Product Push Mapping">
      <s-section heading="Purpose">
        <s-paragraph>
          Choose which ERP products can be pushed, map them to existing Shopify products, create
          new Shopify products directly from ERP rows, and edit variant relationships in one popup.
        </s-paragraph>
      </s-section>

      <s-section heading="Push Setting">
        <div style={{ display: "grid", gap: "12px" }}>
          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "10px",
              color: "#4a4a4a",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={excludeZeroQtyItems}
              onChange={(event) => setExcludeZeroQtyItems(event.currentTarget.checked)}
              style={{ marginTop: "2px" }}
            />
            <span>
              <strong>Do not Push QTY=0 item_id</strong>
              <br />
              <span style={{ fontSize: "12px", color: "#6d7175" }}>
                Enabled by default. ERP variants with QTY=0 will be skipped during Product Push.
              </span>
            </span>
          </label>

          <label
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "10px",
              color: "#4a4a4a",
              cursor: "pointer",
            }}
          >
            <input
              type="checkbox"
              checked={hideZeroQtyInVariantsView}
              onChange={(event) => setHideZeroQtyInVariantsView(event.currentTarget.checked)}
              style={{ marginTop: "2px" }}
            />
            <span>
              <strong>Hide QTY=0 in Variants view</strong>
              <br />
              <span style={{ fontSize: "12px", color: "#6d7175" }}>
                Enabled by default. ERP variants with QTY=0 will be hidden in the row Variants
                view and Edit Variant Mapping popup.
              </span>
            </span>
          </label>
        </div>
      </s-section>

      {loadError ? (
        <s-section heading="Status">
          <s-paragraph>{loadError}</s-paragraph>
        </s-section>
      ) : null}

      <s-section heading="Filter">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "minmax(240px, 1fr) minmax(240px, 1fr)",
            gap: "12px",
            alignItems: "end",
          }}
        >
          <s-text-field
            label="Filter ERP Item"
            value={erpItemFilter}
            placeholder="Search item_name, item_code, item_id, listing_id, vendor"
            onChange={(event) => setErpItemFilter(event.currentTarget.value)}
          ></s-text-field>
          <s-text-field
            label="Filter Shopify Product"
            value={shopifyProductFilter}
            placeholder="Search mapped Shopify product"
            onChange={(event) => setShopifyProductFilter(event.currentTarget.value)}
          ></s-text-field>
        </div>
        <s-paragraph>
          Sorted by Qty descending by default. Showing {filteredRows.length} ERP items.
        </s-paragraph>
      </s-section>

      <s-section heading="Product List">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "12px",
            flexWrap: "wrap",
            marginBottom: "12px",
            paddingBottom: "12px",
            borderBottom: "1px solid #e1e3e5",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "13px", color: "#6d7175" }}>Bulk select:</span>
            <s-button
              onClick={() =>
                setSelectedRowIds((current) => {
                  const next = { ...current };
                  for (const row of pagedRows) next[row.listingId] = true;
                  return next;
                })
              }
              disabled={selectionBusy || pagedRows.length === 0}
            >
              Select Current Page
            </s-button>
            <s-button
              onClick={() =>
                setSelectedRowIds(
                  Object.fromEntries(filteredRows.map((row) => [row.listingId, true])),
                )
              }
              disabled={selectionBusy || filteredRows.length === 0}
            >
              Select Filtered
            </s-button>
            <s-button
              onClick={() => setSelectedRowIds({})}
              disabled={selectionBusy || selectedCount === 0}
            >
              Clear Selection
            </s-button>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            <span style={{ fontSize: "13px", color: "#6d7175" }}>Batch actions:</span>
            <s-button
              variant="primary"
              onClick={() => applyAutoSyncToSelected(true)}
              loading={selectionBusy}
              disabled={selectionBusy || Boolean(loadError) || selectedCount === 0}
            >
              Auto Sync
            </s-button>
            <s-button
              onClick={() => applyAutoSyncToSelected(false)}
              loading={selectionBusy}
              disabled={selectionBusy || Boolean(loadError) || selectedCount === 0}
            >
              Disable Auto-Sync
            </s-button>
            <s-button
              onClick={pushSelectedProducts}
              loading={productPushBusy && !activeProductPushRowId}
              disabled={productPushBusy || Boolean(loadError) || selectedCount === 0}
            >
              Push Product
            </s-button>
          </div>
        </div>
        <div style={{ fontSize: "12px", color: "#6d7175", marginBottom: "12px" }}>
          Selected {selectedCount} items. Auto Sync products are the only ones that should
          participate in Auto-Sync Settings automatic updates.
        </div>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th align="left" style={{ paddingBottom: "12px" }}>
                Select
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                Image
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                ERP Item
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                Shopify Product
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                Variants
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                ERP Info
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {pagedRows.map((row) => {
              const mappedCount = row.items.filter((item) => item.mappedVariantId).length;
              const isExpanded = Boolean(expandedRows[row.listingId]);
              const rowSyncStatus = rowSyncStatusById[row.listingId];
              const isSyncingThisRow = manualSyncBusy && activeManualSyncRowId === row.listingId;
              const mappedProductResourceId = extractShopifyResourceId(row.mappedProductId);
              const mappedProductAdminUrl =
                mappedProductResourceId && shopAdminProductBaseUrl
                  ? `${shopAdminProductBaseUrl}/${mappedProductResourceId}`
                  : null;

              return (
                <Fragment key={row.listingId}>
                  <tr style={{ borderTop: "1px solid #e1e3e5" }}>
                    <td style={{ padding: "14px 8px 14px 0" }}>
                      <input
                        type="checkbox"
                        checked={Boolean(selectedRowIds[row.listingId])}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setSelectedRowIds((current) => ({
                            ...current,
                            [row.listingId]: checked,
                          }));
                        }}
                      />
                    </td>
                    <td style={{ padding: "14px 8px 14px 0" }}>
                      {row.listingImageUrl ? (
                        <img
                          src={row.listingImageUrl}
                          alt={row.itemName}
                          style={{
                            width: "56px",
                            height: "56px",
                            objectFit: "cover",
                            borderRadius: "8px",
                            border: "1px solid #e1e3e5",
                            background: "#fff",
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            width: "56px",
                            height: "56px",
                            borderRadius: "8px",
                            border: "1px solid #e1e3e5",
                            background: "#f6f6f7",
                            color: "#6d7175",
                            fontSize: "12px",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          No image
                        </div>
                      )}
                    </td>
                    <td style={{ padding: "14px 8px 14px 0" }}>
                      <div style={{ fontWeight: 600 }}>{row.listingName || "--"}</div>
                      <div style={{ fontSize: "12px", color: "#6d7175" }}>
                        SourceListingIds:{" "}
                        {row.sourceListingIds.length > 0
                          ? row.sourceListingIds.join(", ")
                          : row.items[0]?.listingId ?? "--"}
                      </div>
                    </td>
                    <td style={{ padding: "14px 8px 14px 0", minWidth: "260px" }}>
                      {row.mappedProductTitle ? (
                        <div>
                          <div>
                            {mappedProductAdminUrl ? (
                              <a
                                href={mappedProductAdminUrl}
                                target="_blank"
                                rel="noreferrer"
                                style={{
                                  color: "#005bd3",
                                  textDecoration: "underline",
                                }}
                              >
                                {row.mappedProductTitle}
                              </a>
                            ) : (
                              row.mappedProductTitle
                            )}
                          </div>
                          <div style={{ fontSize: "12px", color: "#6d7175" }}>
                            {row.enabled ? "Auto Sync enabled" : "Auto Sync disabled"}
                          </div>
                        </div>
                      ) : (
                        <div>
                          <div style={{ color: "#6d7175" }}>Unmapped</div>
                          <div style={{ fontSize: "12px", color: "#6d7175" }}>
                            {row.enabled ? "Auto Sync enabled" : "Auto Sync disabled"}
                          </div>
                        </div>
                      )}
                      <div style={{ marginTop: "8px" }}>
                        <s-button
                          onClick={() => openEditor(row)}
                          disabled={unlinkBusy && unlinkTarget?.listingId === row.listingId}
                        >
                          {row.mappedProductId ? "Change Product" : "Choose Product"}
                        </s-button>
                      </div>
                      {row.mappedProductId ? (
                        <div style={{ marginTop: "6px" }}>
                          <button
                            type="button"
                            onClick={() =>
                              setUnlinkTarget({
                                listingId: row.listingId,
                                sourceListingIds: row.sourceListingIds,
                                productTitle:
                                  row.mappedProductTitle || row.listingName || row.title || row.listingId,
                                skuKeys: buildDeleteSkuKeys(row),
                              })
                            }
                            disabled={unlinkBusy}
                            style={{
                              border: 0,
                              padding: 0,
                              background: "transparent",
                              color: unlinkBusy ? "#8c9196" : "#b42318",
                              fontSize: "12px",
                              lineHeight: 1.4,
                              cursor: unlinkBusy ? "not-allowed" : "pointer",
                              textDecoration: "underline",
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      ) : null}
                    </td>
                    <td style={{ padding: "14px 8px 14px 0" }}>
                      <div>{mappedCount}/{row.items.length}</div>
                      <div style={{ marginTop: "8px" }}>
                        <s-button
                          onClick={() =>
                            setExpandedRows((current) => ({
                              ...current,
                              [row.listingId]: !current[row.listingId],
                            }))
                          }
                        >
                          {isExpanded ? "Hide" : "View"}
                        </s-button>
                      </div>
                    </td>
                    <td style={{ padding: "14px 8px 14px 0" }}>
                      <div>{row.vendor}</div>
                      <div style={{ fontSize: "12px", color: "#6d7175" }}>
                        Qty: {row.quantity}
                      </div>
                    </td>
                    <td style={{ padding: "14px 0" }}>
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        <s-button
                          onClick={() => runManualSync(row)}
                          loading={isSyncingThisRow}
                          disabled={manualSyncBusy}
                        >
                          Sync
                        </s-button>
                        <s-button
                          onClick={() => applyAutoSyncToRow(row.listingId, !row.enabled)}
                          loading={selectionBusy}
                          disabled={selectionBusy}
                        >
                          {row.enabled ? "Disable Auto-Sync" : "Auto-Sync"}
                        </s-button>
                        <s-button
                          onClick={() => pushSingleProduct(row)}
                          loading={productPushBusy && activeProductPushRowId === row.listingId}
                          disabled={productPushBusy || Boolean(row.mappedProductId)}
                        >
                          {row.mappedProductId ? "Pushed" : "Push Product"}
                        </s-button>
                      </div>
                      {rowSyncStatus ? (
                        <div
                          style={{
                            marginTop: "8px",
                            fontSize: "12px",
                            color:
                              rowSyncStatus.tone === "critical"
                                ? "#8e1f0b"
                                : rowSyncStatus.tone === "success"
                                  ? "#0a7a5c"
                                  : "#6d7175",
                          }}
                        >
                          {rowSyncStatus.message}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                  {isExpanded ? (
                    <tr>
                      <td colSpan={7} style={{ padding: "0 0 16px" }}>
                        <div
                          style={{
                            background: "#f6f6f7",
                            border: "1px solid #e1e3e5",
                            borderRadius: "12px",
                            padding: "12px 16px",
                          }}
                        >
                          <div style={{ fontWeight: 600, marginBottom: "10px" }}>ERP Variants</div>
                          <table style={{ width: "100%", borderCollapse: "collapse" }}>
                            <thead>
                              <tr>
                                <th align="left" style={{ paddingBottom: "8px" }}>Image</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>item_name</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>item_code</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>listing_id</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>item_id</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>Qty</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>Mapped Variant</th>
                              </tr>
                            </thead>
                            <tbody>
                              {getSortedVariantRows(
                                hideZeroQtyInVariantsView
                                  ? row.items.filter((item) => item.quantity > 0)
                                  : row.items,
                              ).length > 0 ? (
                                getSortedVariantRows(
                                  hideZeroQtyInVariantsView
                                    ? row.items.filter((item) => item.quantity > 0)
                                    : row.items,
                                ).map((item) => (
                                  <tr key={`${row.listingId}-${item.sku}-${item.listingId}`}>
                                    <td style={{ padding: "8px 0" }}>
                                      {item.listingImageUrl ? (
                                        <img
                                          src={item.listingImageUrl}
                                          alt={item.itemName || item.itemId}
                                          style={{
                                            width: "40px",
                                            height: "40px",
                                            objectFit: "cover",
                                            borderRadius: "8px",
                                            border: "1px solid #e1e3e5",
                                            background: "#fff",
                                          }}
                                        />
                                      ) : (
                                        <div
                                          style={{
                                            width: "40px",
                                            height: "40px",
                                            borderRadius: "8px",
                                            border: "1px solid #e1e3e5",
                                            background: "#f6f6f7",
                                          }}
                                        />
                                      )}
                                    </td>
                                    <td style={{ padding: "8px 0" }}>{item.itemName || "--"}</td>
                                  <td style={{ padding: "8px 0" }}>{item.itemCode || "--"}</td>
                                    <td style={{ padding: "8px 0" }}>{item.listingId}</td>
                                    <td style={{ padding: "8px 0" }}>{item.itemId}</td>
                                    <td style={{ padding: "8px 0" }}>{item.quantity}</td>
                                    <td style={{ padding: "8px 0" }}>
                                      {item.mappedVariantTitle || (
                                        <span style={{ color: "#6d7175" }}>Unmapped</span>
                                      )}
                                    </td>
                                  </tr>
                                ))
                              ) : (
                                <tr>
                                  <td style={{ padding: "8px 0" }}>
                                    <span style={{ color: "#6d7175" }}>--</span>
                                  </td>
                                  <td
                                    colSpan={6}
                                    style={{ padding: "8px 0", fontSize: "12px", color: "#6d7175" }}
                                  >
                                    No ERP variants are visible under the current Variants view setting.
                                  </td>
                                </tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      </td>
                    </tr>
                  ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {filteredRows.length === 0 ? (
          <s-paragraph>No ERP items match the current filters.</s-paragraph>
        ) : null}
      </s-section>

      <s-section heading="Pagination">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
          <div>
            <label
              style={{
                display: "block",
                fontSize: "12px",
                color: "#6d7175",
                marginBottom: "6px",
              }}
            >
              Page Size
            </label>
            <select
              value={String(pageSize)}
              onChange={(event) =>
                setPageSize(Math.min(200, Number(event.currentTarget.value) || 50))
              }
              style={{
                minWidth: "140px",
                border: "1px solid #c9cccf",
                borderRadius: "8px",
                padding: "10px 12px",
                background: "#fff",
              }}
            >
              {[50, 100, 150, 200].map((size) => (
                <option key={size} value={size}>
                  {size} / page
                </option>
              ))}
            </select>
          </div>
          <div style={{ fontSize: "12px", color: "#6d7175" }}>
            Page {Math.min(currentPage, totalPages)} / {totalPages}
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <s-button
              onClick={() => setCurrentPage((current) => Math.max(1, current - 1))}
              disabled={currentPage <= 1}
            >
              Previous
            </s-button>
            <s-button
              onClick={() => setCurrentPage((current) => Math.min(totalPages, current + 1))}
              disabled={currentPage >= totalPages}
            >
              Next
            </s-button>
          </div>
        </div>
      </s-section>

      <div
        style={{
          marginTop: "24px",
          display: "flex",
          justifyContent: "flex-end",
        }}
      >
        <button
          type="button"
          onClick={() => setShowReloadConfirm(true)}
          disabled={reloadBusy}
          style={{
            border: 0,
            borderRadius: "10px",
            padding: "10px 16px",
            background: reloadBusy ? "#d2d5d8" : "#d82c0d",
            color: "#fff",
            fontWeight: 600,
            cursor: reloadBusy ? "not-allowed" : "pointer",
          }}
        >
          {reloadBusy ? "Reloading..." : "Reload ERP List"}
        </button>
      </div>

      {editor ? (
        <ProductEditorModal
          editor={editor}
          searchBusy={searchBusy}
          saveBusy={saveBusy}
          hideZeroQtyItems={hideZeroQtyInVariantsView}
          onClose={() => setEditor(null)}
          onSearchTermChange={(value) =>
            setEditor((current) => (current ? { ...current, searchTerm: value } : current))
          }
          onToggleShowOnlyActiveProducts={(checked) => {
            setEditor((current) =>
              current ? { ...current, showOnlyActiveProducts: checked } : current,
            );
            if (!editor) return;
            productSearchFetcher.submit(
              {
                intent: "search-products",
                query: editor.searchTerm,
                activeOnly: String(checked),
              },
              { method: "post" },
            );
          }}
          onSearch={() => {
            if (!editor) return;
            productSearchFetcher.submit(
              {
                intent: "search-products",
                query: editor.searchTerm,
                activeOnly: String(editor.showOnlyActiveProducts),
              },
              { method: "post" },
            );
          }}
          onPickProduct={(product) => {
            setEditor((current) =>
              current
                ? {
                    ...current,
                    mappedProductId: product.id,
                    mappedProductTitle: product.title,
                  }
                : current,
            );
            productDetailFetcher.submit(
              {
                intent: "load-product",
                productId: product.id,
              },
              { method: "post" },
            );
          }}
          onVariantChange={(itemId, variantId) =>
            setEditor((current) =>
              current
                ? {
                    ...current,
                    variantSelections: {
                      ...current.variantSelections,
                      [itemId]: variantId,
                    },
                  }
                : current,
            )
          }
          onSave={saveVariantMappings}
        />
      ) : null}

      {showReloadConfirm ? (
        <ConfirmActionModal
          title="Reload ERP List?"
          description="This will re-fetch the ERP product list and refresh the current Product Mapping page. Unsaved local selection changes on this screen may be replaced by the latest ERP data."
          confirmLabel="Reload ERP List"
          confirmTone="critical"
          busy={reloadBusy}
          onClose={() => setShowReloadConfirm(false)}
          onConfirm={() => {
            setShowReloadConfirm(false);
            revalidator.revalidate();
          }}
        />
      ) : null}

      {unlinkTarget ? (
        <ConfirmActionModal
          title="Remove Shopify product link?"
          description={`This only removes the local Product Mapping link for "${unlinkTarget.productTitle}". The real Shopify product will stay in your store, but this ERP row will become unmapped and its variant mappings will be cleared.`}
          confirmLabel="Delete Link"
          confirmTone="critical"
          busy={unlinkBusy}
          onClose={() => setUnlinkTarget(null)}
          onConfirm={() =>
            unlinkFetcher.submit(
              {
                intent: "delete-product-mapping",
                listingId: unlinkTarget.listingId,
                sourceListingIds: JSON.stringify(unlinkTarget.sourceListingIds),
                skuKeys: JSON.stringify(unlinkTarget.skuKeys),
              },
              { method: "post" },
            )
          }
        />
      ) : null}
    </s-page>
  );
}
