import { createHmac, timingSafeEqual } from "node:crypto";

const DEFAULT_ERROR = "INTERNAL_ERROR";

export type ApiSuccess<T> = {
  ok: true;
  data: T;
};

export type ApiFailure = {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
};

export class HttpError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function ok<T>(data: T, status = 200): Response {
  return Response.json({ ok: true, data } satisfies ApiSuccess<T>, { status });
}

export function fail(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Response {
  return Response.json(
    { ok: false, error: { code, message, details } } satisfies ApiFailure,
    { status },
  );
}

export function toFailureResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return fail(error.status, error.code, error.message, error.details);
  }
  console.error(error);
  return fail(500, DEFAULT_ERROR, "Unexpected server error");
}

export async function readJson<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
}

export async function readAuthedJson<T>(request: Request): Promise<T> {
  const rawBody = await request.text();
  requireErpAuth(request, rawBody);
  try {
    return JSON.parse(rawBody) as T;
  } catch {
    throw new HttpError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
}

export function requireShopDomain(request: Request): string {
  const shop = request.headers.get("x-shop-domain")?.trim();
  if (!shop) {
    throw new HttpError(
      400,
      "MISSING_SHOP_DOMAIN",
      "Missing x-shop-domain header",
    );
  }
  return shop;
}

function safeCompare(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function requireErpAuth(request: Request, rawBody?: string): void {
  const configuredApiKey = process.env.ERP_API_KEY?.trim();
  const configuredSharedSecret = process.env.ERP_HMAC_SECRET?.trim();

  if (!configuredApiKey && !configuredSharedSecret) return;

  if (configuredApiKey) {
    const incomingApiKey = request.headers.get("x-erp-api-key")?.trim();
    if (!incomingApiKey || !safeCompare(incomingApiKey, configuredApiKey)) {
      throw new HttpError(401, "UNAUTHORIZED", "Invalid ERP API key");
    }
  }

  if (configuredSharedSecret) {
    if (!rawBody) {
      throw new HttpError(400, "MISSING_SIGNATURE_BODY", "Body is required for signature verification");
    }
    const incomingSignature = request.headers.get("x-erp-signature")?.trim();
    if (!incomingSignature) {
      throw new HttpError(401, "UNAUTHORIZED", "Missing ERP signature");
    }
    const digest = createHmac("sha256", configuredSharedSecret)
      .update(rawBody)
      .digest("hex");
    if (!safeCompare(incomingSignature, digest)) {
      throw new HttpError(401, "UNAUTHORIZED", "Invalid ERP signature");
    }
  }
}
