import test from "node:test";
import assert from "node:assert/strict";
import { obtenerArchivoFoto, urlFotoParaDescarga, urlFotoParaVista } from "../lib/catalogo/fotos-web.mjs";

test("una foto pequeña de Google Drive solicita miniatura ligera", () => {
  const foto = "https://drive.google.com/thumbnail?id=AbCd123&sz=w1200";
  assert.match(urlFotoParaVista(foto, 96), /sz=w192/);
  assert.match(urlFotoParaVista(foto, 160), /sz=w384/);
  assert.match(urlFotoParaVista(foto, 640), /sz=w640/);
  assert.match(urlFotoParaVista(foto, 1400), /sz=w1200/);
});

test("fotografía de Supabase permanece intacta para el optimizador Next", () => {
  const foto = "https://ejemplo.supabase.co/storage/v1/object/public/productos/foto.jpg";
  assert.equal(urlFotoParaVista(foto, 96), foto);
  assert.equal(urlFotoParaVista(foto, 640), foto);
});

test("identificadores vacíos, esquemas no seguros y cadenas corruptas no se descargan", () => {
  assert.equal(urlFotoParaVista("https://drive.google.com/thumbnail?id=&sz=w1200"), "");
  assert.equal(urlFotoParaVista("javascript:alert(1)"), "");
  assert.equal(urlFotoParaVista("esto no es una URL"), "");
});

test("dos miniaturas del mismo tamaño comparten URL estable y con el mismo ID", () => {
  const original = "https://drive.google.com/thumbnail?id=AB_C-12&sz=w1200";
  const primero = urlFotoParaVista(original, 640);
  assert.equal(primero, urlFotoParaVista(original, 640));
  assert.equal(new URL(primero).searchParams.get("id"), "AB_C-12");
});

test("la descarga de Drive usa la vista ampliada de la foto seleccionada", () => {
  const url = "https://drive.google.com/thumbnail?sz=w192&id=AB_C-12";
  assert.equal(urlFotoParaDescarga(url), "https://lh3.googleusercontent.com/d/AB_C-12=w1200");
  assert.equal(urlFotoParaDescarga("https://drive.google.com/thumbnail?id="), "");
  assert.equal(urlFotoParaDescarga("https://drive.google.com/thumbnail?id=a%2Fb"), "");
  assert.equal(urlFotoParaDescarga("javascript:alert(1)"), "");
});

test("se conserva el archivo de Supabase sin recomprimir y se nombra por referencia, foto y tipo real", async t => {
  const src = "https://ejemplo.supabase.co/storage/v1/object/public/productos/foto.jpg?v=1";
  const bytes = new Uint8Array([137, 80, 78, 71]);
  t.mock.method(globalThis, "fetch", async (url, opciones) => {
    assert.equal(url, src);
    assert.equal(opciones.credentials, "omit");
    return new Response(bytes, { headers: { "Content-Type": "image/png" } });
  });
  const archivo = await obtenerArchivoFoto(src, " RA7235 / A ", 2);
  assert.equal(archivo.name, "RA7235-A-2.png");
  assert.equal(archivo.type, "image/png");
  assert.deepEqual(new Uint8Array(await archivo.arrayBuffer()), bytes);
});

test("un error, una página de acceso o una respuesta vacía nunca se guardan como foto", async t => {
  const src = "https://drive.google.com/thumbnail?id=AB_C-12&sz=w1200";
  const respuestas = [
    new Response("error", { status: 404 }),
    new Response("<html>", { headers: { "Content-Type": "text/html" } }),
    new Response(null, { headers: { "Content-Type": "image/jpeg" } }),
  ];
  t.mock.method(globalThis, "fetch", async () => respuestas.shift());
  await assert.rejects(obtenerArchivoFoto(src, "RA7235", 1), /no disponible/);
  await assert.rejects(obtenerArchivoFoto(src, "RA7235", 1), /no compatible/);
  await assert.rejects(obtenerArchivoFoto(src, "RA7235", 1), /vacía/);
});
