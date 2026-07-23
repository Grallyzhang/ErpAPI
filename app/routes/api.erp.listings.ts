import type { LoaderFunctionArgs } from "react-router";
import { fetchErpListings } from "../lib/erp-listing.server";
import { HttpError, ok, toFailureResponse } from "../lib/api.server";
import { authenticate } from "../shopify.server";

function getSingleSearchParam(url: URL, key: string): string | undefined {
  const value = url.searchParams.get(key)?.trim();
  return value ? value : undefined;
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  try {
    if (request.method !== "GET") {
      throw new HttpError(405, "METHOD_NOT_ALLOWED", "Use GET");
    }

    const { session } = await authenticate.admin(request);
    const url = new URL(request.url);
    const data = await fetchErpListings(session.shop, {
      listingId: getSingleSearchParam(url, "listing_id"),
      itemId: getSingleSearchParam(url, "item_id"),
      vendor: getSingleSearchParam(url, "vendor"),
    });

    return ok({
      count: data.length,
      items: data,
    });
  } catch (error) {
    return toFailureResponse(error);
  }
};
