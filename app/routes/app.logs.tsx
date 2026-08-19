import { useEffect, useState } from "react";
import type { Prisma } from "@prisma/client";
import type { LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData, useNavigation } from "react-router";
import db from "../db.server";
import { authenticate } from "../shopify.server";

type TimeRange = "24h" | "7d" | "custom";
type JobTypeFilter = "all" | "inventory" | "product" | "webhook" | "reconcile";
type StatusFilter = "all" | "pending" | "success" | "failed";

type FilterValues = {
  jobId: string;
  timeRange: TimeRange;
  jobType: JobTypeFilter;
  status: StatusFilter;
  startAt: string;
  endAt: string;
};

type JobRow = {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  jobType: string;
  status: string;
  trigger: string;
  warehouse: string;
  skuCount: number | null;
  message: string;
};

type LoaderData = {
  filters: FilterValues;
  rows: JobRow[];
  totalCount: number;
  loadError?: string;
};

type MessageDialogState = {
  jobId: string;
  message: string;
} | null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function readArrayLength(value: unknown): number | null {
  return Array.isArray(value) ? value.length : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => readString(item))
    .filter((item): item is string => Boolean(item));
}

function parseTimeRange(value: string | null): TimeRange {
  return value === "7d" || value === "custom" ? value : "24h";
}

function parseJobType(value: string | null): JobTypeFilter {
  return value === "inventory" ||
    value === "product" ||
    value === "webhook" ||
    value === "reconcile"
    ? value
    : "all";
}

function parseStatus(value: string | null): StatusFilter {
  return value === "pending" || value === "success" || value === "failed"
    ? value
    : "all";
}

function parseDateTimeValue(value: string | null): Date | null {
  if (!value?.trim()) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function formatDateInputValue(value: Date | null): string {
  if (!value) return "";
  const local = new Date(value.getTime() - value.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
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

function formatJobType(jobType: string): string {
  switch (jobType) {
    case "INVENTORY_PUSH":
      return "Inventory sync";
    case "PRODUCT_PUSH":
      return "Product sync";
    case "WEBHOOK_FORWARD":
      return "Webhook forward";
    case "RECONCILE":
      return "Reconcile";
    default:
      return jobType;
  }
}

function formatStatus(status: string): string {
  switch (status) {
    case "PENDING":
      return "Pending";
    case "SUCCESS":
      return "Success";
    case "FAILED":
      return "Failed";
    default:
      return status;
  }
}

function getJobTypeFilter(jobType: JobTypeFilter) {
  switch (jobType) {
    case "inventory":
      return "INVENTORY_PUSH";
    case "product":
      return "PRODUCT_PUSH";
    case "webhook":
      return "WEBHOOK_FORWARD";
    case "reconcile":
      return "RECONCILE";
    default:
      return undefined;
  }
}

function getStatusFilter(status: StatusFilter) {
  switch (status) {
    case "pending":
      return "PENDING";
    case "success":
      return "SUCCESS";
    case "failed":
      return "FAILED";
    default:
      return undefined;
  }
}

function formatCompactList(values: string[], maxItems = 3): string {
  if (values.length <= maxItems) return values.join(", ");
  return `${values.slice(0, maxItems).join(", ")} +${values.length - maxItems} more`;
}

function getRouteLabel(
  payload: Prisma.JsonValue | null,
  summary: Prisma.JsonValue | null,
): string {
  const summaryWarehouse = isRecord(summary) ? readString(summary.locationCode) : null;
  if (summaryWarehouse) return summaryWarehouse;

  const summaryVendors = isRecord(summary) ? readStringArray(summary.vendors) : [];
  if (summaryVendors.length === 1) return summaryVendors[0]!;
  if (summaryVendors.length > 1) return `${summaryVendors.length} vendors`;

  const payloadFilters =
    isRecord(payload) && isRecord(payload.filters) ? payload.filters : null;
  const payloadVendor = readString(payloadFilters?.vendor);
  if (payloadVendor) return payloadVendor;

  const payloadWarehouse = isRecord(payload) ? readString(payload.locationCode) : null;
  return payloadWarehouse ?? "-";
}

function getSkuCount(
  payload: Prisma.JsonValue | null,
  summary: Prisma.JsonValue | null,
): number | null {
  if (isRecord(payload)) {
    const itemsCount = readArrayLength(payload.items);
    if (itemsCount !== null) return itemsCount;

    const variantsCount = readArrayLength(payload.variants);
    if (variantsCount !== null) return variantsCount;

    const skuListCount = readArrayLength(payload.skuList);
    if (skuListCount !== null) return skuListCount;
  }

  if (isRecord(summary)) {
    const upsertedSkusCount = readArrayLength(summary.upsertedSkus);
    if (upsertedSkusCount !== null) return upsertedSkusCount;

    const syncedCount = summary.syncedCount;
    if (typeof syncedCount === "number") return syncedCount;

    const fetchedCount = readNumber(summary.fetchedCount);
    if (fetchedCount !== null) return fetchedCount;
  }

  if (isRecord(payload)) {
    const fetchedCount = readNumber(payload.fetchedCount);
    if (fetchedCount !== null) return fetchedCount;
  }

  return null;
}

function getMessage(
  errorMessage: string | null,
  payload: Prisma.JsonValue | null,
  summary: Prisma.JsonValue | null,
): string {
  const parts: string[] = [];

  if (errorMessage?.trim()) {
    parts.push(errorMessage.trim());
  }

  if (isRecord(summary)) {
    const fetchedCount = readNumber(summary.fetchedCount);
    const syncedCount = readNumber(summary.syncedCount);
    if (fetchedCount !== null || syncedCount !== null) {
      parts.push(
        [
          fetchedCount !== null ? `Fetched ${fetchedCount}` : null,
          syncedCount !== null ? `Synced ${syncedCount}` : null,
        ]
          .filter((item): item is string => Boolean(item))
          .join(", "),
      );
    }

    const missingVendors = readStringArray(summary.missingVendors);
    if (missingVendors.length > 0) {
      parts.push(`Missing vendors: ${formatCompactList(missingVendors)}`);
    }

    const missingSkus = readArrayLength(summary.missingSkus);
    if (missingSkus) {
      parts.push(`Missing SKU mappings: ${missingSkus}`);
    }

    const skippedAutoSyncProducts = readStringArray(summary.skippedAutoSyncProducts);
    if (skippedAutoSyncProducts.length > 0) {
      parts.push(`Skipped by Auto Sync: ${formatCompactList(skippedAutoSyncProducts)}`);
    }

    const skippedAutoSyncSkus = readStringArray(summary.skippedAutoSyncSkus);
    if (skippedAutoSyncSkus.length > 0) {
      parts.push(`Skipped SKU Auto Sync: ${formatCompactList(skippedAutoSyncSkus)}`);
    }

    const skippedLocations = readArrayLength(summary.skippedLocations);
    if (skippedLocations) {
      parts.push(`Skipped locations: ${skippedLocations}`);
    }

    const acceptedAt = readString(summary.acceptedAt);
    if (acceptedAt) {
      parts.push(`Accepted at ${formatDateTime(acceptedAt)}`);
    }
  }

  if (isRecord(payload)) {
    const mode = readString(payload.mode);
    if (mode) {
      parts.push(`Mode: ${mode}`);
    }
  }

  return parts.length > 0 ? parts.join(" | ") : "-";
}

function shouldShowFullMessage(message: string): boolean {
  return message.length > 140;
}

function getMessagePreview(message: string): string {
  if (!shouldShowFullMessage(message)) return message;
  return `${message.slice(0, 140).trimEnd()}...`;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    const { session } = await authenticate.admin(request);
    const url = new URL(request.url);
    const jobId = url.searchParams.get("jobId")?.trim() ?? "";
    const timeRange = parseTimeRange(url.searchParams.get("timeRange"));
    const jobType = parseJobType(url.searchParams.get("jobType"));
    const status = parseStatus(url.searchParams.get("status"));
    const startAtInput = url.searchParams.get("startAt") ?? "";
    const endAtInput = url.searchParams.get("endAt") ?? "";

    const now = new Date();
    let startAt = timeRange === "24h" ? new Date(now.getTime() - 24 * 60 * 60 * 1000) : null;
    let endAt = null as Date | null;
    let loadError: string | undefined;

    if (timeRange === "7d") {
      startAt = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    }

    if (timeRange === "custom") {
      startAt = parseDateTimeValue(startAtInput);
      endAt = parseDateTimeValue(endAtInput);

      if (startAtInput && !startAt) {
        loadError = "Custom start date is invalid.";
      } else if (endAtInput && !endAt) {
        loadError = "Custom end date is invalid.";
      } else if (startAt && endAt && startAt > endAt) {
        loadError = "Custom start date must be earlier than end date.";
      }
    }

    const where: Prisma.SyncJobWhereInput = {
      shop: session.shop,
      ...(jobId ? { id: jobId } : {}),
      ...(getJobTypeFilter(jobType) ? { jobType: getJobTypeFilter(jobType) } : {}),
      ...(getStatusFilter(status) ? { status: getStatusFilter(status) } : {}),
      ...((startAt || endAt)
        ? {
            startedAt: {
              ...(startAt ? { gte: startAt } : {}),
              ...(endAt ? { lte: endAt } : {}),
            },
          }
        : {}),
    };

    const [jobs, totalCount] = loadError
      ? [[], 0]
      : await Promise.all([
          db.syncJob.findMany({
            where,
            orderBy: { startedAt: "desc" },
            take: 100,
          }),
          db.syncJob.count({ where }),
        ]);

    return {
      filters: {
        jobId,
        timeRange,
        jobType,
        status,
        startAt: formatDateInputValue(startAt),
        endAt: formatDateInputValue(endAt),
      },
      rows: jobs.map((job) => ({
        id: job.id,
        startedAt: job.startedAt.toISOString(),
        finishedAt: job.finishedAt?.toISOString() ?? null,
        jobType: formatJobType(job.jobType),
        status: formatStatus(job.status),
        trigger: job.trigger,
        warehouse: getRouteLabel(job.payload, job.summary),
        skuCount: getSkuCount(job.payload, job.summary),
        message: getMessage(job.errorMessage, job.payload, job.summary),
      })),
      totalCount,
      ...(loadError ? { loadError } : {}),
    } satisfies LoaderData;
  } catch (error) {
    return {
      filters: {
        jobId: "",
        timeRange: "24h",
        jobType: "all",
        status: "all",
        startAt: "",
        endAt: "",
      },
      rows: [],
      totalCount: 0,
      loadError: error instanceof Error ? error.message : "Failed to load sync logs.",
    } satisfies LoaderData;
  }
};

export default function SyncLogsPage() {
  const loaderData = useLoaderData<typeof loader>();
  const navigation = useNavigation();
  const [filters, setFilters] = useState<FilterValues>(loaderData.filters);
  const [messageDialog, setMessageDialog] = useState<MessageDialogState>(null);

  useEffect(() => {
    setFilters(loaderData.filters);
  }, [loaderData.filters]);

  const isSubmitting = navigation.state !== "idle";
  const showCustomRange = filters.timeRange === "custom";

  return (
    <s-page heading="Sync Logs / Jobs">
      <s-section heading="Filters">
        <Form method="get">
          <s-stack direction="block" gap="base">
            <s-stack direction="inline" gap="base">
              <s-text-field
                label="Job ID"
                name="jobId"
                value={filters.jobId}
                placeholder="cuid or job id"
                onChange={(event) => {
                  const jobId = event.currentTarget.value;
                  setFilters((current) => ({
                    ...current,
                    jobId,
                  }));
                }}
              ></s-text-field>
              <s-select
                label="Time range"
                name="timeRange"
                value={filters.timeRange}
                onChange={(event) => {
                  const timeRange = event.currentTarget.value as TimeRange;
                  setFilters((current) => ({
                    ...current,
                    timeRange,
                    ...(timeRange === "custom" ? {} : { startAt: "", endAt: "" }),
                  }));
                }}
              >
                <s-option value="24h">Last 24 hours</s-option>
                <s-option value="7d">Last 7 days</s-option>
                <s-option value="custom">Custom</s-option>
              </s-select>
              <s-select
                label="Type"
                name="jobType"
                value={filters.jobType}
                onChange={(event) => {
                  const jobType = event.currentTarget.value as JobTypeFilter;
                  setFilters((current) => ({
                    ...current,
                    jobType,
                  }));
                }}
              >
                <s-option value="all">All</s-option>
                <s-option value="inventory">Inventory sync</s-option>
                <s-option value="product">Product sync</s-option>
                <s-option value="webhook">Webhook forward</s-option>
                <s-option value="reconcile">Reconcile</s-option>
              </s-select>
              <s-select
                label="Status"
                name="status"
                value={filters.status}
                onChange={(event) => {
                  const status = event.currentTarget.value as StatusFilter;
                  setFilters((current) => ({
                    ...current,
                    status,
                  }));
                }}
              >
                <s-option value="all">All</s-option>
                <s-option value="pending">Pending</s-option>
                <s-option value="success">Success</s-option>
                <s-option value="failed">Failed</s-option>
              </s-select>
            </s-stack>

            {showCustomRange ? (
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
                  gap: "12px",
                }}
              >
                <label style={{ display: "grid", gap: "6px" }}>
                  <span>Start date</span>
                  <input
                    type="datetime-local"
                    name="startAt"
                    value={filters.startAt}
                    onChange={(event) => {
                      const startAt = event.currentTarget.value;
                      setFilters((current) => ({
                        ...current,
                        startAt,
                      }));
                    }}
                  />
                </label>
                <label style={{ display: "grid", gap: "6px" }}>
                  <span>End date</span>
                  <input
                    type="datetime-local"
                    name="endAt"
                    value={filters.endAt}
                    onChange={(event) => {
                      const endAt = event.currentTarget.value;
                      setFilters((current) => ({
                        ...current,
                        endAt,
                      }));
                    }}
                  />
                </label>
              </div>
            ) : null}

            <s-stack direction="inline" gap="base">
              <s-button type="submit" variant="primary" loading={isSubmitting}>
                Apply Filters
              </s-button>
              <s-button href="/app/logs" disabled={isSubmitting}>
                Reset
              </s-button>
            </s-stack>
          </s-stack>
        </Form>
      </s-section>

      {loaderData.loadError ? (
        <s-section heading="Status">
          <s-paragraph>{loaderData.loadError}</s-paragraph>
        </s-section>
      ) : null}

      <s-section heading={`Job List (${loaderData.totalCount})`}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th align="left">Time</th>
              <th align="left">Type</th>
              <th align="left">Status</th>
              <th align="left">Trigger</th>
              <th align="left">Vendor / Warehouse</th>
              <th align="left">Rows</th>
              <th align="left">Message</th>
              <th align="left">Job ID</th>
            </tr>
          </thead>
          <tbody>
            {loaderData.rows.length ? (
              loaderData.rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <div>{formatDateTime(row.startedAt)}</div>
                    <div style={{ color: "#6d7175", fontSize: "12px" }}>
                      {row.finishedAt ? `Finished ${formatDateTime(row.finishedAt)}` : "Still running"}
                    </div>
                  </td>
                  <td>{row.jobType}</td>
                  <td>{row.status}</td>
                  <td>{row.trigger}</td>
                  <td>{row.warehouse}</td>
                  <td>{row.skuCount ?? "-"}</td>
                  <td>
                    <div
                      style={{
                        maxWidth: "420px",
                        display: "grid",
                        gap: "6px",
                        lineHeight: 1.5,
                      }}
                    >
                      <span
                        title={row.message}
                        style={{
                          color: "#202223",
                          whiteSpace: "normal",
                          wordBreak: "break-word",
                        }}
                      >
                        {getMessagePreview(row.message)}
                      </span>
                      {shouldShowFullMessage(row.message) ? (
                        <div>
                          <button
                            type="button"
                            onClick={() =>
                              setMessageDialog({
                                jobId: row.id,
                                message: row.message,
                              })
                            }
                            style={{
                              border: 0,
                              padding: 0,
                              background: "transparent",
                              color: "#005bd3",
                              cursor: "pointer",
                              fontSize: "12px",
                              fontWeight: 600,
                            }}
                          >
                            More
                          </button>
                        </div>
                      ) : null}
                    </div>
                  </td>
                  <td>
                    <code>{row.id}</code>
                  </td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={8}>No jobs found for the selected filters.</td>
              </tr>
            )}
          </tbody>
        </table>
      </s-section>

      {messageDialog ? (
        <div
          onClick={() => setMessageDialog(null)}
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0, 0, 0, 0.48)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "24px",
            zIndex: 1100,
          }}
        >
          <div
            onClick={(event) => event.stopPropagation()}
            style={{
              width: "min(720px, 100%)",
              maxHeight: "80vh",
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
                marginBottom: "16px",
              }}
            >
              <div>
                <h2 style={{ margin: 0, fontSize: "20px" }}>Job Message</h2>
                <p style={{ margin: "8px 0 0", color: "#6d7175", fontSize: "12px" }}>
                  <code>{messageDialog.jobId}</code>
                </p>
              </div>
              <s-button onClick={() => setMessageDialog(null)}>Close</s-button>
            </div>
            <pre
              style={{
                margin: 0,
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                lineHeight: 1.6,
                fontFamily: "inherit",
                color: "#202223",
              }}
            >
              {messageDialog.message}
            </pre>
          </div>
        </div>
      ) : null}
    </s-page>
  );
}
