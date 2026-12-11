import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { registerHooks } from "node:module";
import { permiteContraentrega } from "../lib/catalogo/checkout.mjs";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") {
      return { url: "data:text/javascript,export const NextResponse=Response;export function after(){}", shortCircuit: true };
    }
    return next(specifier, context);
  },
});

test("la contraentrega está disponible desde 60.000 pesos de mercancía", () => {
  assert.equal(permiteContraentrega(35000), false);
  assert.equal(permiteContraentrega(59999), false);
  assert.equal(permiteContraentrega(60000), true);
  assert.equal(permiteContraentrega(60001), true);
});

test("los dos canales de compra a RA aplican el mínimo antes de registrar el pedido", async t => {
  const entorno = {
    NEXT_PUBLIC_SUPABASE_URL: "https://catalogo.test",
    SUPABASE_SECRET_KEY: "prueba",
    AUTH_SESSION_SECRET: "solo-para-pruebas",
    MAKE_PEDIDOS_WEBHOOK_URL: "https://receptor.test/pedidos-web",
  };
  for (const [nombre, valor] of Object.entries(entorno)) {
    const anterior = process.env[nombre];
    process.env[nombre] = valor;
    t.after(() => {
      if (anterior === undefined) delete process.env[nombre];
      else process.env[nombre] = anterior;
    });
  }
  const { POST: confirmar } = await import("../app/api/confirmar-pedido/route.js");
  const { POST: enviar } = await import("../app/api/pedidos/enviar/route.js");
  const negocioRA = "bde2b2d9-808f-4708-afa0-720f07f1f6df";
  const tiendaRA = { id: "2a6d7ead-6f80-4671-962a-8e8dbfa24dd4", slug: "mayoristas-ra", tipo_tienda: "RA", negocio_id: negocioRA, activa: true };
  const cliente = { id: 1, tienda_id: tiendaRA.id, activo: true, telefono: "3000000000" };
  const sesion = Buffer.from(JSON.stringify({ id: cliente.id })).toString("base64url");
  const firma = createHmac("sha256", entorno.AUTH_SESSION_SECRET).update(sesion).digest("base64url");
  const cookies = { get: () => ({ value: sesion + "." + firma }) };

  for (const canal of ["tienda", "portal"]) {
    const escenarios = [
      { precio: 59999, cantidad: 1, permitido: false },
      { precio: 30000, cantidad: 2, permitido: true },
      { precio: 35000, cantidad: 1, transferencia: true, permitido: true },
      { precio: 35000, cantidad: 1, precioAnterior: 60000, variante: true, permitido: false },
    ];
    if (canal === "portal") escenarios.push({ precio: 35000, cantidad: 1, otroNegocio: true, permitido: true });
    for (const { precio, cantidad, transferencia, permitido, otroNegocio, precioAnterior, variante } of escenarios) {
      const tienda = canal === "portal"
        ? { ...tiendaRA, tipo_tienda: "CLIENTE", slug: "tienda-cliente", negocio_id: otroNegocio ? "otro-negocio" : negocioRA }
        : tiendaRA;
      const subtotal = precio * cantidad;
      const pago = transferencia ? "TRANSFERENCIA" : canal === "portal" ? "PAGO EN CASA" : "CONTRA_ENTREGA";
      const detalle = otroNegocio ? " (otro negocio)" : precioAnterior ? " (precio anterior)" : "";
      await t.test(canal + " · " + pago + " · $" + subtotal + detalle, async caso => {
        const filas = {
          tiendas: [tienda],
          clientes_autorizados: [cliente],
          ra_web_integracion_controles: [{ activo: true, version: 1 }],
          ra_web_order_control: [{ mode: "direct", tienda_id: tienda.id, negocio_id: tienda.negocio_id }],
          ra_web_orders: [],
          productos: [{ id: 1, referencia: "RA1", nombre: "Pulsera", activo: true, costo: variante ? 60000 : precio, tiene_variantes: Boolean(variante) }],
          producto_variantes: variante ? [{ id: 2, producto_id: 1, referencia: "RA1-2", activo: true, costo: precio }] : [],
          tienda_productos: [],
        };
        const escrituras = [];
        caso.mock.method(globalThis, "fetch", async (url, init = {}) => {
          const ruta = new URL(url).pathname.split("/").pop();
          if (init.method === "POST") {
            escrituras.push(ruta);
            if (ruta === "ra_web_order_enqueue_cart") return Response.json({ id: 1, numero_pedido: "TEST1" });
            if (ruta === "pedidos-web" || ruta === "ra_webpush_events") return new Response("OK");
          }
          assert.ok(Object.hasOwn(filas, ruta), "Solicitud inesperada: " + ruta);
          const rows = filas[ruta];
          return Response.json(rows, { headers: { "content-range": rows.length ? "0-0/1" : "*/0" } });
        });
        const productos = [{ producto_id: 1, variante_id: variante ? 2 : null, cantidad, precio_unitario: precioAnterior ?? precio }];
        const valores = { subtotal_productos: subtotal, costo_envio_final: 15000, total_pedido: subtotal + 15000 };
        const body = canal === "portal" ? { forma_pago: pago, productos } : {
          tienda_id: tienda.id, sesion_id: "sesion-prueba", confirmacion_id: "pedido-prueba",
          cliente, pago: { forma_pago: pago }, valores, productos,
        };
        const post = canal === "portal" ? enviar : confirmar;
        const respuesta = await post({ cookies, json: async () => body });
        const resultado = await respuesta.json();
        assert.equal(resultado.ok, permitido);
        if (permitido) {
          assert.equal(respuesta.status, 200);
          assert.ok(escrituras.includes(canal === "portal" ? "pedidos-web" : "ra_web_order_enqueue_cart"));
          if (transferencia && canal === "portal") assert.equal(resultado.total_productos, 32900);
        } else {
          assert.equal(respuesta.status, 409);
          assert.equal(resultado.codigo, "PAGO_NO_DISPONIBLE");
          if (precioAnterior) {
            assert.deepEqual(resultado.precios, [{ producto_id: 1, variante_id: 2, precio }]);
          }
          assert.deepEqual(escrituras, []);
        }
      });
    }
  }
});
