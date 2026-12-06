import { disponiblesSoloRa } from "../../../../lib/catalogo/reservas-solo-ra.mjs";
import { rpcCarrito, sesionOriginal } from "../../../../lib/catalogo/sesion-carrito-servidor.mjs";

export const dynamic = "force-dynamic";

const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const responder = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store, max-age=0" },
});

export async function GET(request) {
  try {
    const tienda = new URL(request.url).searchParams.get("tienda_id");
    if (!uuid.test(tienda)) return responder({ ok: false, error: "Tienda inválida." }, 400);
    const filas = await disponiblesSoloRa(tienda);
    return responder({ ok: true, ids: filas.map(fila => Number(fila.producto_id)) });
  } catch {
    return responder({ ok: false, error: "No se pudo consultar la disponibilidad." }, 503);
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const { tienda_id: tienda, sesion_id: sesion, producto_id: producto, cantidad, cantidad_anterior: anterior } = body || {};
    const esCantidad = valor => Number.isSafeInteger(valor) && valor >= 0 && valor <= 99;
    if (!uuid.test(tienda) || typeof sesion !== "string" || !/^[\w-]{16,200}$/.test(sesion) ||
        !Number.isSafeInteger(producto) || producto <= 0 || !esCantidad(cantidad) ||
        (anterior !== undefined && !esCantidad(anterior))) {
      return responder({ ok: false, error: "Datos de reserva inválidos." }, 400);
    }

    // Una pestaña abierta antes del despliegue todavía envía cantidades absolutas.
    let esperada = anterior;
    if (esperada === undefined) {
      const vigentes = await rpcCarrito("ra_solo_ra_mis_reservas", {
        p_tienda_id: tienda, p_sesion_id: await sesionOriginal(tienda, sesion),
      });
      esperada = Number(vigentes.find(fila => Number(fila.producto_id) === producto)?.cantidad || 0);
      if (!esperada && cantidad > 1) {
        return responder({ ok: false, codigo: "RESERVA_CAMBIO", cantidad: 0, expires_at: null,
          error: "Actualiza el carrito antes de cambiar la cantidad." }, 409);
      }
    }
    const resultado = await rpcCarrito("ra_solo_ra_ajustar", {
      p_tienda_id: tienda, p_sesion_id: sesion, p_producto_id: producto,
      p_cantidad: cantidad, p_cantidad_anterior: esperada,
    });
    return responder({ ...resultado, expires_at: resultado.expira_en ?? null }, resultado.ok ? 200 : 409);
  } catch (error) {
    if (error.message === "CART_MOVED" || error.message === "CART_CLOSED") {
      return responder({ ok: false, codigo: error.message, error: "Este carrito ya cambió. Actualiza la página." }, 409);
    }
    return responder({ ok: false, error: "No se pudo comprobar la reserva. Intenta nuevamente." }, 503);
  }
}
