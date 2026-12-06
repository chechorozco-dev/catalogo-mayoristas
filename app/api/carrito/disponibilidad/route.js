import { consultarDisponibilidadCarrito } from "../../../../lib/catalogo/consultar-carrito.mjs";

import { identidadItemCarrito } from "../../../../lib/catalogo/carrito-disponibilidad.mjs";
import { esMayoristaPrincipal } from "../../../../lib/catalogo/reservas-solo-ra.mjs";
import { rpcCarrito, sesionOriginal } from "../../../../lib/catalogo/sesion-carrito-servidor.mjs";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(request) {
  try {
    const body = await request.json();
    const tiendaId = String(body?.tienda_id || "");
    if (!/^[a-f0-9-]{36}$/i.test(tiendaId) || !Array.isArray(body?.productos) || body.productos.length > 500) {
      return Response.json({ ok: false, error: "Carrito inválido." }, { status: 400, headers });
    }
    const sesion = body.sesion_id;
    if (sesion != null && (typeof sesion !== "string" || !/^[\w-]{16,200}$/.test(sesion))) {
      return Response.json({ ok: false, error: "Sesión inválida." }, { status: 400, headers });
    }
    const key = process.env.SUPABASE_SECRET_KEY;
    const respuesta = await fetch(process.env.NEXT_PUBLIC_SUPABASE_URL +
      "/rest/v1/tiendas?select=id,negocio_id,tipo_tienda,slug,creado_en,activa&id=eq." +
      encodeURIComponent(tiendaId) + "&limit=1", {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      cache: "no-store", signal: AbortSignal.timeout(10000),
    });
    if (!respuesta.ok) throw new Error("No pudimos comprobar la tienda.");
    const tienda = (await respuesta.json())?.[0];
    if (!tienda?.activa || !tienda.negocio_id) {
      return Response.json({ ok: false, error: "La tienda no está disponible." }, { status: 404, headers });
    }
    const { retirados, disponibles } = await consultarDisponibilidadCarrito(tienda, body.productos);
    if (!sesion || !esMayoristaPrincipal(tienda)) {
      return Response.json({ ok: true, retirados }, { headers });
    }
    const exclusivas = disponibles.filter(fila => fila.producto.solo_ra === true);
    const ids = new Set(exclusivas.map(fila => Number(fila.producto.id)));
    let reservas = [];
    if (ids.size) {
      const filas = await rpcCarrito("ra_solo_ra_mis_reservas", {
        p_tienda_id: tiendaId, p_sesion_id: await sesionOriginal(tiendaId, sesion),
      });
      reservas = filas.filter(fila => ids.has(Number(fila.producto_id))).map(fila => ({
        producto_id: Number(fila.producto_id), cantidad: fila.cantidad, expires_at: fila.expira_en,
      }));
      const reservados = new Set(reservas.map(fila => fila.producto_id));
      for (const { item, producto } of exclusivas) {
        if (!reservados.has(Number(producto.id))) retirados.push(identidadItemCarrito(item));
      }
    }
    return Response.json({ ok: true, retirados, reservas }, { headers });
  } catch (error) {
    if (error.message === "CART_MOVED" || error.message === "CART_CLOSED") {
      return Response.json({ ok: false, codigo: error.message }, { status: 409, headers });
    }
    return Response.json({ ok: false, error: "No pudimos comprobar el carrito. Tus productos siguen guardados." },
      { status: 503, headers });
  }
}
