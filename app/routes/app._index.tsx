import { useEffect } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import db from "../db.server";
import { authenticate } from "../shopify.server";

type PullInventoryResult =
  | {
      ok: true;
      data: {
        jobId: string;
        fetchedCount: number;
        syncedCount: number;
        missingVendors: string[];
        missingSkus: string[];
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

type LoaderData = {
  connectionConfigured: boolean;
  warehouseMappingCount: number;
  enabledProductCount: number;
  manualSyncEnabled: boolean;
  autoSyncEnabled: boolean;
  lastSync: {
    id: string;
    jobType: string;
    status: string;
    startedAt: string;
    finishedAt: string | null;
  } | null;
  stats24h: {
    success: number;
    failed: number;
    pending: number;
  };
  recentJobs: Array<{
    id: string;
    jobType: string;
    status: string;
    startedAt: string;
  }>;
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

function formatJobType(jobType: string): string {
  switch (jobType) {
    case "INVENTORY_PUSH":
      return "Inventory sync";
    case "PRODUCT_PUSH":
      return "Product push";
    case "WEBHOOK_FORWARD":
      return "Webhook forward";
    case "RECONCILE":
      return "Reconcile";
    default:
      return jobType;
  }
}

function getStatusTone(status: string): "success" | "warning" | "critical" {
  switch (status) {
    case "SUCCESS":
      return "success";
    case "PENDING":
      return "warning";
    default:
      return "critical";
  }
}

function formatJobStatus(status: string): string {
  switch (status) {
    case "SUCCESS":
      return "Success";
    case "FAILED":
      return "Failed";
    case "PENDING":
      return "Pending";
    default:
      return status;
  }
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const shop = session.shop;
  const last24Hours = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const [
    connectionSetting,
    warehouseMappingCount,
    enabledProductCount,
    policy,
    lastSync,
    recentJobs,
    success24h,
    failed24h,
    pending24h,
  ] = await Promise.all([
    db.erpConnectionSetting.findUnique({
      where: { shop },
      select: {
        erpBaseUrl: true,
        erpTenantId: true,
        erpClientId: true,
        erpClientSecret: true,
      },
    }),
    db.warehouseLocationMap.count({
      where: { shop },
    }),
    db.productPushMapping.count({
      where: {
        shop,
        enabled: true,
      },
    }),
    db.syncPolicy.findUnique({
      where: { shop },
      select: {
        manualRefreshEnabled: true,
        realtimeEnabled: true,
      },
    }),
    db.syncJob.findFirst({
      where: { shop },
      orderBy: { startedAt: "desc" },
      select: {
        id: true,
        jobType: true,
        status: true,
        startedAt: true,
        finishedAt: true,
      },
    }),
    db.syncJob.findMany({
      where: { shop },
      orderBy: { startedAt: "desc" },
      take: 5,
      select: {
        id: true,
        jobType: true,
        status: true,
        startedAt: true,
      },
    }),
    db.syncJob.count({
      where: {
        shop,
        status: "SUCCESS",
        startedAt: { gte: last24Hours },
      },
    }),
    db.syncJob.count({
      where: {
        shop,
        status: "FAILED",
        startedAt: { gte: last24Hours },
      },
    }),
    db.syncJob.count({
      where: {
        shop,
        status: "PENDING",
        startedAt: { gte: last24Hours },
      },
    }),
  ]);

  const connectionConfigured = Boolean(
    connectionSetting?.erpBaseUrl?.trim() &&
      connectionSetting?.erpClientId?.trim() &&
      connectionSetting?.erpClientSecret?.trim(),
  );

  return {
    connectionConfigured,
    warehouseMappingCount,
    enabledProductCount,
    manualSyncEnabled: policy?.manualRefreshEnabled ?? true,
    autoSyncEnabled: policy?.realtimeEnabled ?? true,
    lastSync: lastSync
      ? {
          ...lastSync,
          startedAt: lastSync.startedAt.toISOString(),
          finishedAt: lastSync.finishedAt?.toISOString() ?? null,
        }
      : null,
    stats24h: {
      success: success24h,
      failed: failed24h,
      pending: pending24h,
    },
    recentJobs: recentJobs.map((job) => ({
      ...job,
      startedAt: job.startedAt.toISOString(),
    })),
  } satisfies LoaderData;
};

export default function DashboardPage() {
  const loaderData = useLoaderData<typeof loader>();
  const pullFetcher = useFetcher<PullInventoryResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();

  useEffect(() => {
    if (!pullFetcher.data) return;

    if (pullFetcher.data.ok) {
      const { fetchedCount, syncedCount } = pullFetcher.data.data;
      shopify.toast.show(`Pulled ${fetchedCount} records and synced ${syncedCount} inventory rows.`);
      revalidator.revalidate();
      return;
    }

    shopify.toast.show(pullFetcher.data.error.message, { isError: true });
  }, [pullFetcher.data, revalidator, shopify]);

  const isPulling = pullFetcher.state !== "idle";

  return (
    <s-page heading="ERP Dashboard">
      <s-section heading="Health Overview">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: "16px",
          }}
        >
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>ERP Connection</s-heading>
            <s-paragraph>
              <s-badge tone={loaderData.connectionConfigured ? "success" : "warning"}>
                {loaderData.connectionConfigured ? "Configured" : "Not configured"}
              </s-badge>
            </s-paragraph>
            <s-paragraph>
              {loaderData.connectionConfigured
                ? "ERP credentials are saved."
                : "Set API endpoint, client ID, and client secret."}
            </s-paragraph>
          </s-box>

          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Warehouse Mappings</s-heading>
            <s-paragraph>{loaderData.warehouseMappingCount}</s-paragraph>
            <s-paragraph>Mapped ERP vendors to Shopify locations.</s-paragraph>
          </s-box>

          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Auto Sync Products</s-heading>
            <s-paragraph>{loaderData.enabledProductCount}</s-paragraph>
            <s-paragraph>Products currently enabled for Auto Sync.</s-paragraph>
          </s-box>

          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Sync Status</s-heading>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <s-badge tone={loaderData.manualSyncEnabled ? "success" : "critical"}>
                Manual {loaderData.manualSyncEnabled ? "On" : "Off"}
              </s-badge>
              <s-badge tone={loaderData.autoSyncEnabled ? "success" : "critical"}>
                Auto {loaderData.autoSyncEnabled ? "On" : "Off"}
              </s-badge>
            </div>
            <s-paragraph>Current sync switches from Auto-Sync Settings.</s-paragraph>
          </s-box>
        </div>
      </s-section>

      <s-section heading="Last Sync">
        {loaderData.lastSync ? (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "16px",
            }}
          >
            <s-box padding="base" background="subdued" border="base" border-radius="base">
              <s-heading>Status</s-heading>
              <s-paragraph>
                <s-badge tone={getStatusTone(loaderData.lastSync.status)}>
                  {formatJobStatus(loaderData.lastSync.status)}
                </s-badge>
              </s-paragraph>
            </s-box>
            <s-box padding="base" background="subdued" border="base" border-radius="base">
              <s-heading>Type</s-heading>
              <s-paragraph>{formatJobType(loaderData.lastSync.jobType)}</s-paragraph>
            </s-box>
            <s-box padding="base" background="subdued" border="base" border-radius="base">
              <s-heading>Started</s-heading>
              <s-paragraph>{formatDateTime(loaderData.lastSync.startedAt)}</s-paragraph>
            </s-box>
            <s-box padding="base" background="subdued" border="base" border-radius="base">
              <s-heading>Finished</s-heading>
              <s-paragraph>
                {loaderData.lastSync.finishedAt
                  ? formatDateTime(loaderData.lastSync.finishedAt)
                  : "Still running"}
              </s-paragraph>
            </s-box>
          </div>
        ) : (
          <s-paragraph>No sync jobs have run yet.</s-paragraph>
        )}
      </s-section>

      <s-section heading="24h Results">
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
            gap: "16px",
          }}
        >
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Success</s-heading>
            <s-paragraph>{loaderData.stats24h.success}</s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Failed</s-heading>
            <s-paragraph>{loaderData.stats24h.failed}</s-paragraph>
          </s-box>
          <s-box padding="base" background="subdued" border="base" border-radius="base">
            <s-heading>Pending</s-heading>
            <s-paragraph>{loaderData.stats24h.pending}</s-paragraph>
          </s-box>
        </div>
      </s-section>

      <s-section heading="Quick Actions">
        <s-stack direction="inline" gap="base">
          <s-button href="/app/settings/connection" variant="primary">
            ERP Connection
          </s-button>
          <s-button href="/app/products">Product Mapping</s-button>
          <s-button href="/app/settings/sync">Auto-Sync Settings</s-button>
          <pullFetcher.Form method="post" action="/api/erp/inventory/pull">
            <s-button type="submit" loading={isPulling} disabled={isPulling}>
              Pull ERP Inventory
            </s-button>
          </pullFetcher.Form>
          <s-button href="/app/logs" variant="tertiary">
            View Sync Logs
          </s-button>
        </s-stack>
      </s-section>

      <s-section heading="Recent Jobs">
        {loaderData.recentJobs.length > 0 ? (
          <div style={{ display: "grid", gap: "12px" }}>
            {loaderData.recentJobs.map((job) => (
              <s-box key={job.id} padding="base" background="subdued" border="base" border-radius="base">
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    gap: "16px",
                    alignItems: "flex-start",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ display: "grid", gap: "6px" }}>
                    <strong>{formatJobType(job.jobType)}</strong>
                    <span>{formatDateTime(job.startedAt)}</span>
                    <code>{job.id}</code>
                  </div>
                  <s-badge tone={getStatusTone(job.status)}>{formatJobStatus(job.status)}</s-badge>
                </div>
              </s-box>
            ))}
          </div>
        ) : (
          <s-paragraph>No jobs yet. Run your first sync to populate this list.</s-paragraph>
        )}
      </s-section>
    </s-page>
  );
}
