import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import db from "../db.server";
import { authenticate } from "../shopify.server";
import { HttpError } from "../lib/api.server";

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

type ActionResult =
  | {
      ok: true;
      savedCount: number;
    }
  | {
      ok: false;
      message: string;
    };

type LoaderData = {
  rows: MappingRow[];
  suggestedVendors: string[];
  loadError?: string;
};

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

function getLoaderErrorMessage(error: unknown): string {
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

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    const { admin, session } = await authenticate.admin(request);
    const shop = session.shop;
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
    const mappingByLocationId = new Map(
      existingMappings.map((item) => [item.shopifyLocationId, item]),
    );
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
      rows,
      suggestedVendors: Array.from(suggestedVendorSet),
    } satisfies LoaderData;
  } catch (error) {
    return {
      rows: [],
      suggestedVendors: ["Mooncool"],
      loadError: getLoaderErrorMessage(error),
    } satisfies LoaderData;
  }
};

function parseRows(raw: string): MappingRow[] {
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

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;
    const formData = await request.formData();
    const rawRows = formData.get("rows");
    if (typeof rawRows !== "string") {
      throw new HttpError(400, "MISSING_ROWS", "rows is required");
    }

    const rows = parseRows(rawRows);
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
      if (seenLocations.has(row.shopifyLocationId)) {
        duplicateLocations.add(row.shopifyLocationId);
      }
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

    return Response.json({ ok: true, savedCount: enabledRows.length } satisfies ActionResult);
  } catch (error) {
    const message =
      error instanceof HttpError ? error.message : "Failed to save warehouse mappings";
    return Response.json({ ok: false, message } satisfies ActionResult, {
      status: error instanceof HttpError ? error.status : 500,
    });
  }
};

export default function WarehouseMappingPage() {
  const { rows: initialRows, suggestedVendors, loadError } = useLoaderData<typeof loader>();
  const [rows, setRows] = useState<MappingRow[]>(initialRows);
  const fetcher = useFetcher<ActionResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const lastHandledResultRef = useRef<ActionResult | null>(null);

  useEffect(() => {
    setRows(initialRows);
  }, [initialRows]);

  useEffect(() => {
    if (!fetcher.data || fetcher.state !== "idle") return;
    if (lastHandledResultRef.current === fetcher.data) return;

    lastHandledResultRef.current = fetcher.data;

    if (fetcher.data.ok) {
      shopify.toast.show(`Saved ${fetcher.data.savedCount} warehouse mappings`);
      revalidator.revalidate();
      return;
    }
    shopify.toast.show(fetcher.data.message, { isError: true });
  }, [fetcher.data, fetcher.state, revalidator, shopify]);

  const rowsPayload = useMemo(() => JSON.stringify(rows), [rows]);
  const isSaving = fetcher.state !== "idle";
  const isSaveDisabled = isSaving || Boolean(loadError) || rows.length === 0;

  const updateRow = (index: number, patch: Partial<MappingRow>) => {
    setRows((prev) =>
      prev.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  };

  return (
    <s-page heading="Warehouse Mapping">
      <s-section heading="Purpose">
        <s-paragraph>
          Map Shopify locations to external warehouse codes from the ERP inventory API.
          The external code is the `vendor` value returned by the ERP endpoint.
        </s-paragraph>
        <s-paragraph>
          To add a mapping, enter the ERP `vendor` value for a Shopify location and save.
          For your current ERP response, this value is likely `Mooncool`. `Reload Locations`
          only refreshes Shopify locations and does not import ERP vendors automatically.
        </s-paragraph>
        <s-paragraph>
          Suggested vendors below come from existing mappings and recent ERP pull attempts.
          You can click one directly or type a custom value if ERP adds more vendors later.
        </s-paragraph>
      </s-section>

      {loadError ? (
        <s-section heading="Status">
          <s-paragraph>{loadError}</s-paragraph>
          <s-paragraph>
            The page stays available so you can retry after fixing the
            environment.
          </s-paragraph>
        </s-section>
      ) : null}

      <s-section heading="Mapping Table">
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead>
            <tr>
              <th align="left">Shopify Location</th>
              <th align="left">Location ID</th>
              <th align="left">External Warehouse Code (vendor)</th>
              <th align="left">Enable Sync</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.shopifyLocationId}>
                <td>{row.shopifyName}</td>
                <td>
                  <code>{row.shopifyLocationId}</code>
                </td>
                <td style={{ minWidth: 240 }}>
                  <s-text-field
                    label={`External warehouse code for ${row.shopifyName}`}
                    label-accessibility-visibility="exclusive"
                    value={row.erpWarehouseCode}
                    onChange={(event) => {
                      const erpWarehouseCode = event.currentTarget.value;
                      const hasCode = erpWarehouseCode.trim().length > 0;
                      updateRow(index, {
                        erpWarehouseCode,
                        enabled: hasCode ? true : row.enabled,
                      });
                    }}
                    placeholder="e.g. Mooncool"
                  ></s-text-field>
                  {suggestedVendors.length > 0 ? (
                    <div
                      style={{
                        display: "flex",
                        gap: "8px",
                        flexWrap: "wrap",
                        marginTop: "8px",
                      }}
                    >
                      {suggestedVendors.map((vendor) => {
                        const isSelected = row.erpWarehouseCode.trim() === vendor;
                        return (
                          <button
                            key={`${row.shopifyLocationId}-${vendor}`}
                            type="button"
                            onClick={() =>
                              updateRow(index, {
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
                <td>
                  <s-switch
                    label={`Enable ${row.shopifyName}`}
                    label-accessibility-visibility="exclusive"
                    checked={row.enabled}
                    onChange={(event) =>
                      updateRow(index, {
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

      <s-section heading="Actions">
        <s-paragraph>
          Quick start: choose one Shopify location, enter `Mooncool` in External Warehouse
          Code, then click Save Mapping.
        </s-paragraph>
        <s-stack direction="inline" gap="base">
          <fetcher.Form method="post">
            <input type="hidden" name="rows" value={rowsPayload} />
            <s-button
              type="submit"
              variant="primary"
              loading={isSaving}
              disabled={isSaveDisabled}
            >
              Save Mapping
            </s-button>
          </fetcher.Form>
          <s-button onClick={() => revalidator.revalidate()} disabled={isSaving}>
            Reload Locations
          </s-button>
        </s-stack>
      </s-section>
    </s-page>
  );
}
