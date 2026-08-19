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

type InventoryQuantityInput = {
  inventoryItemId: string;
  locationId: string;
  quantity: number;
};

type GraphQlTopLevelError = {
  message?: string;
  extensions?: {
    code?: string;
    documentation?: string;
    requiredAccess?: string;
  };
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
  try {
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
  } catch (error) {
    const graphqlError = error as {
      message?: string;
      body?: {
        errors?: {
          graphQLErrors?: Array<{ message?: string }>;
          message?: string;
        };
      };
      response?: {
        errors?: {
          graphQLErrors?: Array<{ message?: string }>;
          message?: string;
        };
      };
    };

    const graphQLErrors =
      graphqlError.body?.errors?.graphQLErrors ??
      graphqlError.response?.errors?.graphQLErrors ??
      [];
    const firstGraphQLError = graphQLErrors.find(Boolean) as GraphQlTopLevelError | undefined;
    const graphQLMessage =
      firstGraphQLError?.message ??
      graphqlError.body?.errors?.message ??
      graphqlError.response?.errors?.message ??
      graphqlError.message;

    if (graphQLMessage) {
      const isAccessDenied = firstGraphQLError?.extensions?.code === "ACCESS_DENIED";
      throw new HttpError(
        isAccessDenied ? 403 : 502,
        isAccessDenied ? "SHOPIFY_ACCESS_DENIED" : "SHOPIFY_GRAPHQL_ERROR",
        isAccessDenied
          ? "Shopify denied the inventory update. Confirm the app has `write_inventory` scope and the current staff account can update inventory."
          : graphQLMessage,
        {
        graphQLErrors,
        },
      );
    }

    throw error;
  }
}

type InventorySetQuantitiesMutation = {
  inventorySetQuantities: {
    userErrors: GraphQlUserError[];
  };
};

type InventoryActivateMutation = {
  inventoryActivate: {
    inventoryLevel?: {
      id: string;
    } | null;
    userErrors: GraphQlUserError[];
  };
};

function aggregateInventoryQuantities(quantities: InventoryQuantityInput[]) {
  return Array.from(
    quantities.reduce((map, quantity) => {
      const key = `${quantity.inventoryItemId}::${quantity.locationId}`;
      const existing = map.get(key);

      if (existing) {
        existing.quantity += quantity.quantity;
        return map;
      }

      map.set(key, { ...quantity });
      return map;
    }, new Map<string, InventoryQuantityInput>()).values(),
  );
}

function hasInventoryNotStockedError(userErrors?: GraphQlUserError[]) {
  return Boolean(
    userErrors?.some((error) =>
      /inventory item is not stocked at the location/i.test(error.message),
    ),
  );
}

async function activateInventoryAtLocation(
  admin: Awaited<ReturnType<typeof getAdminClient>>,
  quantity: InventoryQuantityInput,
) {
  const data = await graphqlRequest<InventoryActivateMutation>(
    admin,
    `#graphql
    mutation inventoryActivate($inventoryItemId: ID!, $locationId: ID!, $available: Int) {
      inventoryActivate(
        inventoryItemId: $inventoryItemId
        locationId: $locationId
        available: $available
      ) {
        inventoryLevel {
          id
        }
        userErrors {
          field
          message
        }
      }
    }`,
    {
      inventoryItemId: quantity.inventoryItemId,
      locationId: quantity.locationId,
      available: quantity.quantity,
    },
  );

  throwOnUserErrors(data.inventoryActivate.userErrors);
}

export async function setInventoryQuantitiesWithActivationRetry(
  admin: Awaited<ReturnType<typeof getAdminClient>>,
  quantities: InventoryQuantityInput[],
) {
  const aggregatedQuantities = aggregateInventoryQuantities(quantities);
  const executeSet = () =>
    graphqlRequest<InventorySetQuantitiesMutation>(
      admin,
      `#graphql
      mutation inventorySet($input: InventorySetQuantitiesInput!) {
        inventorySetQuantities(input: $input) {
          userErrors {
            field
            message
          }
        }
      }`,
      {
        input: {
          name: "available",
          reason: "correction",
          ignoreCompareQuantity: true,
          quantities: aggregatedQuantities,
        },
      },
    );

  let data = await executeSet();
  if (hasInventoryNotStockedError(data.inventorySetQuantities.userErrors)) {
    for (const quantity of aggregatedQuantities) {
      await activateInventoryAtLocation(admin, quantity);
    }

    data = await executeSet();
  }

  throwOnUserErrors(data.inventorySetQuantities.userErrors);
  return data;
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
