import { fetchSupabasePaginado } from "../supabasePagination.js";

export const esMayoristaPrincipal = tienda =>
  tienda?.slug === "mayoristas-ra" && tienda.tipo_tienda === "RA";

export async function disponiblesSoloRa(tiendaId) {
  const url = new URL("/rest/v1/rpc/ra_solo_ra_disponibles", process.env.NEXT_PUBLIC_SUPABASE_URL);
  url.searchParams.set("p_tienda_id", tiendaId);
  url.searchParams.set("disponible", "gt.0");
  url.searchParams.set("order", "producto_id.asc");
  const key = process.env.SUPABASE_SECRET_KEY;
  const respuesta = await fetchSupabasePaginado(url, {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Prefer: "count=exact" },
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (!respuesta.ok) throw new Error("No se pudo comprobar la disponibilidad.");
  return respuesta.json();
}
