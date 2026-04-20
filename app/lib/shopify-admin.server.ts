import { HttpError } from "./api.server";
import { unauthenticated } from "../shopify.server";

type GraphQlEnvelope<T> = {
  data?: T;
  errors?: Array<{ message: string }>;
};

type GraphQlUserError = {
  field?: string[];
  message: string;
};

export async function getAdminClient(shop: string) {
  const context = await unauthenticated.admin(shop);
  if (!context?.admin) {
    throw new HttpError(
      401,
      "SHOP_NOT_INSTALLED",
      "Shop is not installed or token is unavailable",
    );
  }
  return context.admin;
}

export async function graphqlRequest<TData>(
  admin: Awaited<ReturnType<typeof getAdminClient>>,
  query: string,
  variables?: Record<string, unknown>,
): Promise<TData> {
  const response = await admin.graphql(query, { variables });
  const result = (await response.json()) as GraphQlEnvelope<TData>;
  if (result.errors?.length) {
    throw new HttpError(502, "SHOPIFY_GRAPHQL_ERROR", result.errors[0]!.message, {
      errors: result.errors,
    });
  }
  if (!result.data) {
    throw new HttpError(
      502,
      "SHOPIFY_EMPTY_RESPONSE",
      "Shopify GraphQL returned no data",
    );
  }
  return result.data;
}

export function throwOnUserErrors(userErrors?: GraphQlUserError[]) {
  if (userErrors?.length) {
    throw new HttpError(
      400,
      "SHOPIFY_USER_ERROR",
      userErrors[0]!.message,
      userErrors,
    );
  }
}
