import { useEffect, useState } from "react";
import { useFetcher, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import type { Route } from "./+types/app.settings.sync";
import db from "../db.server";
import { authenticate } from "../shopify.server";

type LoaderData = {
  manualSyncEnabled: boolean;
  autoSyncEnabled: boolean;
  enabledProductCount: number;
  warehouseMappingCount: number;
  latestJob: {
    id: string;
    jobType: string;
    status: string;
    startedAt: string;
  } | null;
};

type ActionResult =
  | {
      ok: true;
      message: string;
    }
  | {
      ok: false;
      message: string;
    };

type FormValues = {
  manualSyncEnabled: boolean;
  autoSyncEnabled: boolean;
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
  try {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;
    const formData = await request.formData();
    const manualSyncEnabled = String(formData.get("manualSyncEnabled") ?? "true") === "true";
    const autoSyncEnabled = String(formData.get("autoSyncEnabled") ?? "true") === "true";

    await db.syncPolicy.upsert({
      where: { shop },
      create: {
        shop,
        manualRefreshEnabled: manualSyncEnabled,
        realtimeEnabled: autoSyncEnabled,
      },
      update: {
        manualRefreshEnabled: manualSyncEnabled,
        realtimeEnabled: autoSyncEnabled,
      },
    });

    return Response.json({
      ok: true,
      message: "Auto-Sync settings saved.",
    } satisfies ActionResult);
  } catch (error) {
    return Response.json(
      {
        ok: false,
        message: error instanceof Error ? error.message : "Failed to save Auto-Sync settings.",
      } satisfies ActionResult,
      { status: 500 },
    );
  }
}

export default function SyncSettingsPage({ loaderData }: Route.ComponentProps) {
  const fetcher = useFetcher<ActionResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const [values, setValues] = useState<FormValues>({
    manualSyncEnabled: loaderData.manualSyncEnabled,
    autoSyncEnabled: loaderData.autoSyncEnabled,
  });

  useEffect(() => {
    setValues({
      manualSyncEnabled: loaderData.manualSyncEnabled,
      autoSyncEnabled: loaderData.autoSyncEnabled,
    });
  }, [loaderData.autoSyncEnabled, loaderData.manualSyncEnabled]);

  useEffect(() => {
    if (!fetcher.data) return;
    if (fetcher.data.ok) {
      shopify.toast.show(fetcher.data.message);
      revalidator.revalidate();
      return;
    }
    shopify.toast.show(fetcher.data.message, { isError: true });
  }, [fetcher.data, revalidator, shopify]);

  const isSaving = fetcher.state !== "idle";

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
          <s-stack direction="inline" gap="base">
            <s-button
              variant="primary"
              loading={isSaving}
              disabled={isSaving}
              onClick={() =>
                fetcher.submit(
                  {
                    manualSyncEnabled: String(values.manualSyncEnabled),
                    autoSyncEnabled: String(values.autoSyncEnabled),
                  },
                  { method: "post" },
                )
              }
            >
              Save Settings
            </s-button>
          </s-stack>
        </s-stack>
      </s-section>

      <s-section heading="Current Behavior">
        <s-stack direction="block" gap="base">
          <s-banner tone="info">
            Auto-Sync Settings control the global sync switches used by Product Mapping.
          </s-banner>
          <s-paragraph>
            Product Mapping has per-product <strong>Auto Sync</strong> controls. This page adds
            the global on/off switches for manual sync and automatic sync.
          </s-paragraph>
          <s-paragraph>
            Warehouse routing is driven by <code>vendor</code> to warehouse mapping, and SKU
            matching is maintained in Product Mapping.
          </s-paragraph>
        </s-stack>
      </s-section>

      <s-section heading="Effective Rules">
        <s-unordered-list>
          <s-list-item>ERP Connection must be configured before any sync can run.</s-list-item>
          <s-list-item>Manual Sync must be enabled before manual sync endpoints can run.</s-list-item>
          <s-list-item>Auto Sync must be enabled before automatic inventory updates can run.</s-list-item>
          <s-list-item>`vendor` must be mapped to a Shopify warehouse location.</s-list-item>
          <s-list-item>
            Only Product Mapping rows with `Auto Sync` enabled are included in the sync flow.
          </s-list-item>
          <s-list-item>Sync results should be reviewed from the Sync Logs page.</s-list-item>
        </s-unordered-list>
      </s-section>

      <s-section heading="Current Status">
        <s-grid grid-template-columns="1fr 1fr 1fr 1fr 1fr" gap="base">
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
          <s-button href="/app/mappings/warehouses">Warehouse Mapping</s-button>
          <s-button href="/app/products">Product Mapping</s-button>
          <s-button href="/app/logs" variant="tertiary">
            Sync Logs
          </s-button>
        </s-stack>
      </s-section>
    </s-page>
  );
}
