import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import type { Route } from "./+types/app.products";
import db from "../db.server";
import { fetchErpListings, type ErpListingRecord } from "../lib/erp-listing.server";
import { HttpError } from "../lib/api.server";
import { authenticate } from "../shopify.server";

type VariantMappingRow = {
  listingId: string;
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
  title: string;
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
  | ErrorActionData;

type SelectionInputRow = {
  listingId: string;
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

type EditorState = {
  listingId: string;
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
  return item.itemCode?.trim() || item.itemId;
}

function getSingleDefaultVariant(product: ShopifyProductDetail | null): ShopifyVariantOption | null {
  if (!product || product.variants.length !== 1) return null;
  const [variant] = product.variants;
  return variant?.title === "Default Title" ? variant : null;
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
      .map(([listingId, items]) => {
        const firstItem = items[0];
        const saved = mappingByListingId.get(listingId) ?? mappingByListingId.get(firstItem?.listingId ?? "");
        const itemRows: VariantMappingRow[] = items.map((item) => {
          const sku = getSkuKey(item);
          const currentMapping = skuMapByKey.get(sku);

          return {
            listingId: item.listingId,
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
          listingId,
          title:
            firstItem?.itemName?.trim() ||
            firstItem?.itemCode?.trim() ||
            firstItem?.itemId ||
            listingId,
          itemName:
            firstItem?.itemName?.trim() ||
            firstItem?.listingName?.trim() ||
            firstItem?.itemCode?.trim() ||
            firstItem?.itemId ||
            listingId,
          itemId: firstItem?.itemId ?? "",
          itemCode: firstItem?.itemCode?.trim() || listingId,
          listingImageUrl: firstItem?.listingImageUrl ?? null,
          vendor: firstItem?.vendor ?? "",
          quantity: items.reduce((sum, item) => sum + item.quantity, 0),
          enabled: saved?.enabled ?? false,
          mappedProductId: saved?.mappedProductId ?? null,
          mappedProductTitle: saved?.mappedProductTitle ?? null,
          items: itemRows,
        };
      })
      .sort((a, b) => a.title.localeCompare(b.title, "en"));

    return { rows } satisfies LoaderData;
  } catch (error) {
    return {
      rows: [],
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
          if (!row.listingId) continue;

          if (!row.enabled && !row.mappedProductId) {
            await tx.productPushMapping.deleteMany({
              where: {
                shop,
                listingId: row.listingId,
              },
            });
            continue;
          }

          await tx.productPushMapping.upsert({
            where: {
              shop_listingId: {
                shop,
                listingId: row.listingId,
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
              listingId: row.listingId,
              title: row.title || null,
              enabled: row.enabled,
              mappedProductId: row.mappedProductId,
              mappedProductTitle: row.mappedProductTitle,
            },
          });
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

        await tx.productPushMapping.upsert({
          where: {
            shop_listingId: {
              shop,
              listingId,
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
            listingId,
            title: title || null,
            enabled,
            mappedProductId,
            mappedProductTitle: mappedProductTitle || null,
          },
        });
      });

      return Response.json({
        ok: true,
        intent,
        message: "Saved product and variant mappings.",
      } satisfies SaveVariantMappingsActionData);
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
    title: row.title,
    enabled: row.enabled,
    mappedProductId: row.mappedProductId,
    mappedProductTitle: row.mappedProductTitle,
  }));
}

function ProductEditorModal(props: {
  editor: EditorState;
  searchBusy: boolean;
  saveBusy: boolean;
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
              {primaryItem?.itemCode || "--"}
              {primaryItem?.itemName ? ` (${primaryItem.itemName})` : ""}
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
                    {editor.items.map((item) => (
                      <tr key={item.itemId}>
                        <td style={{ padding: "10px 0" }}>
                          <div style={{ fontWeight: 600 }}>{item.itemId}</div>
                          <div style={{ fontSize: "12px", color: "#6d7175" }}>
                            item_code: {item.itemCode || "--"}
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
                    ))}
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

export default function ProductPushPage() {
  const { rows: initialRows, loadError } = useLoaderData<typeof loader>();
  const [rows, setRows] = useState<ProductListRow[]>(initialRows);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [erpItemFilter, setErpItemFilter] = useState("");
  const [shopifyProductFilter, setShopifyProductFilter] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const [currentPage, setCurrentPage] = useState(1);
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({});
  const [selectedRowIds, setSelectedRowIds] = useState<Record<string, boolean>>({});
  const [rowSyncStatusById, setRowSyncStatusById] = useState<Record<string, RowSyncStatus>>({});
  const [activeManualSyncRowId, setActiveManualSyncRowId] = useState<string | null>(null);
  const shopify = useAppBridge();
  const revalidator = useRevalidator();
  const selectionFetcher = useFetcher<ActionData>();
  const productSearchFetcher = useFetcher<ActionData>();
  const productDetailFetcher = useFetcher<ActionData>();
  const mappingFetcher = useFetcher<ActionData>();
  const manualSyncFetcher = useFetcher<ManualSyncResult>();
  const lastHandledSelectionRef = useRef<ActionData | null>(null);
  const lastHandledMappingRef = useRef<ActionData | null>(null);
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
          const currentVariantId =
            current.variantSelections[item.itemId] || item.mappedVariantId || "";
          nextSelections[item.itemId] = validVariantIds.has(currentVariantId)
            ? currentVariantId
            : defaultVariant?.id ?? "";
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
  const manualSyncBusy = manualSyncFetcher.state !== "idle";
  const filteredRows = useMemo(() => {
    const normalizedErpItemFilter = erpItemFilter.trim().toLowerCase();
    const normalizedShopifyProductFilter = shopifyProductFilter.trim().toLowerCase();

    return [...rows]
      .filter((row) => {
        if (!normalizedErpItemFilter && !normalizedShopifyProductFilter) return true;

        const erpHaystack = [
          row.itemName,
          row.itemCode,
          row.itemId,
          row.listingId,
          row.vendor,
          row.title,
          ...row.items.flatMap((item) => [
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
        return a.itemCode.localeCompare(b.itemCode, "en");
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
  const allPagedRowsSelected =
    pagedRows.length > 0 && pagedRows.every((row) => Boolean(selectedRowIds[row.listingId]));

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
      title: row.title,
      enabled: row.enabled,
      vendor: row.vendor,
      items: row.items,
      searchTerm: row.mappedProductTitle || row.title,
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
            .map((row) => row.itemCode)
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
        title: editor.title,
        enabled: String(editor.enabled),
        mappedProductId: editor.mappedProductId,
        mappedProductTitle: editor.mappedProductTitle ?? "",
        mappings: JSON.stringify(mappings),
      },
      { method: "post" },
    );
  };

  return (
    <s-page heading="Product Push Mapping">
      <s-section heading="Purpose">
        <s-paragraph>
          Choose which ERP products can be pushed, map them to existing Shopify products,
          and edit variant relationships in one popup instead of opening a separate product.
        </s-paragraph>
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
            gridTemplateColumns: "minmax(240px, 1fr) minmax(240px, 1fr) auto",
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
              onChange={(event) => setPageSize(Math.min(200, Number(event.currentTarget.value) || 50))}
              style={{
                minWidth: "120px",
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
              All Select (Page)
            </s-button>
            <s-button
              onClick={() =>
                setSelectedRowIds(
                  Object.fromEntries(filteredRows.map((row) => [row.listingId, true])),
                )
              }
              disabled={selectionBusy || filteredRows.length === 0}
            >
              All Select (Filtered)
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
          </div>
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
                      <div style={{ fontWeight: 600 }}>{row.itemCode || "--"}</div>
                      <div style={{ fontSize: "12px", color: "#6d7175" }}>
                        item_name: {row.itemName || "--"}
                      </div>
                      <div style={{ fontSize: "12px", color: "#6d7175" }}>
                        listing_id: {row.items[0]?.listingId ?? "--"}
                      </div>
                      <div style={{ fontSize: "12px", color: "#6d7175" }}>
                        item_id: {row.itemId || "--"}
                      </div>
                    </td>
                    <td style={{ padding: "14px 8px 14px 0", minWidth: "260px" }}>
                      {row.mappedProductTitle ? (
                        <div>
                          <div>{row.mappedProductTitle}</div>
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
                        <s-button onClick={() => openEditor(row)}>
                          {row.mappedProductId ? "Change Product" : "Choose Product"}
                        </s-button>
                      </div>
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
                                <th align="left" style={{ paddingBottom: "8px" }}>item_code</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>listing_id</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>item_id</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>Qty</th>
                                <th align="left" style={{ paddingBottom: "8px" }}>Mapped Variant</th>
                              </tr>
                            </thead>
                            <tbody>
                              {row.items.map((item) => (
                                <tr key={`${row.listingId}-${item.sku}-${item.listingId}`}>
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
                              ))}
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

      <s-section heading="Actions">
        <s-stack direction="inline" gap="base">
          <s-button onClick={() => revalidator.revalidate()} disabled={selectionBusy}>
            Reload ERP List
          </s-button>
        </s-stack>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginTop: "12px",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
          <div style={{ fontSize: "12px", color: "#6d7175" }}>
            Selected {selectedCount} items. Auto Sync products are the only ones that should
            participate in Auto-Sync Settings automatic updates.
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <input
              type="checkbox"
              checked={allPagedRowsSelected}
              onChange={(event) =>
                setSelectedRowIds((current) => {
                  const next = { ...current };
                  for (const row of pagedRows) {
                    next[row.listingId] = event.currentTarget.checked;
                  }
                  return next;
                })
              }
            />
            <span style={{ fontSize: "12px", color: "#6d7175" }}>Select current page</span>
          </div>
        </div>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginTop: "12px",
            gap: "12px",
            flexWrap: "wrap",
          }}
        >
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

      {editor ? (
        <ProductEditorModal
          editor={editor}
          searchBusy={searchBusy}
          saveBusy={saveBusy}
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
    </s-page>
  );
}
