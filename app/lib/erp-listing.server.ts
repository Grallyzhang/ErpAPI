import db from "../db.server";
import { HttpError } from "./api.server";

type ErpConnectionSettingRecord = {
  erpBaseUrl: string | null;
  erpTenantId: string | null;
  erpClientId: string | null;
  erpClientSecret: string | null;
  webhookCallback: string | null;
};

type ErpListingApiItem = {
  listing_id?: unknown;
  item_id?: unknown;
  vendor?: unknown;
  quantity?: unknown;
};

type ErpListingApiResponse = {
  code?: unknown;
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
  itemId: string;
  vendor: string;
  quantity: number;
};

function normalizeOptionalFilter(value: string | null | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function buildErpUrl(baseUrl: string, pathName: string, filters: ErpListingFilters): URL {
  let url: URL;

  try {
    url = new URL(baseUrl);
  } catch {
    throw new HttpError(400, "INVALID_ERP_BASE_URL", "ERP API Base URL is invalid.");
  }

  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${pathName.replace(/^\/+/, "")}`;

  const listingId = normalizeOptionalFilter(filters.listingId);
  const itemId = normalizeOptionalFilter(filters.itemId);
  const vendor = normalizeOptionalFilter(filters.vendor);

  if (listingId) url.searchParams.set("listing_id", listingId);
  if (itemId) url.searchParams.set("item_id", itemId);
  if (vendor) url.searchParams.set("vendor", vendor);

  return url;
}

function toStringField(value: unknown, fieldName: string): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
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

function normalizeListingItem(item: ErpListingApiItem): ErpListingRecord {
  return {
    listingId: toStringField(item.listing_id, "listing_id"),
    itemId: toStringField(item.item_id, "item_id"),
    vendor: toStringField(item.vendor, "vendor"),
    quantity: toNumberField(item.quantity, "quantity"),
  };
}

function getErrorMessage(status: number, bodyText: string): string {
  if (bodyText.trim()) {
    return `ERP listing request failed with status ${status}: ${bodyText}`;
  }
  return `ERP listing request failed with status ${status}.`;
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

  const url = buildErpUrl(setting.erpBaseUrl, "/shopify/listing", filters);
  const response = await fetch(url, {
    method: "GET",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      clientId: setting.erpClientId,
      clientSecret: setting.erpClientSecret,
    },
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

  if (payload.code !== 200) {
    throw new HttpError(
      502,
      "ERP_LISTING_REQUEST_FAILED",
      typeof payload.message === "string" && payload.message.trim()
        ? payload.message
        : `ERP listing request returned code ${String(payload.code)}.`,
    );
  }

  if (!Array.isArray(payload.data)) {
    throw new HttpError(502, "INVALID_ERP_RESPONSE", "ERP response data must be an array.");
  }

  return payload.data.map((item, index) => {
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
