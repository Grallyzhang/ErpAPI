import db from "../db.server";
import { HttpError } from "./api.server";

const ERP_INVENTORY_PATH = "/shopify/inventory";
const ERP_PAGE_SIZE = 500;
const ERP_MAX_PAGES = 200;

type ErpConnectionSettingRecord = {
  erpBaseUrl: string | null;
  erpTenantId: string | null;
  erpClientId: string | null;
  erpClientSecret: string | null;
  webhookCallback: string | null;
};

type ErpListingApiItem = {
  listing_id?: unknown;
  listing_name?: unknown;
  item_id?: unknown;
  item_name?: unknown;
  item_code?: unknown;
  listing_image_url?: unknown;
  vendor?: unknown;
  quantity?: unknown;
};

type ErpListingApiResponse = {
  code?: unknown;
  status?: unknown;
  data?: unknown;
  message?: unknown;
};

export type ErpListingFilters = {
  listingId?: string | null;
  itemId?: string | null;
  vendor?: string | null;
};

export type ErpListingRecord = {
  listingId: string;
  listingName: string | null;
  itemId: string;
  itemName: string | null;
  itemCode: string | null;
  listingImageUrl: string | null;
  vendor: string;
  quantity: number;
};

function normalizeOptionalFilter(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function buildErpUrl(baseUrl: string, pathName: string): URL {
  let url: URL;

  try {
    url = new URL(baseUrl);
  } catch {
    throw new HttpError(400, "INVALID_ERP_BASE_URL", "ERP API Base URL is invalid.");
  }

  const normalizedBasePath = url.pathname.replace(/\/+$/, "");
  const normalizedTargetPath = `/${pathName.replace(/^\/+/, "")}`;

  url.pathname = normalizedBasePath.toLowerCase().endsWith(normalizedTargetPath.toLowerCase())
    ? normalizedBasePath
    : `${normalizedBasePath}${normalizedTargetPath}`;

  return url;
}

function sanitizeStringField(value: string): string {
  return value.trim().replace(/^`+|`+$/g, "").trim();
}

function toStringField(value: unknown, fieldName: string): string {
  if (typeof value === "string") {
    const trimmed = sanitizeStringField(value);
    if (trimmed) return trimmed;
  }

  throw new HttpError(502, "INVALID_ERP_RESPONSE", `ERP response field ${fieldName} is missing.`);
}

function toNumberField(value: unknown, fieldName: string): number {
  const parsed =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : Number.NaN;

  if (!Number.isFinite(parsed)) {
    throw new HttpError(
      502,
      "INVALID_ERP_RESPONSE",
      `ERP response field ${fieldName} must be a valid number.`,
    );
  }

  return parsed;
}

function toOptionalStringField(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = sanitizeStringField(value);
  return trimmed ? trimmed : null;
}

function normalizeListingItem(item: ErpListingApiItem): ErpListingRecord {
  return {
    listingId: toStringField(item.listing_id, "listing_id"),
    listingName: toOptionalStringField(item.listing_name),
    itemId: toStringField(item.item_id, "item_id"),
    itemName: toOptionalStringField(item.item_name),
    itemCode: toOptionalStringField(item.item_code),
    listingImageUrl: toOptionalStringField(item.listing_image_url),
    vendor: toStringField(item.vendor, "vendor"),
    quantity: toNumberField(item.quantity, "quantity"),
  };
}

function getErrorMessage(status: number, bodyText: string): string {
  if (bodyText.trim()) {
    return `ERP inventory request failed with status ${status}: ${bodyText}`;
  }
  return `ERP inventory request failed with status ${status}.`;
}

function isSuccessStatus(value: unknown): boolean {
  return value === 200 || value === "200";
}

function extractResponseItems(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;

  if (data && typeof data === "object") {
    const records = data as Record<string, unknown>;
    const candidates = [records.items, records.list, records.records, records.rows, records.data];

    for (const candidate of candidates) {
      if (Array.isArray(candidate)) return candidate;
    }
  }

  throw new HttpError(502, "INVALID_ERP_RESPONSE", "ERP response data must be an array.");
}

async function fetchErpInventoryPage(args: {
  url: URL;
  clientId: string;
  clientSecret: string;
  vendor?: string;
  pageIndex: number;
  pageSize: number;
}): Promise<ErpListingRecord[]> {
  const { url, clientId, clientSecret, vendor, pageIndex, pageSize } = args;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      clientId,
      clientSecret,
    },
    body: JSON.stringify({
      page_index: pageIndex,
      page_size: pageSize,
      ...(vendor ? { vendor } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    const bodyText = await response.text();
    throw new HttpError(
      502,
      "ERP_LISTING_REQUEST_FAILED",
      getErrorMessage(response.status, bodyText),
    );
  }

  let payload: ErpListingApiResponse;
  try {
    payload = (await response.json()) as ErpListingApiResponse;
  } catch {
    throw new HttpError(502, "INVALID_ERP_RESPONSE", "ERP response must be valid JSON.");
  }

  const responseStatus = payload.code ?? payload.status;
  if (!isSuccessStatus(responseStatus)) {
    throw new HttpError(
      502,
      "ERP_LISTING_REQUEST_FAILED",
      typeof payload.message === "string" && payload.message.trim()
        ? payload.message
        : `ERP inventory request returned status ${String(responseStatus)}.`,
    );
  }

  const items = extractResponseItems(payload.data);
  return items.map((item, index) => {
    if (!item || typeof item !== "object") {
      throw new HttpError(
        502,
        "INVALID_ERP_RESPONSE",
        `ERP response item at index ${index} is invalid.`,
      );
    }

    return normalizeListingItem(item as ErpListingApiItem);
  });
}

export async function getErpConnectionSetting(shop: string) {
  const rows = await db.$queryRaw<ErpConnectionSettingRecord[]>`
    SELECT
      "erpBaseUrl",
      "erpTenantId",
      "erpClientId",
      "erpClientSecret",
      "webhookCallback"
    FROM "ErpConnectionSetting"
    WHERE "shop" = ${shop}
    LIMIT 1
  `;

  return rows[0] ?? null;
}

async function resolveErpVendors(
  shop: string,
  vendor?: string | null,
): Promise<string[]> {
  const normalizedVendor = normalizeOptionalFilter(vendor);
  if (normalizedVendor) return [normalizedVendor];

  const mappings = await db.warehouseLocationMap.findMany({
    where: { shop },
    select: { erpWarehouseCode: true },
    orderBy: { erpWarehouseCode: "asc" },
  });

  const vendors = Array.from(
    new Set(
      mappings
        .map((item) => item.erpWarehouseCode.trim())
        .filter((value) => value.length > 0),
    ),
  );

  if (vendors.length === 0) {
    throw new HttpError(
      400,
      "ERP_VENDOR_REQUIRED",
      "ERP vendor is required. Add at least one warehouse mapping or provide a vendor filter.",
    );
  }

  return vendors;
}

export async function fetchErpListings(
  shop: string,
  filters: ErpListingFilters = {},
): Promise<ErpListingRecord[]> {
  const setting = await getErpConnectionSetting(shop);

  if (!setting?.erpBaseUrl?.trim()) {
    throw new HttpError(400, "ERP_CONNECTION_NOT_CONFIGURED", "ERP API Base URL is required.");
  }
  if (!setting.erpClientId?.trim()) {
    throw new HttpError(400, "ERP_CLIENT_ID_MISSING", "ERP Client ID is required.");
  }
  if (!setting.erpClientSecret?.trim()) {
    throw new HttpError(400, "ERP_CLIENT_SECRET_MISSING", "ERP Client Secret is required.");
  }

  const url = buildErpUrl(setting.erpBaseUrl, ERP_INVENTORY_PATH);
  const vendors = await resolveErpVendors(shop, filters.vendor);
  const listingId = normalizeOptionalFilter(filters.listingId);
  const itemId = normalizeOptionalFilter(filters.itemId);

  const records: ErpListingRecord[] = [];
  for (const vendor of vendors) {
    for (let pageIndex = 1; pageIndex <= ERP_MAX_PAGES; pageIndex += 1) {
      const pageRecords = await fetchErpInventoryPage({
        url,
        clientId: setting.erpClientId,
        clientSecret: setting.erpClientSecret,
        vendor,
        pageIndex,
        pageSize: ERP_PAGE_SIZE,
      });

      records.push(...pageRecords);

      if (pageRecords.length < ERP_PAGE_SIZE) {
        break;
      }

      if (pageIndex === ERP_MAX_PAGES) {
        throw new HttpError(
          502,
          "ERP_LISTING_REQUEST_FAILED",
          `ERP inventory request exceeded ${ERP_MAX_PAGES} pages for vendor ${vendor}.`,
        );
      }
    }
  }

  const seen = new Set<string>();
  return records.filter((item) => {
    if (listingId && item.listingId !== listingId) return false;
    if (itemId && item.itemId !== itemId && item.itemCode !== itemId) return false;

    const dedupeKey = [
      item.vendor,
      item.listingId,
      item.itemId,
      item.itemCode ?? "",
      String(item.quantity),
    ].join("::");

    if (seen.has(dedupeKey)) return false;
    seen.add(dedupeKey);
    return true;
  });
}
