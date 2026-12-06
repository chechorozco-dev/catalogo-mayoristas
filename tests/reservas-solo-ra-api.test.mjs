import assert from "node:assert/strict";
import test from "node:test";
import { GET, POST } from "../app/api/solo-ra/reservas/route.js";

const tienda = "00000000-0000-4000-a000-000000000001";
const sesion = "rcl_00000000-0000-4000-a000-000000000002";

async function conServidor(t, responder, ejecutar) {
  t.mock.method(globalThis, "fetch", responder);
  const key = process.env.SUPABASE_SECRET_KEY;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.SUPABASE_SECRET_KEY = "prueba";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://prueba.invalid";
  try { await ejecutar(); }
  finally {
    if (key === undefined) delete process.env.SUPABASE_SECRET_KEY; else process.env.SUPABASE_SECRET_KEY = key;
    if (url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  }
}

test("el inventario público recupera todas las páginas de unidades libres sin cachear", async t => {
  await conServidor(t, async (input, init) => {
    const url = new URL(input);
    assert.equal(url.searchParams.get("disponible"), "gt.0");
    assert.equal(url.searchParams.get("p_tienda_id"), tienda);
    assert.equal(init.cache, "no-store");
    const indice = Number(url.searchParams.get("offset"));
    return Response.json([{ producto_id: 10 + indice, disponible: 1 }],
      { headers: { "content-range": `${indice}-${indice}/2` } });
  }, async () => {
    const respuesta = await GET(new Request("https://prueba.invalid/api/solo-ra/reservas?tienda_id=" + tienda));
    assert.deepEqual(await respuesta.json(), { ok: true, ids: [10, 11] });
  });
});

test("editar una reserva vencida comunica el cambio sin crear otra a nombre del cliente", async t => {
  await conServidor(t, async (url, init) => {
    assert.ok(url.endsWith("/ra_solo_ra_ajustar"));
    assert.deepEqual(JSON.parse(init.body), { p_tienda_id: tienda, p_sesion_id: sesion,
      p_producto_id: 10, p_cantidad: 2, p_cantidad_anterior: 1 });
    return Response.json({ ok: false, codigo: "RESERVA_CAMBIO", cantidad: 0, expira_en: null });
  }, async () => {
    const respuesta = await POST({ json: async () =>
      ({ tienda_id: tienda, sesion_id: sesion, producto_id: 10, cantidad: 2, cantidad_anterior: 1 }) });
    assert.equal(respuesta.status, 409);
    assert.deepEqual(await respuesta.json(), {
      ok: false, codigo: "RESERVA_CAMBIO", cantidad: 0, expira_en: null, expires_at: null,
    });
  });
});
