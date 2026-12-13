import { NextResponse } from "next/server";
import { fetchSupabasePaginado } from "../../../lib/supabasePagination.js";
import { tieneTarifa } from "../../../lib/catalogo/ciudades.mjs";

export async function GET() {
  try {
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_SECRET_KEY;
    if (!supabaseUrl || !supabaseKey) {
      return NextResponse.json({ error: "Faltan las variables de entorno de Supabase." }, { status: 500 });
    }

    const url = new URL("/rest/v1/ciudades_envio", supabaseUrl);
    url.searchParams.set("select", "ciudad_id,ciudad_departamento,tiempo_estimado,costo_envio,activa,pago_en_casa,validar_recaudo_web");
    url.searchParams.set("ciudad_id", "neq.CIUDAD"); // Encabezado de la importación original.
    url.searchParams.set("order", "ciudad_departamento.asc,ciudad_id.asc");
    const respuesta = await fetchSupabasePaginado(url, {
      headers: { apikey: supabaseKey, Prefer: "count=exact" },
      cache: "no-store",
    }, { tamanoBloque: 1000 });

    if (!respuesta.ok) {
      return NextResponse.json({ error: "No se pudieron cargar las ciudades." }, { status: respuesta.status });
    }

    // Un destino pendiente permite consultar el flete, nunca ofrecer una tarifa antigua.
    const ciudades = (await respuesta.json()).map(ciudad => tieneTarifa(ciudad)
      ? ciudad
      : { ...ciudad, costo_envio: null, tiempo_estimado: null, pago_en_casa: null });
    return NextResponse.json({ ciudades }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Error en API ciudades-envio:", error);
    return NextResponse.json({ error: "Error interno cargando las ciudades." }, { status: 500 });
  }
}
