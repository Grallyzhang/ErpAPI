import { useEffect, useMemo, useState } from "react";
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
  itemCode: string | null;
  quantity: number;
  mappedVariantId: string | null;
  mappedVariantTitle: string | null;
};

type ProductListRow = {
  listingId: string;
  title: string;
  itemId: string;
  itemCode: string;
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
  searchResults: SearchProductItem[];
  mappedProductId: string | null;
  mappedProductTitle: string | null;
  product: ShopifyProductDetail | null;
  variantSelections: Record<string, string>;
};

function getSkuKey(item: ErpListingRecord): string {
  return item.itemCode?.trim() || item.itemId;
}

function getProductMappingKey(item: ErpListingRecord): string {
  return item.itemCode?.trim() || item.itemId;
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
): Promise<SearchProductItem[]> {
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
        query: term || undefined,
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
            itemCode: item.itemCode,
            quantity: item.quantity,
            mappedVariantId: currentMapping?.variantId ?? null,
            mappedVariantTitle: currentMapping?.variantTitle ?? null,
          };
        });

        return {
          listingId,
          title: firstItem?.itemCode?.trim() || firstItem?.itemId || listingId,
          itemId: firstItem?.itemId ?? "",
          itemCode: firstItem?.itemCode?.trim() || listingId,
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
      const items = await searchShopifyProducts(admin, query);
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
          `Enable push only after mapping a Shopify product: ${invalidRows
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
        message: `Saved push selection for ${savedCount} products.`,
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
  busy: boolean;
  onClose: () => void;
  onSearchTermChange: (value: string) => void;
  onSearch: () => void;
  onPickProduct: (product: SearchProductItem) => void;
  onVariantChange: (sku: string, variantId: string) => void;
  onSave: () => void;
}) {
  const {
    editor,
    busy,
    onClose,
    onSearchTermChange,
    onSearch,
    onPickProduct,
    onVariantChange,
    onSave,
  } = props;
  const selectedProduct = editor.product;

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
              {editor.title} (item_code: {editor.listingId})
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
              <s-button variant="primary" onClick={onSearch} loading={busy}>
                Search
              </s-button>
            </div>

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
                      <tr key={item.sku}>
                        <td style={{ padding: "10px 0" }}>
                          <div style={{ fontWeight: 600 }}>{item.itemCode || item.itemId}</div>
                          <div style={{ fontSize: "12px", color: "#6d7175" }}>SKU: {item.sku}</div>
                        </td>
                        <td style={{ padding: "10px 0" }}>{item.quantity}</td>
                        <td style={{ padding: "10px 0" }}>
                          <select
                            value={editor.variantSelections[item.sku] ?? ""}
                            onChange={(event) => onVariantChange(item.sku, event.currentTarget.value)}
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
          <s-button variant="primary" onClick={onSave} loading={busy}>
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
  const shopify = useAppBridge();
  const revalidator = useRevalidator();
  const selectionFetcher = useFetcher<ActionData>();
  const productFetcher = useFetcher<ActionData>();
  const mappingFetcher = useFetcher<ActionData>();

  useEffect(() => {
    setRows(initialRows);
  }, [initialRows]);

  useEffect(() => {
    if (!selectionFetcher.data) return;
    if (!selectionFetcher.data.ok) {
      shopify.toast.show(selectionFetcher.data.message, { isError: true });
      return;
    }
    if (selectionFetcher.data.intent !== "save-selections") return;
    shopify.toast.show(selectionFetcher.data.message);
    revalidator.revalidate();
  }, [selectionFetcher.data, revalidator, shopify]);

  useEffect(() => {
    if (!mappingFetcher.data) return;
    if (!mappingFetcher.data.ok) {
      shopify.toast.show(mappingFetcher.data.message, { isError: true });
      return;
    }
    if (mappingFetcher.data.intent !== "save-variant-mappings") return;
    shopify.toast.show(mappingFetcher.data.message);
    setEditor(null);
    revalidator.revalidate();
  }, [mappingFetcher.data, revalidator, shopify]);

  useEffect(() => {
    const response = productFetcher.data;
    if (!response || !editor) return;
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
      return;
    }

    if (response.intent === "load-product") {
      setEditor((current) => {
        if (!current) return current;

        const loadedProduct = response.product;
        const nextSelections: Record<string, string> = {};
        const validVariantIds = new Set(
          loadedProduct.variants.map((variant: ShopifyVariantOption) => variant.id),
        );

        for (const item of current.items) {
          const currentVariantId = current.variantSelections[item.sku] || item.mappedVariantId || "";
          nextSelections[item.sku] = validVariantIds.has(currentVariantId) ? currentVariantId : "";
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
  }, [editor, productFetcher.data, shopify]);

  const rowsPayload = useMemo(() => JSON.stringify(buildSelectionPayload(rows)), [rows]);
  const selectionBusy = selectionFetcher.state !== "idle";
  const dialogBusy = productFetcher.state !== "idle" || mappingFetcher.state !== "idle";

  const openEditor = (row: ProductListRow) => {
    setEditor({
      listingId: row.listingId,
      title: row.title,
      enabled: row.enabled,
      vendor: row.vendor,
      items: row.items,
      searchTerm: row.mappedProductTitle || row.title,
      searchResults: [],
      mappedProductId: row.mappedProductId,
      mappedProductTitle: row.mappedProductTitle,
      product: null,
      variantSelections: Object.fromEntries(
        row.items.map((item) => [item.sku, item.mappedVariantId ?? ""]),
      ),
    });

    if (row.mappedProductId) {
      const formData = new FormData();
      formData.set("intent", "load-product");
      formData.set("productId", row.mappedProductId);
      productFetcher.submit(formData, { method: "post" });
    }
  };

  const saveSelections = () => {
    selectionFetcher.submit(
      { intent: "save-selections", rows: rowsPayload },
      { method: "post" },
    );
  };

  const saveVariantMappings = () => {
    if (!editor?.mappedProductId || !editor.product) {
      shopify.toast.show("Choose a Shopify product before saving.", { isError: true });
      return;
    }

    const variantById = new Map(editor.product.variants.map((variant) => [variant.id, variant]));
    const mappings = editor.items.map((item) => {
      const variantId = editor.variantSelections[item.sku] || null;
      const variant = variantId ? variantById.get(variantId) : null;
      return {
        sku: item.sku,
        variantId,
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

      <s-section heading="Product List">
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th align="left" style={{ paddingBottom: "12px" }}>
                Push
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                ERP Item
              </th>
              <th align="left" style={{ paddingBottom: "12px" }}>
                Mapping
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
            {rows.map((row) => (
              <tr key={row.listingId} style={{ borderTop: "1px solid #e1e3e5" }}>
                <td style={{ padding: "14px 8px 14px 0" }}>
                  <input
                    type="checkbox"
                    checked={row.enabled}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setRows((current) =>
                        current.map((item) =>
                          item.listingId === row.listingId ? { ...item, enabled: checked } : item,
                        ),
                      );
                      setEditor((current) =>
                        current && current.listingId === row.listingId
                          ? { ...current, enabled: checked }
                          : current,
                      );
                    }}
                  />
                </td>
                <td style={{ padding: "14px 8px 14px 0" }}>
                  <div style={{ fontWeight: 600 }}>{row.itemCode}</div>
                  <div style={{ fontSize: "12px", color: "#6d7175" }}>
                    listing_id: {row.items[0]?.listingId ?? "--"}
                  </div>
                  <div style={{ fontSize: "12px", color: "#6d7175" }}>
                    item_id: {row.itemId || "--"}
                  </div>
                </td>
                <td style={{ padding: "14px 8px 14px 0" }}>
                  {row.mappedProductTitle ? (
                    <div>{row.mappedProductTitle}</div>
                  ) : (
                    <div style={{ color: "#6d7175" }}>Unmapped</div>
                  )}
                </td>
                <td style={{ padding: "14px 8px 14px 0" }}>
                  {row.items.filter((item) => item.mappedVariantId).length}/{row.items.length}
                </td>
                <td style={{ padding: "14px 8px 14px 0" }}>
                  <div>{row.vendor}</div>
                  <div style={{ fontSize: "12px", color: "#6d7175" }}>
                    Qty: {row.quantity}
                  </div>
                </td>
                <td style={{ padding: "14px 0" }}>
                  <s-button onClick={() => openEditor(row)}>
                    {row.mappedProductId ? "Edit" : "Map"}
                  </s-button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </s-section>

      <s-section heading="Actions">
        <s-stack direction="inline" gap="base">
          <s-button
            variant="primary"
            onClick={saveSelections}
            loading={selectionBusy}
            disabled={selectionBusy || Boolean(loadError)}
          >
            Save Push Selection
          </s-button>
          <s-button onClick={() => revalidator.revalidate()} disabled={selectionBusy}>
            Reload ERP List
          </s-button>
        </s-stack>
      </s-section>

      {editor ? (
        <ProductEditorModal
          editor={editor}
          busy={dialogBusy}
          onClose={() => setEditor(null)}
          onSearchTermChange={(value) =>
            setEditor((current) => (current ? { ...current, searchTerm: value } : current))
          }
          onSearch={() => {
            if (!editor) return;
            productFetcher.submit(
              {
                intent: "search-products",
                query: editor.searchTerm,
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
            productFetcher.submit(
              {
                intent: "load-product",
                productId: product.id,
              },
              { method: "post" },
            );
          }}
          onVariantChange={(sku, variantId) =>
            setEditor((current) =>
              current
                ? {
                    ...current,
                    variantSelections: {
                      ...current.variantSelections,
                      [sku]: variantId,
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
