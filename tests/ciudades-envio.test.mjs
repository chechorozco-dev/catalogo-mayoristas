import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { buscarCiudades, enlaceConsultaFlete, tieneTarifa } from "../lib/catalogo/ciudades.mjs";
import { formatoPrecio } from "../lib/catalogo/formatos.mjs";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") {
      return { url: "data:text/javascript,export const NextResponse=Response", shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { GET } = await import("../app/api/ciudades-envio/route.js");

const yopal = {
  ciudad_id: "YOPAL\\CASA\\COL", ciudad_departamento: "YOPAL, CASANARE",
  activa: true, costo_envio: 10000, tiempo_estimado: "DE 1 A 2 DIAS", pago_en_casa: "SI HAY PAGO EN CASA",
};
const yopalosa = {
  ...yopal, ciudad_id: "NUNCHIA YOPALOSA\\CASA\\COL",
  ciudad_departamento: "NUNCHIA - YOPALOSA, CASANARE", activa: false,
};
const municipios = Array.from({ length: 1100 }, (_, i) => ({
  ...yopal, ciudad_id: String(i), ciudad_departamento: (i < 820 ? "M" : "P") + String(i).padStart(4, "0"),
}));
const filas = [
  { ...yopal, ciudad_id: "CIUDAD", ciudad_departamento: "FORMATO SKYDROPX", activa: false },
  ...municipios.slice(0, 820), yopalosa, ...municipios.slice(820),
  yopal, { ...yopal, ciudad_id: "Z", ciudad_departamento: "ZIPAQUIRÁ, CUNDINAMARCA" },
];

function simularSupabase(t, falla = false) {
  t.mock.property(process, "env", {
    ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://catalogo.test", SUPABASE_SECRET_KEY: "prueba",
  });
  return t.mock.method(globalThis, "fetch", async url => {
    const { pathname, searchParams: p } = new URL(url);
    assert.equal(pathname, "/rest/v1/ciudades_envio");
    assert.equal(p.get("order"), "ciudad_departamento.asc,ciudad_id.asc");
    assert.ok(p.get("select").split(",").includes("activa"));
    assert.ok(p.get("select").split(",").includes("pago_en_casa"));
    assert.ok(p.get("select").split(",").includes("validar_recaudo_web"));
    assert.equal(p.has("activa"), false);
    const inicio = Number(p.get("offset"));
    if (falla && inicio > 0) return new Response("Error de prueba", { status: 503 });
    const datos = p.get("ciudad_id") === "neq.CIUDAD" ? filas.slice(1) : filas;
    const bloque = datos.slice(inicio, inicio + Math.min(137, Number(p.get("limit"))));
    const rango = bloque.length ? `${inicio}-${inicio + bloque.length - 1}/*` : "*/*";
    return Response.json(bloque, { headers: { "content-range": rango } });
  });
}

test("carga todas las ciudades aunque Supabase entregue menos filas que las solicitadas", async t => {
  simularSupabase(t);
  const respuesta = await GET();
  assert.equal(respuesta.status, 200);
  const { ciudades } = await respuesta.json();
  assert.deepEqual(ciudades.map(c => c.ciudad_id), filas.slice(1).map(c => c.ciudad_id));
  assert.deepEqual(ciudades[820], { ...yopalosa, costo_envio: null, tiempo_estimado: null, pago_en_casa: null });
  assert.deepEqual(ciudades.at(-2), yopal);
  assert.deepEqual(ciudades.at(-1), filas.at(-1));
});

test("si falla una página intermedia no devuelve un catálogo parcial", async t => {
  t.mock.method(console, "error", () => {});
  const consulta = simularSupabase(t, true);
  const respuesta = await GET();
  assert.equal(consulta.mock.callCount(), 2);
  assert.ok(respuesta.status >= 500);
  assert.equal((await respuesta.json()).ciudades, undefined);
});

test("el lote de Skydropx conserva las tarifas exactas en la API, la selección y el total", async t => {
  simularSupabase(t);
  const destino = filas[1];
  const inicial = { ...destino };
  try {
    Object.assign(destino, { costo_envio: 10295.92, validar_recaudo_web: true });
    const { ciudades } = await (await GET()).json();
    assert.equal(ciudades[0].costo_envio, 10295.92);
    assert.equal(enlaceConsultaFlete("3000000000", ciudades[0]), "");
    assert.equal(tieneTarifa({ ...destino, costo_envio: "37031.20" }), true);
    for (const costo_envio of [0, -1, null, "", " ", "15e3", NaN, Infinity, 1.005, 500000.01]) {
      assert.equal(tieneTarifa({ ...destino, costo_envio }), false);
    }
    assert.equal(tieneTarifa({ ...destino, activa: false }), false);
    assert.equal(tieneTarifa({ ...yopal, costo_envio: 0 }), true);
    assert.match(formatoPrecio(10295.92, "COP", true), /10\.295,92$/);
    assert.match(formatoPrecio(137031.2, "COP", true), /137\.031,20$/);
    assert.match(formatoPrecio(15000, "COP", true), /15\.000$/);
  } finally {
    delete destino.validar_recaudo_web;
    Object.assign(destino, inicial);
  }
});

test("primero el municipio exacto, con y sin signos o tildes, sin descartar coincidencias", () => {
  const vereda = { ...yopalosa, ciudad_id: "M", ciudad_departamento: "YOPAL - MORICHAL, CASANARE" };
  const lista = [yopalosa, vereda, yopal, filas.at(-1)];
  assert.deepEqual(buscarCiudades(lista, "yopal"), [yopal, vereda, yopalosa]);
  assert.deepEqual(buscarCiudades(lista, " Yopal   Casanare "), [yopal]);
  assert.deepEqual(buscarCiudades(lista, "Yopal, Casanare"), [yopal]);
  assert.deepEqual(buscarCiudades(lista, "nunchía yopalosa"), [yopalosa]);
  assert.deepEqual(buscarCiudades(lista, "zipaquira"), [filas.at(-1)]);
  assert.equal(buscarCiudades(filas, "m0").length, 820);
});

test("la consulta abre el WhatsApp de la tienda solo para destinos pendientes", () => {
  const telefono = "300 000 0000";
  const enlace = new URL(enlaceConsultaFlete(telefono, yopalosa));
  assert.equal(enlace.origin + enlace.pathname, "https://wa.me/573000000000");
  assert.ok(enlace.searchParams.get("text").includes(yopalosa.ciudad_departamento));
  assert.equal(enlaceConsultaFlete(telefono, yopal), "");
  assert.equal(enlaceConsultaFlete("", yopalosa), "");
});
