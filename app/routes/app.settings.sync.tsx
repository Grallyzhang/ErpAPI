import { useEffect, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import db from "../db.server";
import { HttpError } from "../lib/api.server";
import { authenticate } from "../shopify.server";

type LoaderData = {
  syncMode: "event-driven" | "interval";
  intervalMinutes: string;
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

type FormValues = LoaderData & {
  enableDailyReconcile: boolean;
  conflictStrategy: "erp-wins" | "log-only";
  conflictThreshold: string;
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

function parseIntervalMinutes(value: FormDataEntryValue | null): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 5) {
    throw new HttpError(400, "INVALID_INTERVAL", "Interval minutes must be 5 or more.");
  }
  return parsed;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
  const policy = await db.syncPolicy.findUnique({
    where: { shop: session.shop },
  });

  return {
    syncMode: policy?.inventoryMode === "REALTIME" ? "event-driven" : "interval",
    intervalMinutes: String(policy?.fallbackIntervalMins ?? 60),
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
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const [values, setValues] = useState<FormValues>(() => getDefaultValues(loaderData));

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

  const isSaving = fetcher.state !== "idle";

  return (
    <fetcher.Form method="post">
      <s-page heading="Sync Settings">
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
      </s-page>
    </fetcher.Form>
  );
}
