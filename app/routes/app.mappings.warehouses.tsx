import { useEffect, useMemo, useState } from "react";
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
  loadError?: string;
};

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
    const response = await admin.graphql(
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
    );
    const json = (await response.json()) as LocationsQueryResponse;
    if (json.errors?.length) {
      throw new HttpError(
        500,
        "SHOPIFY_LOCATIONS_QUERY_FAILED",
        json.errors.map((item) => item.message).join("; "),
      );
    }

    const locations = json.data?.locations.nodes ?? [];
    const existingMappings = await db.warehouseLocationMap.findMany({
      where: { shop },
    });
    const mappingByLocationId = new Map(
      existingMappings.map((item) => [item.shopifyLocationId, item]),
    );

    const rows: MappingRow[] = locations.map((location) => {
      const existing = mappingByLocationId.get(location.id);
      return {
        shopifyLocationId: location.id,
        shopifyName: location.name,
        erpWarehouseCode: existing?.erpWarehouseCode ?? "",
        enabled: Boolean(existing),
      };
    });

    return { rows } satisfies LoaderData;
  } catch (error) {
    return {
      rows: [],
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
  const { rows: initialRows, loadError } = useLoaderData<typeof loader>();
  const [rows, setRows] = useState<MappingRow[]>(initialRows);
  const fetcher = useFetcher<ActionResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();

  useEffect(() => {
    setRows(initialRows);
  }, [initialRows]);

  useEffect(() => {
    if (!fetcher.data) return;
    if (fetcher.data.ok) {
      shopify.toast.show(`Saved ${fetcher.data.savedCount} warehouse mappings`);
      revalidator.revalidate();
      return;
    }
    shopify.toast.show(fetcher.data.message, { isError: true });
  }, [fetcher.data, revalidator, shopify]);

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
                    onChange={(event) =>
                      updateRow(index, {
                        erpWarehouseCode: event.currentTarget.value,
                      })
                    }
                    disabled={!row.enabled}
                    placeholder="store"
                  ></s-text-field>
                </td>
                <td>
                  <s-switch
                    label={`Enable ${row.shopifyName}`}
                    label-accessibility-visibility="exclusive"
                    checked={row.enabled}
                    onChange={(event) =>
                      updateRow(index, { enabled: event.currentTarget.checked })
                    }
                  ></s-switch>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </s-section>

      <s-section heading="Actions">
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
