import { useEffect, useMemo, useRef, useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useFetcher, useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import db from "../db.server";
import { HttpError } from "../lib/api.server";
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
  loadError?: string;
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

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    const { session } = await authenticate.admin(request);
    const setting = await getConnectionSetting(session.shop);

    return {
      values: {
        erpBaseUrl: setting?.erpBaseUrl ?? "",
        erpTenantId: setting?.erpTenantId ?? "",
        webhookCallback: setting?.webhookCallback ?? "",
      },
      maskedClientId: setting?.erpClientId
        ? maskSensitiveValue(setting.erpClientId)
        : "",
      maskedClientSecret: setting?.erpClientSecret
        ? maskSensitiveValue(setting.erpClientSecret)
        : "",
      hasClientId: Boolean(setting?.erpClientId),
      hasClientSecret: Boolean(setting?.erpClientSecret),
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
      loadError: getConnectionSettingsErrorMessage(error),
    } satisfies LoaderData;
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    const { session } = await authenticate.admin(request);
    const shop = session.shop;
    const formData = await request.formData();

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
      throw new HttpError(
        400,
        "MISSING_CLIENT_SECRET",
        "Client Secret / Token is required.",
      );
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
      message: "ERP connection settings saved.",
    } satisfies ActionResult);
  } catch (error) {
    return Response.json(
      {
        ok: false,
        message: getConnectionSettingsErrorMessage(error),
      } satisfies ActionResult,
      {
        status: error instanceof HttpError ? error.status : 500,
      },
    );
  }
};

export default function ConnectionSettingsPage() {
  const loaderData = useLoaderData<typeof loader>();
  const fetcher = useFetcher<ActionResult>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();
  const lastHandledResultRef = useRef<ActionResult | null>(null);
  const [replaceClientId, setReplaceClientId] = useState(false);
  const [replaceClientSecret, setReplaceClientSecret] = useState(false);
  const [values, setValues] = useState<FormValues>({
    ...loaderData.values,
    erpClientId: "",
    erpClientSecret: "",
  });

  useEffect(() => {
    setValues({
      ...loaderData.values,
      erpClientId: "",
      erpClientSecret: "",
    });
    setReplaceClientId(false);
    setReplaceClientSecret(false);
  }, [loaderData]);

  useEffect(() => {
    if (!fetcher.data || fetcher.state !== "idle") return;
    if (lastHandledResultRef.current === fetcher.data) return;

    lastHandledResultRef.current = fetcher.data;

    if (fetcher.data.ok) {
      shopify.toast.show(fetcher.data.message);
      revalidator.revalidate();
      return;
    }

    shopify.toast.show(fetcher.data.message, { isError: true });
  }, [fetcher.data, fetcher.state, revalidator, shopify]);

  const isSaving = fetcher.state !== "idle";
  const isSaveDisabled = isSaving || Boolean(loaderData.loadError);
  const hasSavedClientId = loaderData.hasClientId && !replaceClientId;
  const hasSavedClientSecret = loaderData.hasClientSecret && !replaceClientSecret;
  const replaceSummary = useMemo(() => {
    const items = [];
    if (replaceClientId) items.push("Client ID / API Key");
    if (replaceClientSecret) items.push("Client Secret / Token");
    return items.join(" and ");
  }, [replaceClientId, replaceClientSecret]);

  const updateValue = (key: keyof FormValues, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  return (
    <fetcher.Form method="post">
      <input type="hidden" name="replaceClientId" value={String(replaceClientId)} />
      <input
        type="hidden"
        name="replaceClientSecret"
        value={String(replaceClientSecret)}
      />

      <s-page heading="ERP Connection">
        {loaderData.loadError ? (
          <s-section heading="Status">
            <s-paragraph>{loaderData.loadError}</s-paragraph>
          </s-section>
        ) : null}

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
              Saved authentication values are masked. Use Replace to overwrite an
              existing value.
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
                  loaderData.hasClientId
                    ? "Re-enter client id or key"
                    : "Enter client id or key"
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
                onChange={(event) =>
                  updateValue("erpClientSecret", event.currentTarget.value)
                }
              ></s-text-field>
            )}

            <s-text-field
              label="Webhook Callback URL"
              name="webhookCallback"
              value={values.webhookCallback}
              placeholder="https://your-app.com/api/erp/webhook"
              onChange={(event) =>
                updateValue("webhookCallback", event.currentTarget.value)
              }
            ></s-text-field>
          </s-stack>
        </s-section>

        <s-section heading="Actions">
          <s-stack direction="inline" gap="base">
            <s-button
              type="submit"
              variant="primary"
              loading={isSaving}
              disabled={isSaveDisabled}
            >
              Save
            </s-button>
            <s-button type="button" disabled>
              Test Connection
            </s-button>
          </s-stack>
          {replaceSummary ? (
            <s-paragraph>{`This save will replace ${replaceSummary}.`}</s-paragraph>
          ) : null}
        </s-section>

        <s-section slot="aside" heading="Implementation Notes">
          <s-unordered-list>
            <s-list-item>Store secrets securely on server-side only.</s-list-item>
            <s-list-item>Use a ping endpoint for connection validation.</s-list-item>
            <s-list-item>Mask sensitive fields in logs and job details.</s-list-item>
          </s-unordered-list>
        </s-section>
      </s-page>
    </fetcher.Form>
  );
}
