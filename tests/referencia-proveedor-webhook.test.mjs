import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Ejecutar la ruta real y sus normalizadores sin arrancar Next ni llamar
// servicios externos. El diagnóstico diferido no forma parte de la escritura.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/server") {
      return {
        url: "data:text/javascript," + encodeURIComponent(
          "export const NextResponse = Response; export function after() {}"
        ),
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
const { POST } = await import("../app/api/automation/producto/route.js");

const negocioPrincipal = "00000000-0000-4000-a000-000000000001";
const negocioVillavo = "00000000-0000-4000-a000-000000000002";
const producto = {
  id: 8123, negocio_id: negocioPrincipal, referencia: "RA-PRUEBA", nombre: "Arete de prueba",
  costo: 7500, precio_detal: 15000,
};
const bodyAppSheet = {
  codigo: producto.referencia, producto: producto.nombre,
  precio: "7500", "precio SUGERIDO": "15000",
};
const alias = [
  "ref prov", "REF PROV", "referencia_proveedor",
  "REFERENCIA_PROVEEDOR", "REFERENCIA PROVEEDOR", "referenciaProveedor",
];

async function ejecutar(body, { existe = true, soloRaExistente = false, crearConcurrente = false, privado = "ok", autorizado = true, activo = true } = {}) {
  const keys = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "RA_AUTOMATION_SECRET"];
  const anteriores = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const fetchAnterior = globalThis.fetch;
  const errores = [];
  const errorAnterior = console.error;
  const llamadas = [];
  let guardado = "PROVEEDOR-ANTERIOR";
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SECRET_KEY = "SOLO_PRUEBA";
    process.env.RA_AUTOMATION_SECRET = "AUTOMATION_SOLO_PRUEBA";
    console.error = (...args) => errores.push(args);
    globalThis.fetch = async (url, options = {}) => {
      const destino = new URL(url);
      assert.equal(destino.origin, "https://example.supabase.co");
      const metodo = options.method || "GET";
      const datos = options.body ? JSON.parse(options.body) : null;
      llamadas.push({ destino, metodo, datos });
      if (destino.pathname === "/rest/v1/ra_web_integracion_controles") {
        return Response.json([{ activo, version: 1 }]);
      }
      if (destino.pathname === "/rest/v1/tiendas") {
        assert.equal(destino.searchParams.get("slug"), "eq.mayoristas-ra");
        assert.equal(destino.searchParams.get("tipo_tienda"), "eq.RA");
        return Response.json([{ negocio_id: negocioPrincipal }]);
      }
      if (destino.pathname === "/rest/v1/productos") {
        if (metodo === "POST") {
          assert.equal(datos.negocio_id, negocioPrincipal);
          assert.equal(destino.searchParams.get("on_conflict"), "negocio_id,referencia");
          assert.match(options.headers.Prefer, /resolution=ignore-duplicates/);
          if (crearConcurrente) { existe = true; return Response.json([]); }
        } else {
          assert.equal(destino.searchParams.get("negocio_id"), "eq." + negocioPrincipal);
          if (metodo === "GET") {
            assert.equal(destino.searchParams.get("referencia"), "eq." + producto.referencia);
            // La misma referencia existe permanentemente en Villavo.
            const filas = [{ ...producto, id: 777, negocio_id: negocioVillavo }, ...(existe ? [{...producto, solo_ra:soloRaExistente}] : [])];
            return Response.json(filas.filter(fila => "eq." + fila.negocio_id === destino.searchParams.get("negocio_id")));
          }
          assert.equal(destino.searchParams.get("id"), "eq." + producto.id);
        }
        assert.ok(["POST", "PATCH", "DELETE"].includes(metodo));
        for (const key of alias) assert.equal(Object.hasOwn(datos || {}, key), false);
        return Response.json([{ ...producto, ...datos }]);
      }
      if (destino.pathname === "/rest/v1/rpc/ra_web_retirar_producto_principal") {
        assert.equal(metodo, "POST");
        assert.deepEqual(datos, { p_negocio: negocioPrincipal, p_producto_id: producto.id });
        return Response.json([{...producto, activo:false}]);
      }
      if (destino.pathname === "/rest/v1/ra_productos_principal") {
        assert.equal(metodo, "PATCH");
        assert.equal(destino.searchParams.get("negocio_id"), "eq." + negocioPrincipal);
        assert.equal(destino.searchParams.get("fuente_catalogo_id"), "eq.8123");
        assert.equal(destino.searchParams.get("select"), "id");
        if (privado === "error") return new Response("fallo simulado", { status: 500 });
        if (privado === "sin_fila") return Response.json([]);
        if (Object.hasOwn(datos, "referencia_proveedor")) guardado = datos.referencia_proveedor;
        return Response.json([{ id: "producto-privado-de-prueba" }]);
      }
      throw new Error("Solicitud inesperada: " + destino.pathname);
    };
    const request = new Request("https://example.test/api/automation/producto", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(autorizado ? {
        "x-ra-automation-secret": "AUTOMATION_SOLO_PRUEBA",
      } : {}) },
      body: JSON.stringify(body),
    });
    const respuesta = await POST(request);
    return { status: respuesta.status, resultado: await respuesta.json(), llamadas, guardado, errores };
  } finally {
    globalThis.fetch = fetchAnterior;
    console.error = errorAnterior;
    for (const key of keys) {
      if (anteriores[key] === undefined) delete process.env[key];
      else process.env[key] = anteriores[key];
    }
  }
}

function cambiosPrivados(result) {
  return result.llamadas.filter(call => call.destino.pathname === "/rest/v1/ra_productos_principal");
}

test("AppSheet crea el producto y guarda ref prov únicamente en el maestro privado", async () => {
  const result = await ejecutar({ ...bodyAppSheet, "ref prov": "  0012-AB/09  " }, { existe: false });
  assert.equal(result.status, 200);
  assert.equal(result.resultado.accion, "CREADO");
  assert.equal(result.guardado, "0012-AB/09");
  assert.equal(cambiosPrivados(result).length, 1);
  assert.equal(result.llamadas.filter(call => call.metodo === "POST").length, 1);
  assert.equal(result.resultado.producto.referencia, producto.referencia);
  assert.ok(!JSON.stringify(result.resultado).includes("0012-AB/09"));
});

test("AppSheet actualiza ref prov junto con campos públicos sin cambiar referencia RA", async () => {
  const result = await ejecutar({ ...bodyAppSheet, "ref prov": "PRV-002", producto: "Nombre actualizado" });
  assert.equal(result.status, 200);
  assert.equal(result.resultado.accion, "ACTUALIZADO");
  assert.equal(result.guardado, "PRV-002");
  assert.equal(result.resultado.producto.nombre, "Nombre actualizado");
  assert.equal(result.resultado.producto.referencia, producto.referencia);
  assert.equal(cambiosPrivados(result).length, 1);
  assert.ok(!JSON.stringify(result.resultado).includes("PRV-002"));
});

test("reenviar solamente código y ref prov completa el maestro sin escribir en productos", async () => {
  const result = await ejecutar({ codigo: producto.referencia, "ref prov": "00123" });
  assert.equal(result.status, 200);
  assert.equal(result.guardado, "00123");
  assert.equal(cambiosPrivados(result).length, 1);
  assert.equal(result.llamadas.filter(call => call.destino.pathname === "/rest/v1/productos" && call.metodo !== "GET").length, 0);
});

test("ausente, null o blanco no borra una referencia de proveedor guardada", async () => {
  for (const value of [undefined, null, "", "   "]) {
    const result = await ejecutar({ ...bodyAppSheet, "ref prov": value });
    assert.equal(result.status, 200);
    assert.equal(result.guardado, "PROVEEDOR-ANTERIOR");
    assert.equal(cambiosPrivados(result).length, 0);
  }
});

test("todos los alias anteriores y REF PROV conservan compatibilidad", async () => {
  for (const key of alias) {
    const result = await ejecutar({ codigo: producto.referencia, [key]: "PRV-COMPATIBLE" });
    assert.equal(result.status, 200, key);
    assert.equal(result.guardado, "PRV-COMPATIBLE", key);
  }
});

test("la clave canónica mantiene su precedencia cuando llegan dos nombres", async () => {
  const result = await ejecutar({ codigo: producto.referencia, referencia_proveedor: "CANONICA", "ref prov": "ALIAS" });
  assert.equal(result.status, 200);
  assert.equal(result.guardado, "CANONICA");
});

test("ref prov inválida se rechaza antes de escribir el producto", async () => {
  for (const value of [123, true, {}, ["PRV"], "x".repeat(161)]) {
    const result = await ejecutar({ ...bodyAppSheet, "ref prov": value }, { existe: false });
    assert.equal(result.status, 400);
    assert.equal(result.resultado.ok, false);
    assert.equal(result.llamadas.filter(call => call.metodo !== "GET").length, 0);
    assert.equal(result.guardado, "PROVEEDOR-ANTERIOR");
  }
});

test("se acepta una referencia proveedor de 160 caracteres", async () => {
  const value = "0".repeat(160);
  const result = await ejecutar({ codigo: producto.referencia, "ref prov": value });
  assert.equal(result.status, 200);
  assert.equal(result.guardado, value);
});

test("un error al guardar el dato privado no confirma éxito", async () => {
  for (const privado of ["error", "sin_fila"]) {
    const result = await ejecutar({ ...bodyAppSheet, "ref prov": "PRV-ERROR" }, { privado });
    assert.equal(result.status, 500);
    assert.equal(result.resultado.ok, false);
    assert.equal(result.guardado, "PROVEEDOR-ANTERIOR");
    assert.equal(result.errores.length, 1);
  }
});

test("añadir ref prov no evita autenticación ni pausa de sincronización", async () => {
  const body = { ...bodyAppSheet, "ref prov": "PRV-SEGURIDAD" };
  const sinPermiso = await ejecutar(body, { autorizado: false });
  assert.equal(sinPermiso.status, 401);
  assert.equal(sinPermiso.llamadas.length, 0);
  const pausado = await ejecutar(body, { activo: false });
  assert.equal(pausado.status, 503);
  assert.equal(pausado.resultado.codigo, "RA_SYNC_PAUSADA");
  assert.equal(pausado.llamadas.filter(call => call.metodo !== "GET").length, 0);
});

test("la misma referencia en Villavo no desvía una alta ni una eliminación de Mayoristas RA", async () => {
  const alta = await ejecutar({ ...bodyAppSheet, negocio_id: negocioVillavo, SOLO_RA: true, CANT: "2" }, { existe: false });
  assert.equal(alta.resultado.accion, "CREADO");
  assert.equal(alta.resultado.producto.negocio_id, negocioPrincipal);
  assert.equal(alta.resultado.producto.cant, 2);
  assert.equal(alta.resultado.producto.cupo_web_solo_ra, 2);
  assert.equal(alta.resultado.producto.solo_ra, true);
  const ausente = await ejecutar({ codigo: producto.referencia, accion: "ELIMINAR" }, { existe: false });
  assert.equal(ausente.status, 404);
  assert.ok(!ausente.llamadas.some(c => c.metodo === "DELETE" || c.destino.pathname.endsWith("retirar_producto_principal")));
  const baja = await ejecutar({ codigo: producto.referencia, accion: "ELIMINAR" });
  assert.equal(baja.resultado.accion, "ELIMINADO");
  assert.equal(baja.resultado.producto.negocio_id, negocioPrincipal);
});

test("dos altas concurrentes de la misma referencia convergen sin borrar campos ausentes", async () => {
  const result = await ejecutar({ ...bodyAppSheet, "ref prov": "PRV-002" }, { existe: false, crearConcurrente: true });
  assert.equal(result.resultado.accion, "ACTUALIZADO");
  assert.equal(result.guardado, "PRV-002");
  const patch = result.llamadas.find(call => call.metodo === "PATCH" && call.destino.pathname.endsWith("/productos"));
  assert.ok(patch);
  assert.equal(Object.hasOwn(patch.datos, "solo_ra"), false);
  assert.equal(Object.hasOwn(patch.datos, "cant"), false);
});

test("CANT explícita actualiza el cupo de exclusivas existentes, incluyendo cero", async () => {
  for (const [campos, exclusiva, cupo] of [
    [{ CANT: "0" }, true, 0],
    [{ CANT: 2 }, false, undefined],
    [{ SOLO_RA: "NO", CANT: 2 }, true, undefined],
    [{ SOLO_RA: "SI", CANT: 2 }, false, 2],
    [{ CANT: "  " }, true, undefined],
    [{}, true, undefined],
  ]) {
    const result = await ejecutar({ ...bodyAppSheet, ...campos, cupo_web_solo_ra: 88 }, { soloRaExistente: exclusiva });
    assert.equal(result.status, 200);
    const patch = result.llamadas.find(call => call.metodo === "PATCH" && call.destino.pathname.endsWith("/productos"));
    assert.equal(patch.datos.conteo_appsheet, campos.CANT == null || String(campos.CANT).trim() === "" ? undefined : Number(campos.CANT));
    assert.equal(patch.datos.cupo_web_solo_ra, cupo);
    if (cupo === undefined) assert.ok(!Object.hasOwn(patch.datos, "cupo_web_solo_ra"));
  }
});

test("MOSTRAR=SOLO_RA publica y reserva, y una edición sin visibilidad deja la anterior", async () => {
  for (const [campos, activo, exclusiva] of [
    [{ MOSTRAR: "SOLO_RA" }, true, true],
    [{ MOSTRAR: "SOLO_RA", activo: false, solo_ra: false }, false, false],
    [{ MOSTRAR: "NO" }, false, undefined],
    [{ MOSTRAR: "SI" }, true, undefined],
    [{ MOSTRAR: "", ACTIVO: "", solo_ra: "" }, undefined, undefined],
    [{}, undefined, undefined],
  ]) {
    const r = await ejecutar({ ...bodyAppSheet, ...campos });
    const patch = r.llamadas.find(c => c.metodo === "PATCH" && c.destino.pathname.endsWith("/productos"));
    assert.equal(patch.datos.activo, activo);
    assert.equal(patch.datos.solo_ra, exclusiva);
  }
});
