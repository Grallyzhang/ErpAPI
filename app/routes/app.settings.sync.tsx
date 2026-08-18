import { useEffect, useState } from "react";
import type { Prisma } from "@prisma/client";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import db from "../db.server";
import { HttpError } from "../lib/api.server";
import { authenticate } from "../shopify.server";

type LoaderData = {
  syncMode: "event-driven" | "interval";
  intervalMinutes: string;
  latestPull: LatestPullSummary | null;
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

type FormValues = {
  syncMode: LoaderData["syncMode"];
  intervalMinutes: LoaderData["intervalMinutes"];
  enableDailyReconcile: boolean;
  conflictStrategy: "erp-wins" | "log-only";
  conflictThreshold: string;
};

type PullFilterValues = {
  listingId: string;
  itemId: string;
  vendor: string;
};

type LatestPullSummary = {
  jobId: string;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  fetchedCount: number | null;
  syncedCount: number | null;
  missingVendors: string[];
  missingSkus: string[];
  listingId: string | null;
  itemId: string | null;
  vendor: string | null;
  errorMessage: string | null;
};

function getDefaultValues(loaderData: LoaderData): FormValues {
  return {
    syncMode: loaderData.syncMode,
    intervalMinutes: loaderData.intervalMinutes,
    enableDailyReconcile: false,
    conflictStrategy: "erp-wins",
    conflictThreshold: "10",
  };
}

function getDefaultPullFilters(): PullFilterValues {
  return {
    listingId: "",
    itemId: "",
    vendor: "",
  };
}

function parseIntervalMinutes(value: FormDataEntryValue | null): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 5) {
    throw new HttpError(400, "INVALID_INTERVAL", "Interval minutes must be 5 or more.");
  }
  return parsed;
}

function isRecord(value: Prisma.JsonValue | null): value is Record<string, Prisma.JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: Prisma.JsonValue | null | undefined): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readNumber(value: Prisma.JsonValue | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readStringArray(value: Prisma.JsonValue | null | undefined): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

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

function formatPullStatus(status: string): string {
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

function getLogsHref(latestPull: LatestPullSummary): string {
  const params = new URLSearchParams({
    jobId: latestPull.jobId,
  });

  return `/app/logs?${params.toString()}`;
}

function readLatestPullSummary(job: {
  id: string;
  status: string;
  startedAt: Date;
  finishedAt: Date | null;
  payload: Prisma.JsonValue | null;
  summary: Prisma.JsonValue | null;
  errorMessage: string | null;
}): LatestPullSummary {
  const payload = isRecord(job.payload) ? job.payload : null;
  const summary = isRecord(job.summary) ? job.summary : null;
  const filters = payload && isRecord(payload.filters) ? payload.filters : null;

  return {
    jobId: job.id,
    status: job.status,
    startedAt: job.startedAt.toISOString(),
    finishedAt: job.finishedAt?.toISOString() ?? null,
    fetchedCount: readNumber(summary?.fetchedCount) ?? readNumber(payload?.fetchedCount),
    syncedCount: readNumber(summary?.syncedCount),
    missingVendors: readStringArray(summary?.missingVendors),
    missingSkus: readStringArray(summary?.missingSkus),
    listingId: readString(filters?.listingId),
    itemId: readString(filters?.itemId),
    vendor: readString(filters?.vendor),
    errorMessage: job.errorMessage,
  };
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const [policy, recentJobs] = await Promise.all([
    db.syncPolicy.findUnique({
      where: { shop: session.shop },
    }),
    db.syncJob.findMany({
      where: {
        shop: session.shop,
        jobType: "INVENTORY_PUSH",
        trigger: "MANUAL",
      },
      orderBy: { startedAt: "desc" },
      take: 20,
    }),
  ]);

  const latestPullJob = recentJobs.find((job) => {
    if (!isRecord(job.payload)) return false;
    const source = readString(job.payload.source);
    return source === "erp_listing_pull" || source === "erp_inventory_pull";
  });

  return {
    syncMode: policy?.inventoryMode === "REALTIME" ? "event-driven" : "interval",
    intervalMinutes: String(policy?.fallbackIntervalMins ?? 60),
    latestPull: latestPullJob ? readLatestPullSummary(latestPullJob) : null,
  } satisfies LoaderData;
};

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    const { session } = await authenticate.admin(request);
    const formData = await request.formData();
    const syncMode = formData.get("syncMode");
    const intervalMinutes = parseIntervalMinutes(formData.get("intervalMinutes"));

    await db.syncPolicy.upsert({
      where: { shop: session.shop },
      update: {
        inventoryMode: syncMode === "event-driven" ? "REALTIME" : "HOURLY",
        fallbackIntervalMins: intervalMinutes,
      },
      create: {
        shop: session.shop,
        inventoryMode: syncMode === "event-driven" ? "REALTIME" : "HOURLY",
        fallbackIntervalMins: intervalMinutes,
      },
    });

    return Response.json({
      ok: true,
      message: "Done",
    } satisfies ActionResult);
  } catch (error) {
    return Response.json(
      {
        ok: false,
        message:
          error instanceof HttpError ? error.message : "Failed to save sync settings.",
      } satisfies ActionResult,
      {
        status: error instanceof HttpError ? error.status : 500,
      },
    );
  }
};

export default function SyncSettingsPage() {
  const loaderData = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ActionResult>();
  const pullFetcher = useFetcher<PullInventoryResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const [values, setValues] = useState<FormValues>(() => getDefaultValues(loaderData));
  const [pullFilters, setPullFilters] = useState<PullFilterValues>(() => getDefaultPullFilters());

  useEffect(() => {
    setValues((current) => ({
      ...current,
      syncMode: loaderData.syncMode,
      intervalMinutes: loaderData.intervalMinutes,
    }));
  }, [loaderData.intervalMinutes, loaderData.syncMode]);

  useEffect(() => {
    if (!fetcher.data) return;
    if (fetcher.data.ok) {
      shopify.toast.show(fetcher.data.message);
      revalidator.revalidate();
      return;
    }
    shopify.toast.show(fetcher.data.message, { isError: true });
  }, [fetcher.data, revalidator, shopify]);

  useEffect(() => {
    if (!pullFetcher.data) return;
    if (pullFetcher.data.ok) {
      const { fetchedCount, syncedCount, missingVendors, missingSkus } = pullFetcher.data.data;
      const extraMessages = [];

      if (missingVendors.length > 0) {
        extraMessages.push(`Missing vendor mappings: ${missingVendors.join(", ")}`);
      }
      if (missingSkus.length > 0) {
        extraMessages.push(`Missing SKU mappings: ${missingSkus.join(", ")}`);
      }

      shopify.toast.show(
        [`Pulled ${fetchedCount} records and synced ${syncedCount} inventory rows.`, ...extraMessages]
          .join(" ")
          .trim(),
      );
      revalidator.revalidate();
      return;
    }

    shopify.toast.show(pullFetcher.data.error.message, { isError: true });
  }, [pullFetcher.data, revalidator, shopify]);

  const isSaving = fetcher.state !== "idle";
  const isPulling = pullFetcher.state !== "idle";

  return (
    <s-page heading="Sync Settings">
      <fetcher.Form method="post">
        <s-section heading="Direction">
          <s-choice-list label="Primary sync direction" name="syncDirection">
            <s-choice value="erp-to-shopify" selected>
              ERP to Shopify inventory only (recommended)
            </s-choice>
            <s-choice value="diagnostic-writeback">
              Allow manual Shopify readback to ERP (diagnostics)
            </s-choice>
          </s-choice-list>
        </s-section>

        <s-section heading="Frequency">
          <s-stack direction="block" gap="base">
            <s-select
              label="Sync mode"
              name="syncMode"
              value={values.syncMode}
              onChange={(event) => {
                const syncMode = event.currentTarget.value as FormValues["syncMode"];
                setValues((current) => ({
                  ...current,
                  syncMode,
                }));
              }}
            >
              <s-option value="event-driven">Event-driven (recommended)</s-option>
              <s-option value="interval">Interval pull</s-option>
            </s-select>
            <s-number-field
              label="Interval minutes"
              name="intervalMinutes"
              min={5}
              step={5}
              value={values.intervalMinutes}
              onChange={(event) => {
                const intervalMinutes = event.currentTarget.value;
                setValues((current) => ({
                  ...current,
                  intervalMinutes,
                }));
              }}
            ></s-number-field>
            <s-switch
              label="Run one daily full reconciliation"
              name="enableDailyReconcile"
              checked={values.enableDailyReconcile}
              onChange={(event) => {
                const enableDailyReconcile = event.currentTarget.checked;
                setValues((current) => ({
                  ...current,
                  enableDailyReconcile,
                }));
              }}
            ></s-switch>
          </s-stack>
        </s-section>

        <s-section heading="Conflict Policy">
          <s-stack direction="block" gap="base">
            <s-select
              label="Inventory conflict strategy"
              name="conflictStrategy"
              value={values.conflictStrategy}
              onChange={(event) => {
                const conflictStrategy = event.currentTarget.value as FormValues["conflictStrategy"];
                setValues((current) => ({
                  ...current,
                  conflictStrategy,
                }));
              }}
            >
              <s-option value="erp-wins">ERP wins, overwrite Shopify</s-option>
              <s-option value="log-only">
                Log only when difference exceeds threshold
              </s-option>
            </s-select>
            <s-number-field
              label="Threshold quantity"
              name="conflictThreshold"
              min={1}
              step={1}
              value={values.conflictThreshold}
              onChange={(event) => {
                const conflictThreshold = event.currentTarget.value;
                setValues((current) => ({
                  ...current,
                  conflictThreshold,
                }));
              }}
            ></s-number-field>
          </s-stack>
        </s-section>

        <s-section heading="Actions">
          <s-button type="submit" variant="primary" loading={isSaving} disabled={isSaving}>
            Save Settings
          </s-button>
        </s-section>
      </fetcher.Form>

      <s-section heading="Manual Pull">
        <pullFetcher.Form method="post" action="/app/api/erp/inventory/pull">
          <s-stack direction="block" gap="base">
            <s-paragraph>
              Pull inventory from the ERP inventory API and sync Shopify stock
              using `vendor` to warehouse mapping and `item_code` to SKU mapping
              with `item_id` as a fallback.
            </s-paragraph>
            <s-grid grid-template-columns="1fr 1fr 1fr" gap="base">
              <s-text-field
                label="Listing ID"
                name="listingId"
                value={pullFilters.listingId}
                placeholder="151111111"
                onChange={(event) => {
                  const listingId = event.currentTarget.value;
                  setPullFilters((current) => ({
                    ...current,
                    listingId,
                  }));
                }}
              ></s-text-field>
              <s-text-field
                label="Item ID"
                name="itemId"
                value={pullFilters.itemId}
                placeholder="10000"
                onChange={(event) => {
                  const itemId = event.currentTarget.value;
                  setPullFilters((current) => ({
                    ...current,
                    itemId,
                  }));
                }}
              ></s-text-field>
              <s-text-field
                label="Vendor"
                name="vendor"
                value={pullFilters.vendor}
                placeholder="store"
                onChange={(event) => {
                  const vendor = event.currentTarget.value;
                  setPullFilters((current) => ({
                    ...current,
                    vendor,
                  }));
                }}
              ></s-text-field>
            </s-grid>
            <s-stack direction="inline" gap="base">
              <s-button
                type="submit"
                variant="secondary"
                loading={isPulling}
                disabled={isPulling}
              >
                Pull ERP Inventory
              </s-button>
              <s-button
                type="button"
                disabled={isPulling}
                onClick={() => setPullFilters(getDefaultPullFilters())}
              >
                Clear Filters
              </s-button>
            </s-stack>
          </s-stack>
        </pullFetcher.Form>
        <s-paragraph>
          Leave filters empty to pull all available ERP inventory. `vendor` is sent to the
          ERP API directly; `listing_id` and `item_id` are filtered after the pull.
        </s-paragraph>
      </s-section>

      <s-section heading="Latest Pull Result">
        {loaderData.latestPull ? (
          <s-stack direction="block" gap="base">
            <s-paragraph>
              <s-badge tone={getStatusTone(loaderData.latestPull.status)}>
                {formatPullStatus(loaderData.latestPull.status)}
              </s-badge>
            </s-paragraph>
            <s-grid grid-template-columns="1fr 1fr 1fr" gap="base">
              <s-box padding="base" background="subdued" border="base" border-radius="base">
                <s-heading>Started At</s-heading>
                <s-paragraph>{formatDateTime(loaderData.latestPull.startedAt)}</s-paragraph>
              </s-box>
              <s-box padding="base" background="subdued" border="base" border-radius="base">
                <s-heading>Fetched</s-heading>
                <s-paragraph>{loaderData.latestPull.fetchedCount ?? "--"}</s-paragraph>
              </s-box>
              <s-box padding="base" background="subdued" border="base" border-radius="base">
                <s-heading>Synced</s-heading>
                <s-paragraph>{loaderData.latestPull.syncedCount ?? "--"}</s-paragraph>
              </s-box>
            </s-grid>
            <s-paragraph>
              Filters:
              {` listing_id=${loaderData.latestPull.listingId ?? "*"}, item_id=${loaderData.latestPull.itemId ?? "*"}, vendor=${loaderData.latestPull.vendor ?? "*"}`}
            </s-paragraph>
            {loaderData.latestPull.missingVendors.length > 0 ? (
              <s-paragraph>
                Missing vendor mappings: {loaderData.latestPull.missingVendors.join(", ")}
              </s-paragraph>
            ) : null}
            {loaderData.latestPull.missingSkus.length > 0 ? (
              <s-paragraph>
                Missing SKU mappings: {loaderData.latestPull.missingSkus.join(", ")}
              </s-paragraph>
            ) : null}
            {loaderData.latestPull.errorMessage ? (
              <s-paragraph>Error: {loaderData.latestPull.errorMessage}</s-paragraph>
            ) : null}
            <s-stack direction="inline" gap="base">
              <s-button href={getLogsHref(loaderData.latestPull)}>View Sync Logs</s-button>
            </s-stack>
          </s-stack>
        ) : (
          <s-paragraph>No ERP inventory pull has run yet.</s-paragraph>
        )}
      </s-section>
    </s-page>
  );
}
