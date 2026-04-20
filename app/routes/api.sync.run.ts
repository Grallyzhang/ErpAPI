import type { ActionFunctionArgs } from "react-router";
import db from "../db.server";
import {
  HttpError,
  ok,
  readAuthedJson,
  requireShopDomain,
  toFailureResponse,
} from "../lib/api.server";

type SyncRunBody = {
  mode?: "realtime" | "hourly" | "full_reconcile";
  locationCode?: string;
  skuList?: string[];
};

const modeToJobType = {
  realtime: "WEBHOOK_FORWARD",
  hourly: "RECONCILE",
  full_reconcile: "RECONCILE",
} as const;

export const action = async ({ request }: ActionFunctionArgs) => {
  try {
    if (request.method !== "POST") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use POST");
    }

    const shop = requireShopDomain(request);
    const body = await readAuthedJson<SyncRunBody>(request);
    const mode = body.mode ?? "hourly";

    const syncJob = await db.syncJob.create({
      data: {
        shop,
        jobType: modeToJobType[mode],
        trigger: "MANUAL",
        payload: {
          mode,
          locationCode: body.locationCode,
          skuList: body.skuList ?? [],
        },
        status: "SUCCESS",
        summary: {
          startedBy: "manual_api",
          acceptedAt: new Date().toISOString(),
        },
        finishedAt: new Date(),
      },
    });

    await db.syncPolicy.upsert({
      where: { shop },
      update: {
        manualRefreshEnabled: true,
      },
      create: {
        shop,
        manualRefreshEnabled: true,
      },
    });

    return ok({
      jobId: syncJob.id,
      mode,
      accepted: true,
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
