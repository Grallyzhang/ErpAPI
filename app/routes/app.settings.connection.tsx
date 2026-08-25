import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import db from "../db.server";
import { HttpError } from "../lib/api.server";
import { testErpConnection, type ErpConnectionTestStep } from "../lib/erp-listing.server";
import { authenticate } from "../shopify.server";

type LoaderData = {
  values: {
    erpBaseUrl: string;
    erpTenantId: string;
    webhookCallback: string;
  };
  maskedClientId: string;
  maskedClientSecret: string;
  hasClientId: boolean;
  hasClientSecret: boolean;
  connectionLoadError?: string;
  warehouseRows: MappingRow[];
  suggestedVendors: string[];
  warehouseLoadError?: string;
};

type ConnectionActionResult =
  | {
      ok: true;
      intent: "save-connection";
      message: string;
    }
  | {
      ok: false;
      intent: "save-connection";
      message: string;
    };

type WarehouseActionResult =
  | {
      ok: true;
      intent: "save-warehouse-mappings";
      savedCount: number;
      message: string;
    }
  | {
      ok: false;
      intent: "save-warehouse-mappings";
      message: string;
    };

type TestConnectionActionResult =
  | {
      ok: true;
      intent: "test-connection";
      steps: ErpConnectionTestStep[];
      message: string;
    }
  | {
      ok: false;
      intent: "test-connection";
      message: string;
    };

type ActionResult = ConnectionActionResult | WarehouseActionResult | TestConnectionActionResult;

const TEST_STATUS_META: Record<ErpConnectionTestStep["status"], { text: string; color: string }> = {
  success: { text: "通过", color: "#0a7a5c" },
  warning: { text: "警告", color: "#8a6116" },
  error: { text: "失败", color: "#d82c0d" },
  info: { text: "信息", color: "#6d7175" },
};

type FormValues = LoaderData["values"] & {
  erpClientId: string;
  erpClientSecret: string;
};

type ConnectionSettingRecord = {
  erpBaseUrl: string | null;
  erpTenantId: string | null;
  erpClientId: string | null;
  erpClientSecret: string | null;
  webhookCallback: string | null;
};

type LocationNode = {
  id: string;
  name: string;
  isActive: boolean;
};

type LocationsQuery = {
  locations: {
    nodes: LocationNode[];
  };
};

type LocationsQueryResponse = {
  data?: LocationsQuery;
  errors?: Array<{
    message: string;
  }>;
};

type MappingRow = {
  shopifyLocationId: string;
  shopifyName: string;
  erpWarehouseCode: string;
  enabled: boolean;
};

function maskSensitiveValue(value: string): string {
  if (!value) return "";
  if (value.length <= 2) return "*".repeat(value.length);
  if (value.length <= 8) {
    return `${value.slice(0, 1)}${"*".repeat(value.length - 2)}${value.slice(-1)}`;
  }
  return `${value.slice(0, 4)}${"*".repeat(value.length - 8)}${value.slice(-4)}`;
}

function normalizeOptionalString(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function validateUrlField(value: string | null, label: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) {
      throw new Error("unsupported protocol");
    }
  } catch {
    throw new HttpError(400, "INVALID_URL", `${label} must be a valid HTTP or HTTPS URL.`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => readNonEmptyString(item))
    .filter((item): item is string => Boolean(item));
}

function getConnectionSettingsErrorMessage(error: unknown): string {
  const message =
    error instanceof HttpError
      ? error.message
      : error instanceof Error
        ? error.message
        : "Failed to load ERP connection settings.";

  if (/no such table|does not exist|erpconnectionsetting/i.test(message)) {
    return "ERP connection settings table is not ready yet. Run the latest Prisma migration on this environment.";
  }

  return message;
}

function getWarehouseLoaderErrorMessage(error: unknown): string {
  const message =
    error instanceof HttpError
      ? error.message
      : error instanceof Error
        ? error.message
        : "Failed to load warehouse mappings";

  if (/no such table|does not exist|warehouselocationmap/i.test(message)) {
    return "Warehouse mapping table is not ready yet. Run the latest Prisma migration on this environment.";
  }

  if (/access denied|scope|locations/i.test(message)) {
    return "Unable to load Shopify locations. Add the read_locations scope and reinstall the app.";
  }

  return "Failed to load warehouse mappings.";
}

async function getConnectionSetting(shop: string) {
  const rows = await db.$queryRaw<ConnectionSettingRecord[]>`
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

async function upsertConnectionSetting(shop: string, values: ConnectionSettingRecord) {
  const id = `erp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

  await db.$executeRaw`
    INSERT INTO "ErpConnectionSetting" (
      "id",
      "shop",
      "erpBaseUrl",
      "erpTenantId",
      "erpClientId",
      "erpClientSecret",
      "webhookCallback",
      "createdAt",
      "updatedAt"
    )
    VALUES (
      ${id},
      ${shop},
      ${values.erpBaseUrl},
      ${values.erpTenantId},
      ${values.erpClientId},
      ${values.erpClientSecret},
      ${values.webhookCallback},
      CURRENT_TIMESTAMP,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT("shop") DO UPDATE SET
      "erpBaseUrl" = excluded."erpBaseUrl",
      "erpTenantId" = excluded."erpTenantId",
      "erpClientId" = excluded."erpClientId",
      "erpClientSecret" = excluded."erpClientSecret",
      "webhookCallback" = excluded."webhookCallback",
      "updatedAt" = CURRENT_TIMESTAMP
  `;
}

async function loadWarehouseMappings(
  admin: Awaited<ReturnType<typeof authenticate.admin>>["admin"],
  shop: string,
) {
  const [response, existingMappings, recentJobs] = await Promise.all([
    admin.graphql(
      `#graphql
      query WarehouseMappingLocations {
        locations(first: 250, includeInactive: true) {
          nodes {
            id
            name
            isActive
          }
        }
      }`,
    ),
    db.warehouseLocationMap.findMany({
      where: { shop },
    }),
    db.syncJob.findMany({
      where: {
        shop,
        jobType: "INVENTORY_PUSH",
      },
      orderBy: { startedAt: "desc" },
      take: 20,
      select: {
        payload: true,
        summary: true,
      },
    }),
  ]);

  const json = (await response.json()) as LocationsQueryResponse;
  if (json.errors?.length) {
    throw new HttpError(
      500,
      "SHOPIFY_LOCATIONS_QUERY_FAILED",
      json.errors.map((item) => item.message).join("; "),
    );
  }

  const locations = json.data?.locations.nodes ?? [];
  const mappingByLocationId = new Map(existingMappings.map((item) => [item.shopifyLocationId, item]));
  const suggestedVendorSet = new Set<string>();

  for (const mapping of existingMappings) {
    const vendor = readNonEmptyString(mapping.erpWarehouseCode);
    if (vendor) suggestedVendorSet.add(vendor);
  }

  for (const job of recentJobs) {
    const payload = isRecord(job.payload) ? job.payload : null;
    const filters = payload && isRecord(payload.filters) ? payload.filters : null;
    const payloadVendor = readNonEmptyString(filters?.vendor);
    if (payloadVendor) suggestedVendorSet.add(payloadVendor);

    const summary = isRecord(job.summary) ? job.summary : null;
    for (const vendor of readStringArray(summary?.missingVendors)) {
      suggestedVendorSet.add(vendor);
    }
  }

  if (suggestedVendorSet.size === 0) {
    suggestedVendorSet.add("Mooncool");
  }

  const rows: MappingRow[] = locations.map((location) => {
    const existing = mappingByLocationId.get(location.id);
    return {
      shopifyLocationId: location.id,
      shopifyName: location.name,
      erpWarehouseCode: existing?.erpWarehouseCode ?? "",
      enabled: Boolean(existing),
    };
  });

  return {
    warehouseRows: rows,
    suggestedVendors: Array.from(suggestedVendorSet),
  };
}

function parseRows(raw: FormDataEntryValue | null): MappingRow[] {
  if (typeof raw !== "string") {
    throw new HttpError(400, "MISSING_ROWS", "rows is required");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "INVALID_ROWS", "Invalid rows payload");
  }

  if (!Array.isArray(parsed)) {
    throw new HttpError(400, "INVALID_ROWS", "Rows payload must be an array");
  }

  return parsed.map((item) => {
    const row = item as Partial<MappingRow>;
    return {
      shopifyLocationId: String(row.shopifyLocationId ?? "").trim(),
      shopifyName: String(row.shopifyName ?? "").trim(),
      erpWarehouseCode: String(row.erpWarehouseCode ?? "").trim(),
      enabled: Boolean(row.enabled),
    };
  });
}

async function saveWarehouseMappings(shop: string, rows: MappingRow[]) {
  const enabledRows = rows.filter((row) => row.enabled);

  for (const row of enabledRows) {
    if (!row.shopifyLocationId) {
      throw new HttpError(400, "INVALID_LOCATION_ID", "Missing location ID");
    }
    if (!row.erpWarehouseCode) {
      throw new HttpError(
        400,
        "MISSING_WAREHOUSE_CODE",
        "Enabled rows must have ERP warehouse code",
      );
    }
  }

  const duplicateCodes = new Set<string>();
  const seenCodes = new Set<string>();
  const duplicateLocations = new Set<string>();
  const seenLocations = new Set<string>();

  for (const row of enabledRows) {
    if (seenCodes.has(row.erpWarehouseCode)) duplicateCodes.add(row.erpWarehouseCode);
    seenCodes.add(row.erpWarehouseCode);
    if (seenLocations.has(row.shopifyLocationId)) duplicateLocations.add(row.shopifyLocationId);
    seenLocations.add(row.shopifyLocationId);
  }

  if (duplicateCodes.size > 0) {
    throw new HttpError(
      400,
      "DUPLICATE_WAREHOUSE_CODE",
      `Duplicate ERP warehouse code: ${Array.from(duplicateCodes).join(", ")}`,
    );
  }

  if (duplicateLocations.size > 0) {
    throw new HttpError(
      400,
      "DUPLICATE_LOCATION",
      `Duplicate Shopify location: ${Array.from(duplicateLocations).join(", ")}`,
    );
  }

  await db.$transaction(async (tx) => {
    await tx.warehouseLocationMap.deleteMany({ where: { shop } });
    if (enabledRows.length > 0) {
      await tx.warehouseLocationMap.createMany({
        data: enabledRows.map((row) => ({
          shop,
          erpWarehouseCode: row.erpWarehouseCode,
          shopifyLocationId: row.shopifyLocationId,
          shopifyName: row.shopifyName || null,
          isPrimary: false,
        })),
      });
    }
  });

  return enabledRows.length;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    const { admin, session } = await authenticate.admin(request);
    const shop = session.shop;
    const setting = await getConnectionSetting(shop);

    let warehouseRows: MappingRow[] = [];
    let suggestedVendors: string[] = ["Mooncool"];
    let warehouseLoadError: string | undefined;

    try {
      const warehouseData = await loadWarehouseMappings(admin, shop);
      warehouseRows = warehouseData.warehouseRows;
      suggestedVendors = warehouseData.suggestedVendors;
    } catch (error) {
      warehouseLoadError = getWarehouseLoaderErrorMessage(error);
    }

    return {
      values: {
        erpBaseUrl: setting?.erpBaseUrl ?? "",
        erpTenantId: setting?.erpTenantId ?? "",
        webhookCallback: setting?.webhookCallback ?? "",
      },
      maskedClientId: setting?.erpClientId ? maskSensitiveValue(setting.erpClientId) : "",
      maskedClientSecret: setting?.erpClientSecret
        ? maskSensitiveValue(setting.erpClientSecret)
        : "",
      hasClientId: Boolean(setting?.erpClientId),
      hasClientSecret: Boolean(setting?.erpClientSecret),
      warehouseRows,
      suggestedVendors,
      warehouseLoadError,
    } satisfies LoaderData;
  } catch (error) {
    return {
      values: {
        erpBaseUrl: "",
        erpTenantId: "",
        webhookCallback: "",
      },
      maskedClientId: "",
      maskedClientSecret: "",
      hasClientId: false,
      hasClientSecret: false,
      connectionLoadError: getConnectionSettingsErrorMessage(error),
      warehouseRows: [],
      suggestedVendors: ["Mooncool"],
    } satisfies LoaderData;
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "save-connection").trim();

  if (intent === "test-connection") {
    try {
      const { session } = await authenticate.admin(request);
      const steps = await testErpConnection(session.shop);
      const hasError = steps.some((step) => step.status === "error");
      const hasWarning = steps.some((step) => step.status === "warning");

      return Response.json({
        ok: true,
        intent,
        steps,
        message: hasError
          ? "连接测试发现问题，请查看下方明细。"
          : hasWarning
            ? "连接正常，但存在警告（通常是 vendor 没有数据或没选对）。"
            : "连接正常，ERP 数据可正常获取。",
      } satisfies TestConnectionActionResult);
    } catch (error) {
      return Response.json(
        {
          ok: false,
          intent,
          message: error instanceof Error ? error.message : "连接测试执行失败。",
        } satisfies TestConnectionActionResult,
        { status: error instanceof HttpError ? error.status : 500 },
      );
    }
  }

  if (intent === "save-warehouse-mappings") {
    try {
      const { session } = await authenticate.admin(request);
      const shop = session.shop;
      const rows = parseRows(formData.get("rows"));
      const savedCount = await saveWarehouseMappings(shop, rows);

      return Response.json({
        ok: true,
        intent,
        savedCount,
        message: `Saved ${savedCount} warehouse mappings.`,
      } satisfies WarehouseActionResult);
    } catch (error) {
      const message =
        error instanceof HttpError ? error.message : "Failed to save warehouse mappings.";
      return Response.json(
        {
          ok: false,
          intent,
          message,
        } satisfies WarehouseActionResult,
        {
          status: error instanceof HttpError ? error.status : 500,
        },
      );
    }
  }

  try {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;

    const erpBaseUrl = normalizeOptionalString(formData.get("erpBaseUrl"));
    const erpTenantId = normalizeOptionalString(formData.get("erpTenantId"));
    const webhookCallback = normalizeOptionalString(formData.get("webhookCallback"));
    const erpClientId = normalizeOptionalString(formData.get("erpClientId"));
    const erpClientSecret = normalizeOptionalString(formData.get("erpClientSecret"));
    const replaceClientId = formData.get("replaceClientId") === "true";
    const replaceClientSecret = formData.get("replaceClientSecret") === "true";

    validateUrlField(erpBaseUrl, "ERP API Base URL");
    validateUrlField(webhookCallback, "Webhook Callback URL");

    if (replaceClientId && !erpClientId) {
      throw new HttpError(
        400,
        "MISSING_CLIENT_ID",
        "Client ID / API Key must be re-entered before saving.",
      );
    }

    if (replaceClientSecret && !erpClientSecret) {
      throw new HttpError(
        400,
        "MISSING_CLIENT_SECRET",
        "Client Secret / Token must be re-entered before saving.",
      );
    }

    const existing = await getConnectionSetting(shop);
    const shouldSaveClientId = replaceClientId || !existing?.erpClientId;
    const shouldSaveClientSecret = replaceClientSecret || !existing?.erpClientSecret;

    if (shouldSaveClientId && !erpClientId) {
      throw new HttpError(400, "MISSING_CLIENT_ID", "Client ID / API Key is required.");
    }

    if (shouldSaveClientSecret && !erpClientSecret) {
      throw new HttpError(400, "MISSING_CLIENT_SECRET", "Client Secret / Token is required.");
    }

    await upsertConnectionSetting(shop, {
      erpBaseUrl,
      erpTenantId,
      webhookCallback,
      erpClientId: shouldSaveClientId ? erpClientId : (existing?.erpClientId ?? null),
      erpClientSecret: shouldSaveClientSecret
        ? erpClientSecret
        : (existing?.erpClientSecret ?? null),
    });

    return Response.json({
      ok: true,
      intent: "save-connection",
      message: "ERP connection settings saved.",
    } satisfies ConnectionActionResult);
  } catch (error) {
    return Response.json(
      {
        ok: false,
        intent: "save-connection",
        message: getConnectionSettingsErrorMessage(error),
      } satisfies ConnectionActionResult,
      {
        status: error instanceof HttpError ? error.status : 500,
      },
    );
  }
};

export default function ConnectionSettingsPage() {
  const loaderData = useLoaderData<typeof loader>();
  const connectionFetcher = useFetcher<ConnectionActionResult>();
  const warehouseFetcher = useFetcher<WarehouseActionResult>();
  const testFetcher = useFetcher<TestConnectionActionResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const lastHandledConnectionResultRef = useRef<ConnectionActionResult | null>(null);
  const lastHandledWarehouseResultRef = useRef<WarehouseActionResult | null>(null);
  const [replaceClientId, setReplaceClientId] = useState(false);
  const [replaceClientSecret, setReplaceClientSecret] = useState(false);
  const [values, setValues] = useState<FormValues>({
    ...loaderData.values,
    erpClientId: "",
    erpClientSecret: "",
  });
  const [warehouseRows, setWarehouseRows] = useState<MappingRow[]>(loaderData.warehouseRows);

  useEffect(() => {
    setValues({
      ...loaderData.values,
      erpClientId: "",
      erpClientSecret: "",
    });
    setReplaceClientId(false);
    setReplaceClientSecret(false);
    setWarehouseRows(loaderData.warehouseRows);
  }, [loaderData]);

  useEffect(() => {
    if (!connectionFetcher.data || connectionFetcher.state !== "idle") return;
    if (lastHandledConnectionResultRef.current === connectionFetcher.data) return;

    lastHandledConnectionResultRef.current = connectionFetcher.data;

    if (connectionFetcher.data.ok) {
      shopify.toast.show(connectionFetcher.data.message);
      revalidator.revalidate();
      return;
    }

    shopify.toast.show(connectionFetcher.data.message, { isError: true });
  }, [connectionFetcher.data, connectionFetcher.state, revalidator, shopify]);

  useEffect(() => {
    if (!warehouseFetcher.data || warehouseFetcher.state !== "idle") return;
    if (lastHandledWarehouseResultRef.current === warehouseFetcher.data) return;

    lastHandledWarehouseResultRef.current = warehouseFetcher.data;

    if (warehouseFetcher.data.ok) {
      shopify.toast.show(warehouseFetcher.data.message);
      revalidator.revalidate();
      return;
    }

    shopify.toast.show(warehouseFetcher.data.message, { isError: true });
  }, [warehouseFetcher.data, warehouseFetcher.state, revalidator, shopify]);

  const isSavingConnection = connectionFetcher.state !== "idle";
  const isSavingWarehouse = warehouseFetcher.state !== "idle";
  const isTestingConnection = testFetcher.state !== "idle";
  const isConnectionSaveDisabled = isSavingConnection || Boolean(loaderData.connectionLoadError);
  const isWarehouseSaveDisabled =
    isSavingWarehouse || Boolean(loaderData.warehouseLoadError) || warehouseRows.length === 0;
  const testResult =
    testFetcher.data && testFetcher.data.intent === "test-connection" ? testFetcher.data : null;
  const testResultTone = testResult?.ok
    ? testResult.steps.some((step) => step.status === "error")
      ? "critical"
      : testResult.steps.some((step) => step.status === "warning")
        ? "warning"
        : "success"
    : "critical";
  const hasSavedClientId = loaderData.hasClientId && !replaceClientId;
  const hasSavedClientSecret = loaderData.hasClientSecret && !replaceClientSecret;
  const warehouseRowsPayload = useMemo(() => JSON.stringify(warehouseRows), [warehouseRows]);
  const replaceSummary = useMemo(() => {
    const items = [];
    if (replaceClientId) items.push("Client ID / API Key");
    if (replaceClientSecret) items.push("Client Secret / Token");
    return items.join(" and ");
  }, [replaceClientId, replaceClientSecret]);

  const updateValue = (key: keyof FormValues, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  const updateWarehouseRow = (index: number, patch: Partial<MappingRow>) => {
    setWarehouseRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };

  return (
    <s-page heading="ERP Connection">
      {loaderData.connectionLoadError ? (
        <s-section heading="Status">
          <s-paragraph>{loaderData.connectionLoadError}</s-paragraph>
        </s-section>
      ) : null}

      <connectionFetcher.Form method="post">
        <input type="hidden" name="intent" value="save-connection" />
        <input type="hidden" name="replaceClientId" value={String(replaceClientId)} />
        <input type="hidden" name="replaceClientSecret" value={String(replaceClientSecret)} />

        <s-section heading="ERP API Info">
          <s-stack direction="block" gap="base">
            <s-text-field
              label="ERP API Base URL"
              name="erpBaseUrl"
              value={values.erpBaseUrl}
              placeholder="https://erp.example.com/api"
              onChange={(event) => updateValue("erpBaseUrl", event.currentTarget.value)}
            ></s-text-field>
            <s-text-field
              label="ERP Tenant / Account ID"
              name="erpTenantId"
              value={values.erpTenantId}
              placeholder="tenant_001"
              onChange={(event) => updateValue("erpTenantId", event.currentTarget.value)}
            ></s-text-field>
          </s-stack>
        </s-section>

        <s-section heading="Authentication">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Saved authentication values are masked. Use Replace to overwrite an existing value.
            </s-paragraph>

            {hasSavedClientId ? (
              <s-stack direction="inline" gap="base">
                <s-text-field
                  label="Client ID / API Key"
                  value={loaderData.maskedClientId}
                  disabled
                ></s-text-field>
                <s-button
                  type="button"
                  onClick={() => {
                    setReplaceClientId(true);
                    updateValue("erpClientId", "");
                  }}
                >
                  Replace
                </s-button>
              </s-stack>
            ) : (
              <s-text-field
                label="Client ID / API Key"
                name="erpClientId"
                value={values.erpClientId}
                placeholder={
                  loaderData.hasClientId ? "Re-enter client id or key" : "Enter client id or key"
                }
                onChange={(event) => updateValue("erpClientId", event.currentTarget.value)}
              ></s-text-field>
            )}

            {hasSavedClientSecret ? (
              <s-stack direction="inline" gap="base">
                <s-text-field
                  label="Client Secret / Token"
                  value={loaderData.maskedClientSecret}
                  disabled
                ></s-text-field>
                <s-button
                  type="button"
                  onClick={() => {
                    setReplaceClientSecret(true);
                    updateValue("erpClientSecret", "");
                  }}
                >
                  Replace
                </s-button>
              </s-stack>
            ) : (
              <s-text-field
                label="Client Secret / Token"
                name="erpClientSecret"
                value={values.erpClientSecret}
                placeholder={
                  loaderData.hasClientSecret
                    ? "Re-enter secret or token"
                    : "Enter secret or token"
                }
                onChange={(event) => updateValue("erpClientSecret", event.currentTarget.value)}
              ></s-text-field>
            )}

            <s-text-field
              label="Webhook Callback URL"
              name="webhookCallback"
              value={values.webhookCallback}
              placeholder="https://your-app.com/api/erp/webhook"
              onChange={(event) => updateValue("webhookCallback", event.currentTarget.value)}
            ></s-text-field>
          </s-stack>
        </s-section>

        <s-section heading="Connection Actions">
          <s-stack direction="inline" gap="base">
            <s-button
              type="submit"
              variant="primary"
              loading={isSavingConnection}
              disabled={isConnectionSaveDisabled}
            >
              Save Connection
            </s-button>
            <s-button
              type="button"
              loading={isTestingConnection}
              disabled={isTestingConnection || Boolean(loaderData.connectionLoadError)}
              onClick={() => testFetcher.submit({ intent: "test-connection" }, { method: "post" })}
            >
              Test Connection
            </s-button>
          </s-stack>
          {replaceSummary ? <s-paragraph>{`This save will replace ${replaceSummary}.`}</s-paragraph> : null}
        </s-section>
      </connectionFetcher.Form>

      {testResult ? (
        <s-section heading="Connection Test Result">
          {testResult.ok ? (
            <s-stack direction="block" gap="base">
              <s-banner tone={testResultTone}>{testResult.message}</s-banner>
              <div style={{ display: "grid", gap: "10px" }}>
                {testResult.steps.map((step) => {
                  const meta = TEST_STATUS_META[step.status] ?? TEST_STATUS_META.info;
                  return (
                    <div
                      key={step.key}
                      style={{ display: "flex", gap: "10px", alignItems: "flex-start" }}
                    >
                      <span
                        style={{
                          flex: "0 0 auto",
                          minWidth: "40px",
                          fontWeight: 700,
                          color: meta.color,
                        }}
                      >
                        {meta.text}
                      </span>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{step.label}</div>
                        {step.detail ? (
                          <div
                            style={{
                              marginTop: "2px",
                              fontSize: "12px",
                              color: "#6d7175",
                              wordBreak: "break-all",
                            }}
                          >
                            {step.detail}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </s-stack>
          ) : (
            <s-banner tone="critical">{testResult.message}</s-banner>
          )}
        </s-section>
      ) : null}

      <s-section heading="Warehouse Mapping">
        <s-stack direction="block" gap="base">
          <s-banner tone="info">
            Complete warehouse mapping here before using Product Mapping or inventory sync.
          </s-banner>
          <s-paragraph>
            The ERP `vendor` value is used as the external warehouse code. Map it to the Shopify
            location that should receive inventory updates.
          </s-paragraph>
          <s-paragraph>
            Suggested vendors come from saved mappings and recent ERP sync attempts. If ERP adds a
            new vendor later, you can type it directly.
          </s-paragraph>
        </s-stack>
      </s-section>

      {loaderData.warehouseLoadError ? (
        <s-section heading="Warehouse Mapping Status">
          <s-paragraph>{loaderData.warehouseLoadError}</s-paragraph>
        </s-section>
      ) : null}

      <s-section heading="Warehouse Mapping Table">
        <table
          style={{
            width: "100%",
            borderCollapse: "collapse",
            tableLayout: "fixed",
          }}
        >
          <thead>
            <tr>
              <th align="left" style={{ width: "30%", paddingRight: "12px" }}>Shopify Location</th>
              <th align="left" style={{ width: "50%", paddingRight: "12px" }}>
                External Warehouse Code (vendor)
              </th>
              <th align="left" style={{ width: "20%" }}>Enable Sync</th>
            </tr>
          </thead>
          <tbody>
            {warehouseRows.map((row, index) => (
              <tr key={row.shopifyLocationId}>
                <td
                  style={{
                    padding: "12px 12px 12px 0",
                    verticalAlign: "top",
                    wordBreak: "break-word",
                  }}
                >
                  <div>{row.shopifyName}</div>
                  <div style={{ marginTop: "4px", fontSize: "12px", color: "#6d7175" }}>
                    {row.shopifyLocationId.replace(/^gid:\/\/shopify\/Location\//, "")}
                  </div>
                </td>
                <td style={{ minWidth: 240, padding: "12px 12px 12px 0", verticalAlign: "top" }}>
                  <s-text-field
                    label={`External warehouse code for ${row.shopifyName}`}
                    label-accessibility-visibility="exclusive"
                    value={row.erpWarehouseCode}
                    onChange={(event) => {
                      const erpWarehouseCode = event.currentTarget.value;
                      const hasCode = erpWarehouseCode.trim().length > 0;
                      updateWarehouseRow(index, {
                        erpWarehouseCode,
                        enabled: hasCode ? true : row.enabled,
                      });
                    }}
                    placeholder="e.g. anker"
                  ></s-text-field>
                  {loaderData.suggestedVendors.length > 0 ? (
                    <div
                      style={{
                        display: "flex",
                        gap: "8px",
                        flexWrap: "wrap",
                        marginTop: "8px",
                      }}
                    >
                      {loaderData.suggestedVendors.map((vendor) => {
                        const isSelected = row.erpWarehouseCode.trim() === vendor;
                        return (
                          <button
                            key={`${row.shopifyLocationId}-${vendor}`}
                            type="button"
                            onClick={() =>
                              updateWarehouseRow(index, {
                                erpWarehouseCode: vendor,
                                enabled: true,
                              })
                            }
                            style={{
                              border: isSelected ? "1px solid #0a7a5c" : "1px solid #c9cccf",
                              background: isSelected ? "rgba(0, 128, 96, 0.08)" : "#fff",
                              color: "#202223",
                              borderRadius: "999px",
                              padding: "4px 10px",
                              fontSize: "12px",
                              cursor: "pointer",
                            }}
                          >
                            {vendor}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </td>
                <td style={{ padding: "12px 0", verticalAlign: "top", wordBreak: "break-word" }}>
                  <s-switch
                    label={`Enable ${row.shopifyName}`}
                    label-accessibility-visibility="exclusive"
                    checked={row.enabled}
                    onChange={(event) =>
                      updateWarehouseRow(index, {
                        enabled: event.currentTarget.checked,
                      })
                    }
                  ></s-switch>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </s-section>

      <s-section heading="Warehouse Actions">
        <s-paragraph>
          Quick start: pick the Shopify location that should receive inventory, enter the ERP
          `vendor` value, then save the mapping here.
        </s-paragraph>
        <s-stack direction="inline" gap="base">
          <warehouseFetcher.Form method="post">
            <input type="hidden" name="intent" value="save-warehouse-mappings" />
            <input type="hidden" name="rows" value={warehouseRowsPayload} />
            <s-button
              type="submit"
              variant="primary"
              loading={isSavingWarehouse}
              disabled={isWarehouseSaveDisabled}
            >
              Save Warehouse Mapping
            </s-button>
          </warehouseFetcher.Form>
          <s-button onClick={() => revalidator.revalidate()} disabled={isSavingWarehouse}>
            Reload Locations
          </s-button>
        </s-stack>
      </s-section>

      <s-section slot="aside" heading="Implementation Notes">
        <s-unordered-list>
          <s-list-item>Store secrets securely on server-side only.</s-list-item>
          <s-list-item>Map `vendor` to a Shopify location before inventory sync.</s-list-item>
          <s-list-item>Mask sensitive fields in logs and job details.</s-list-item>
        </s-unordered-list>
      </s-section>
    </s-page>
  );
}
