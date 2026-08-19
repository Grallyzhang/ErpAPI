import { useEffect, useRef, useState } from "react";
import { useFetcher, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import type { Route } from "./+types/app.settings.sync";
import db from "../db.server";
import { HttpError } from "../lib/api.server";
import { fetchErpListings } from "../lib/erp-listing.server";
import {
  getPreferredProductMappingKey,
  getProductMappingKeyCandidates,
} from "../lib/product-mapping.server";
import {
  getAdminClient,
  setInventoryQuantitiesWithActivationRetry,
} from "../lib/shopify-admin.server";
import { authenticate } from "../shopify.server";

type LoaderData = {
  manualSyncEnabled: boolean;
  autoSyncEnabled: boolean;
  fallbackIntervalMins: number;
  enabledProductCount: number;
  warehouseMappingCount: number;
  latestJob: {
    id: string;
    jobType: string;
    status: string;
    startedAt: string;
  } | null;
};

type SaveSettingsActionResult =
  | {
      ok: true;
      intent: "save-settings";
      message: string;
    }
  | {
      ok: false;
      intent: "save-settings";
      message: string;
    };

type TestAutoSyncActionResult =
  | {
      ok: true;
      intent: "test-auto-sync";
      message: string;
      jobId: string;
      fetchedCount: number;
      syncedCount: number;
      missingVendors: string[];
      missingSkus: string[];
      skippedAutoSyncProducts: string[];
    }
  | {
      ok: false;
      intent: "test-auto-sync";
      message: string;
    };

type ActionResult = SaveSettingsActionResult | TestAutoSyncActionResult;

type FormValues = {
  manualSyncEnabled: boolean;
  autoSyncEnabled: boolean;
  fallbackIntervalMins: number;
};

function formatDateTime(value: string): string {
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function formatJobType(value: string): string {
  switch (value) {
    case "INVENTORY_PUSH":
      return "库存同步";
    case "PRODUCT_PUSH":
      return "产品同步";
    case "WEBHOOK_FORWARD":
      return "Webhook 转发";
    case "RECONCILE":
      return "对账";
    default:
      return value;
  }
}

function formatJobStatus(value: string): string {
  switch (value) {
    case "SUCCESS":
      return "成功";
    case "FAILED":
      return "失败";
    case "PENDING":
      return "进行中";
    default:
      return value;
  }
}

function getStatusTone(status: string): "success" | "critical" | "warning" | "info" {
  switch (status) {
    case "SUCCESS":
      return "success";
    case "FAILED":
      return "critical";
    case "PENDING":
      return "warning";
    default:
      return "info";
  }
}

function readIntervalValue(value: FormDataEntryValue | null): number {
  const parsed = Number(typeof value === "string" ? value : "");
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) {
    throw new HttpError(400, "INVALID_INTERVAL", "Auto-Sync interval must be a whole number.");
  }
  if (parsed < 15 || parsed > 9999) {
    throw new HttpError(
      400,
      "INVALID_INTERVAL_RANGE",
      "Auto-Sync interval must be between 15 and 9999 minutes.",
    );
  }
  return parsed;
}

async function runAutoSyncTest(shop: string) {
  const listings = await fetchErpListings(shop);
  if (listings.length === 0) {
    throw new HttpError(404, "ERP_LISTINGS_EMPTY", "No inventory returned from ERP.");
  }

  const vendorCodes = Array.from(new Set(listings.map((item) => item.vendor)));
  const skuLookupKeys = Array.from(
    new Set(
      listings.flatMap((item) =>
        [item.itemCode, item.itemId].filter((value): value is string => Boolean(value?.trim())),
      ),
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
      (item.itemCode ? skuMapByCode.get(item.itemCode) : undefined) ?? skuMapByCode.get(item.itemId);
    const matchesEnabledKey = getProductMappingKeyCandidates(item).some((key) =>
      enabledProductKeys.has(key),
    );

    if (!matchesEnabledKey && !enabledProductIds.has(skuMap?.productId ?? "")) {
      skippedAutoSyncProducts.add(getPreferredProductMappingKey(item) ?? item.itemId);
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
        source: "auto_sync_test",
        fetchedCount: listings.length,
      },
    },
  });

  if (quantities.length === 0) {
    const summary = {
      vendors: vendorCodes,
      fetchedCount: listings.length,
      missingVendors: Array.from(missingVendors),
      missingSkus: Array.from(missingSkus),
      skippedAutoSyncProducts: Array.from(skippedAutoSyncProducts),
    };

    await db.syncJob.update({
      where: { id: job.id },
      data: {
        status: "FAILED",
        errorMessage: "No valid vendor or SKU mappings found",
        summary,
        finishedAt: new Date(),
      },
    });

    throw new HttpError(
      400,
      "AUTO_SYNC_TEST_EMPTY",
      "Auto-Sync test found no valid rows to sync.",
      summary,
    );
  }

  const admin = await getAdminClient(shop);
  await setInventoryQuantitiesWithActivationRetry(admin, quantities);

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

  return {
    jobId: job.id,
    ...summary,
  };
}

export async function loader({ request }: Route.LoaderArgs) {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;

  const [policy, enabledProductCount, warehouseMappingCount, latestJob] = await Promise.all([
    db.syncPolicy.findUnique({
      where: { shop },
    }),
    db.productPushMapping.count({
      where: {
        shop,
        enabled: true,
      },
    }),
    db.warehouseLocationMap.count({
      where: { shop },
    }),
    db.syncJob.findFirst({
      where: { shop },
      orderBy: { startedAt: "desc" },
      select: {
        id: true,
        jobType: true,
        status: true,
        startedAt: true,
      },
    }),
  ]);

  return {
    manualSyncEnabled: policy?.manualRefreshEnabled ?? true,
    autoSyncEnabled: policy?.realtimeEnabled ?? true,
    fallbackIntervalMins: policy?.fallbackIntervalMins ?? 60,
    enabledProductCount,
    warehouseMappingCount,
    latestJob: latestJob
      ? {
          ...latestJob,
          startedAt: latestJob.startedAt.toISOString(),
        }
      : null,
  } satisfies LoaderData;
}

export async function action({ request }: Route.ActionArgs) {
  const formData = await request.formData();
  const intent = String(formData.get("intent") ?? "save-settings").trim();

  if (intent === "test-auto-sync") {
    try {
      const { session } = await authenticate.admin(request);
      const shop = session.shop;
      const policy = await db.syncPolicy.findUnique({
        where: { shop },
      });

      if (policy && !policy.realtimeEnabled) {
        throw new HttpError(
          403,
          "AUTO_SYNC_DISABLED",
          "Auto Sync is disabled in Auto-Sync Settings.",
        );
      }

      const result = await runAutoSyncTest(shop);
      return Response.json({
        ok: true,
        intent,
        message: `Auto-Sync test synced ${result.syncedCount}/${result.fetchedCount} rows.`,
        ...result,
      } satisfies TestAutoSyncActionResult);
    } catch (error) {
      return Response.json(
        {
          ok: false,
          intent,
          message:
            error instanceof HttpError
              ? error.message
              : error instanceof Error
                ? error.message
                : "Failed to run Auto-Sync test.",
        } satisfies TestAutoSyncActionResult,
        { status: error instanceof HttpError ? error.status : 500 },
      );
    }
  }

  try {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;
    const manualSyncEnabled = String(formData.get("manualSyncEnabled") ?? "true") === "true";
    const autoSyncEnabled = String(formData.get("autoSyncEnabled") ?? "true") === "true";
    const fallbackIntervalMins = readIntervalValue(formData.get("fallbackIntervalMins"));

    await db.syncPolicy.upsert({
      where: { shop },
      create: {
        shop,
        manualRefreshEnabled: manualSyncEnabled,
        realtimeEnabled: autoSyncEnabled,
        fallbackIntervalMins,
      },
      update: {
        manualRefreshEnabled: manualSyncEnabled,
        realtimeEnabled: autoSyncEnabled,
        fallbackIntervalMins,
      },
    });

    return Response.json({
      ok: true,
      intent: "save-settings",
      message: "Auto-Sync settings saved.",
    } satisfies SaveSettingsActionResult);
  } catch (error) {
    return Response.json(
      {
        ok: false,
        intent: "save-settings",
        message: error instanceof Error ? error.message : "Failed to save Auto-Sync settings.",
      } satisfies SaveSettingsActionResult,
      { status: error instanceof HttpError ? error.status : 500 },
    );
  }
}

export default function SyncSettingsPage({ loaderData }: Route.ComponentProps) {
  const fetcher = useFetcher<ActionResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const lastHandledResultRef = useRef<ActionResult | null>(null);
  const [values, setValues] = useState<FormValues>({
    manualSyncEnabled: loaderData.manualSyncEnabled,
    autoSyncEnabled: loaderData.autoSyncEnabled,
    fallbackIntervalMins: loaderData.fallbackIntervalMins,
  });

  useEffect(() => {
    setValues({
      manualSyncEnabled: loaderData.manualSyncEnabled,
      autoSyncEnabled: loaderData.autoSyncEnabled,
      fallbackIntervalMins: loaderData.fallbackIntervalMins,
    });
  }, [loaderData]);

  useEffect(() => {
    if (!fetcher.data || fetcher.state !== "idle") return;
    if (lastHandledResultRef.current === fetcher.data) return;

    lastHandledResultRef.current = fetcher.data;

    if (fetcher.data.ok) {
      const extra =
        fetcher.data.intent === "test-auto-sync" &&
        (fetcher.data.missingVendors.length > 0 ||
          fetcher.data.missingSkus.length > 0 ||
          fetcher.data.skippedAutoSyncProducts.length > 0)
          ? ` | missing vendors: ${fetcher.data.missingVendors.join(", ") || "--"} | missing SKUs: ${fetcher.data.missingSkus.join(", ") || "--"} | skipped: ${fetcher.data.skippedAutoSyncProducts.join(", ") || "--"}`
          : "";
      shopify.toast.show(`${fetcher.data.message}${extra}`);
      revalidator.revalidate();
      return;
    }

    shopify.toast.show(fetcher.data.message, { isError: true });
  }, [fetcher.data, fetcher.state, revalidator, shopify]);

  const isBusy = fetcher.state !== "idle";

  return (
    <s-page heading="Auto-Sync Settings">
      <s-section heading="Sync Controls">
        <s-stack direction="block" gap="base">
          <s-switch
            label="Enable Manual Sync"
            checked={values.manualSyncEnabled}
            onChange={(event) =>
              setValues((current) => ({
                ...current,
                manualSyncEnabled: event.currentTarget.checked,
              }))
            }
          ></s-switch>
          <s-paragraph>
            Controls manual inventory sync actions such as ERP pull or other manually triggered
            sync jobs.
          </s-paragraph>

          <s-switch
            label="Enable Auto Sync"
            checked={values.autoSyncEnabled}
            onChange={(event) =>
              setValues((current) => ({
                ...current,
                autoSyncEnabled: event.currentTarget.checked,
              }))
            }
          ></s-switch>
          <s-paragraph>
            Controls automatic inventory updates. Product Mapping rows still need
            <strong> Auto Sync </strong>
            enabled individually to participate.
          </s-paragraph>

          <div style={{ maxWidth: "280px" }}>
            <s-number-field
              label="Auto-Sync Interval (mins)"
              value={String(values.fallbackIntervalMins)}
              min={15}
              max={9999}
              step={1}
              onChange={(event) =>
                setValues((current) => ({
                  ...current,
                  fallbackIntervalMins: Number(event.currentTarget.value) || 15,
                }))
              }
            ></s-number-field>
          </div>
          <s-paragraph>
            Default is 60 minutes. Minimum 15 minutes, maximum 9999 minutes.
          </s-paragraph>

          <s-stack direction="inline" gap="base">
            <s-button
              variant="primary"
              loading={isBusy}
              disabled={isBusy}
              onClick={() =>
                fetcher.submit(
                  {
                    intent: "save-settings",
                    manualSyncEnabled: String(values.manualSyncEnabled),
                    autoSyncEnabled: String(values.autoSyncEnabled),
                    fallbackIntervalMins: String(values.fallbackIntervalMins),
                  },
                  { method: "post" },
                )
              }
            >
              Save Settings
            </s-button>
            <s-button
              disabled={isBusy || !values.autoSyncEnabled}
              onClick={() =>
                fetcher.submit(
                  {
                    intent: "test-auto-sync",
                  },
                  { method: "post" },
                )
              }
            >
              Test Auto-Sync
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading="Polling Strategy">
        <s-stack direction="block" gap="base">
          <s-banner tone="info">
            ERP currently does not provide a webhook callback flow for inventory changes, so this
            page uses a polling interval strategy.
          </s-banner>
          <s-paragraph>
            Keep the interval at 60 minutes by default, or increase/decrease it based on how often
            ERP inventory changes.
          </s-paragraph>
          <s-paragraph>
            The test button runs one immediate Auto-Sync check using current Product Mapping and
            Warehouse Mapping data.
          </s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Effective Rules">
        <s-unordered-list>
          <s-list-item>ERP Connection must be configured before any sync can run.</s-list-item>
          <s-list-item>Warehouse Mapping must be completed before inventory can be routed.</s-list-item>
          <s-list-item>Manual Sync must be enabled before manual sync endpoints can run.</s-list-item>
          <s-list-item>Auto Sync must be enabled before automatic inventory updates can run.</s-list-item>
          <s-list-item>
            Only Product Mapping rows with `Auto Sync` enabled are included in the polling sync flow.
          </s-list-item>
          <s-list-item>Sync results should be reviewed from the Sync Logs page.</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section heading="Current Status">
        <s-grid grid-template-columns="1fr 1fr 1fr 1fr 1fr 1fr" gap="base">
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Manual Sync</s-heading>
            <s-paragraph>
              <s-badge tone={loaderData.manualSyncEnabled ? "success" : "critical"}>
                {loaderData.manualSyncEnabled ? "Enabled" : "Disabled"}
              </s-badge>
            </s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Auto Sync</s-heading>
            <s-paragraph>
              <s-badge tone={loaderData.autoSyncEnabled ? "success" : "critical"}>
                {loaderData.autoSyncEnabled ? "Enabled" : "Disabled"}
              </s-badge>
            </s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Interval</s-heading>
            <s-paragraph>{loaderData.fallbackIntervalMins} mins</s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Auto Sync Products</s-heading>
            <s-paragraph>{loaderData.enabledProductCount}</s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Warehouse Mappings</s-heading>
            <s-paragraph>{loaderData.warehouseMappingCount}</s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Latest Job</s-heading>
            {loaderData.latestJob ? (
              <s-stack direction="block" gap="base">
                <s-paragraph>
                  <s-badge tone={getStatusTone(loaderData.latestJob.status)}>
                    {formatJobStatus(loaderData.latestJob.status)}
                  </s-badge>
                </s-paragraph>
                <s-paragraph>{formatJobType(loaderData.latestJob.jobType)}</s-paragraph>
                <s-paragraph>{formatDateTime(loaderData.latestJob.startedAt)}</s-paragraph>
              </s-stack>
            ) : (
              <s-paragraph>No sync jobs yet.</s-paragraph>
            )}
          </s-box>
        </s-grid>
      </s-section>

      <s-section heading="Next Steps">
        <s-stack direction="inline" gap="base">
          <s-button href="/app/settings/connection" variant="primary">
            ERP Connection
          </s-button>
          <s-button href="/app/products">Product Mapping</s-button>
          <s-button href="/app/logs" variant="tertiary">
            Sync Logs
          </s-button>
        </s-stack>
      </s-section>
    </s-page>
  );
}
