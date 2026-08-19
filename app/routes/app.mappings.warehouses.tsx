import { redirect } from "react-router";
import type { Route } from "./+types/app.mappings.warehouses";

export async function loader({}: Route.LoaderArgs) {
  throw redirect("/app/settings/connection");
}

export async function action({}: Route.ActionArgs) {
  throw redirect("/app/settings/connection");
}

export default function WarehouseMappingRedirectPage() {
  return null;
}
