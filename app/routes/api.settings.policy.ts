import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import db from "../db.server";
import {
  HttpError,
  ok,
  readAuthedJson,
  requireErpAuth,
  requireShopDomain,
  toFailureResponse,
} from "../lib/api.server";

type PolicyBody = {
  inventoryMode?: "realtime" | "hourly";
  fallbackIntervalMins?: number;
  manualRefreshEnabled?: boolean;
  realtimeEnabled?: boolean;
};

function toMode(value?: "realtime" | "hourly") {
  if (!value) return undefined;
  return value === "realtime" ? "REALTIME" : "HOURLY";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    if (request.method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET");
    }
    requireErpAuth(request);
    const shop = requireShopDomain(request);

    const policy = await db.syncPolicy.findUnique({ where: { shop } });
    return ok(
      policy ?? {
        shop,
        inventoryMode: "HOURLY",
        fallbackIntervalMins: 60,
        manualRefreshEnabled: true,
        realtimeEnabled: true,
      },
    );
  } catch (error) {
    return toFailureResponse(error);
  }
};

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    if (!["POST", "PUT", "PATCH"].includes(request.method)) {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use PUT/PATCH/POST");
    }
    const shop = requireShopDomain(request);
    const body = await readAuthedJson<PolicyBody>(request);

    const mode = toMode(body.inventoryMode);
    if (
      typeof body.fallbackIntervalMins === "number" &&
      body.fallbackIntervalMins < 5
    ) {
      throw new HttpError(
        400,
        "INVALID_INTERVAL",
        "fallbackIntervalMins must be >= 5",
      );
    }

    const policy = await db.syncPolicy.upsert({
      where: { shop },
      create: {
        shop,
        inventoryMode: mode ?? "HOURLY",
        fallbackIntervalMins: body.fallbackIntervalMins ?? 60,
        manualRefreshEnabled: body.manualRefreshEnabled ?? true,
        realtimeEnabled: body.realtimeEnabled ?? true,
      },
      update: {
        ...(mode ? { inventoryMode: mode } : {}),
        ...(typeof body.fallbackIntervalMins === "number"
          ? { fallbackIntervalMins: body.fallbackIntervalMins }
          : {}),
        ...(typeof body.manualRefreshEnabled === "boolean"
          ? { manualRefreshEnabled: body.manualRefreshEnabled }
          : {}),
        ...(typeof body.realtimeEnabled === "boolean"
          ? { realtimeEnabled: body.realtimeEnabled }
          : {}),
      },
    });

    return ok(policy);
  } catch (error) {
    return toFailureResponse(error);
  }
};
