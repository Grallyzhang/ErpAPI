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

export type ErpConnectionTestStep = {
  key: string;
  label: string;
  status: "success" | "warning" | "error" | "info";
  detail?: string;
};

type ErpProbeResult =
  | { kind: "success"; httpStatus: number; items: unknown[] }
  | { kind: "api_error"; httpStatus: number; status: unknown; message: string }
  | { kind: "http_error"; httpStatus: number; body: string }
  | { kind: "invalid_json"; httpStatus: number }
  | { kind: "network_error"; error: string };

async function probeErpInventory(args: {
  url: URL;
  clientId: string;
  clientSecret: string;
  vendor?: string;
  pageSize?: number;
}): Promise<ErpProbeResult> {
  const { url, clientId, clientSecret, vendor, pageSize = 5 } = args;

  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        clientId,
        clientSecret,
      },
      body: JSON.stringify({
        page_index: 1,
        page_size: pageSize,
        ...(vendor ? { vendor } : {}),
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    return {
      kind: "network_error",
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }

  if (!response.ok) {
    const bodyText = (await response.text()).slice(0, 300);
    return { kind: "http_error", httpStatus: response.status, body: bodyText };
  }

  let payload: ErpListingApiResponse;
  try {
    payload = (await response.json()) as ErpListingApiResponse;
  } catch {
    return { kind: "invalid_json", httpStatus: response.status };
  }

  const responseStatus = payload.code ?? payload.status;
  if (!isSuccessStatus(responseStatus)) {
    return {
      kind: "api_error",
      httpStatus: response.status,
      status: responseStatus,
      message:
        typeof payload.message === "string" && payload.message.trim()
          ? payload.message
          : `status=${String(responseStatus)}`,
    };
  }

  let items: unknown[] = [];
  try {
    items = extractResponseItems(payload.data);
  } catch {
    items = [];
  }

  return { kind: "success", httpStatus: response.status, items };
}

function describeProbeFailure(probe: Exclude<ErpProbeResult, { kind: "success" }>): string {
  switch (probe.kind) {
    case "network_error":
      return `无法连接 ERP 服务器（${probe.error}）。检查 Base URL、端口、防火墙，以及 ERP 服务是否已启动。`;
    case "http_error":
      return `ERP 返回 HTTP ${probe.httpStatus}${probe.body ? `：${probe.body}` : "。"}`;
    case "invalid_json":
      return "ERP 返回的不是有效 JSON。";
    case "api_error":
      return `ERP 返回业务错误（status=${String(probe.status)}）：${probe.message}。可能是 Client ID / Secret 错误，或该 vendor 无权限。`;
  }
}

export async function testErpConnection(shop: string): Promise<ErpConnectionTestStep[]> {
  const steps: ErpConnectionTestStep[] = [];

  const setting = await getErpConnectionSetting(shop);
  const missing: string[] = [];
  if (!setting?.erpBaseUrl?.trim()) missing.push("ERP API Base URL");
  if (!setting?.erpClientId?.trim()) missing.push("Client ID");
  if (!setting?.erpClientSecret?.trim()) missing.push("Client Secret");

  if (missing.length > 0) {
    steps.push({
      key: "config",
      label: "连接配置",
      status: "error",
      detail: `当前店铺缺少：${missing.join("、")}。请先保存连接配置。`,
    });
    return steps;
  }
  steps.push({
    key: "config",
    label: "连接配置",
    status: "success",
    detail: setting!.erpBaseUrl!.trim(),
  });

  let url: URL;
  try {
    url = buildErpUrl(setting!.erpBaseUrl!, ERP_INVENTORY_PATH);
  } catch (error) {
    steps.push({
      key: "url",
      label: "请求地址",
      status: "error",
      detail: error instanceof Error ? error.message : "Base URL 无效",
    });
    return steps;
  }
  steps.push({ key: "url", label: "请求地址", status: "info", detail: url.toString() });

  let vendors: string[] = [];
  try {
    vendors = await resolveErpVendors(shop, null);
    steps.push({
      key: "vendor-source",
      label: "Vendor 来源（Warehouse Mapping）",
      status: "success",
      detail: vendors.join(", "),
    });
  } catch {
    steps.push({
      key: "vendor-source",
      label: "Vendor 来源（Warehouse Mapping）",
      status: "error",
      detail: "当前店铺没有任何 Warehouse Mapping，Product Push Mapping 会因缺少 vendor 无法拉取。请先在下方保存 Warehouse Mapping。",
    });
  }

  const clientId = setting!.erpClientId!;
  const clientSecret = setting!.erpClientSecret!;

  const authProbe = await probeErpInventory({
    url,
    clientId,
    clientSecret,
    vendor: vendors[0],
    pageSize: 5,
  });

  if (authProbe.kind !== "success") {
    if (authProbe.kind === "api_error" && vendors.length === 0) {
      steps.push({
        key: "connect",
        label: "连接与鉴权",
        status: "warning",
        detail: `ERP 可达（网络与地址正常），但不带 vendor 无法继续验证（ERP 返回：${authProbe.message}）。配置 Warehouse Mapping 后再测。`,
      });
      return steps;
    }
    steps.push({
      key: "connect",
      label: "连接与鉴权",
      status: "error",
      detail: describeProbeFailure(authProbe),
    });
    return steps;
  }
  steps.push({
    key: "connect",
    label: "连接与鉴权",
    status: "success",
    detail: "ERP 可达，凭证有效。",
  });

  for (const vendor of vendors) {
    const probe = await probeErpInventory({ url, clientId, clientSecret, vendor, pageSize: 5 });
    if (probe.kind !== "success") {
      steps.push({
        key: `vendor:${vendor}`,
        label: `vendor = ${vendor}`,
        status: "error",
        detail: describeProbeFailure(probe),
      });
      continue;
    }
    if (probe.items.length === 0) {
      steps.push({
        key: `vendor:${vendor}`,
        label: `vendor = ${vendor}`,
        status: "warning",
        detail: "连接成功但返回 0 条产品。可能是 vendor 名称不对，也可能是 ERP 侧确实没有数据。",
      });
    } else {
      steps.push({
        key: `vendor:${vendor}`,
        label: `vendor = ${vendor}`,
        status: "success",
        detail: `有数据（第一页返回 ${probe.items.length} 条）。`,
      });
    }
  }

  const noVendorProbe = await probeErpInventory({ url, clientId, clientSecret, pageSize: 50 });
  if (noVendorProbe.kind === "success" && noVendorProbe.items.length > 0) {
    const available = new Set<string>();
    for (const item of noVendorProbe.items) {
      const vendorValue = (item as ErpListingApiItem)?.vendor;
      if (typeof vendorValue === "string" && vendorValue.trim()) {
        available.add(vendorValue.trim());
      }
    }
    if (available.size > 0) {
      const list = Array.from(available);
      const mismatch = vendors.filter((vendor) => !available.has(vendor));
      steps.push({
        key: "available-vendors",
        label: "ERP 实际返回的 vendor",
        status: mismatch.length > 0 ? "warning" : "info",
        detail:
          mismatch.length > 0
            ? `可用：${list.join(", ")}。你配置的 ${mismatch.join(", ")} 不在其中，vendor 可能没选对。`
            : list.join(", "),
      });
    }
  } else if (noVendorProbe.kind === "api_error") {
    steps.push({
      key: "available-vendors",
      label: "可用 vendor 列表",
      status: "info",
      detail: `ERP 要求必传 vendor（返回：${noVendorProbe.message}），无法自动枚举可用 vendor。`,
    });
  }

  return steps;
}
