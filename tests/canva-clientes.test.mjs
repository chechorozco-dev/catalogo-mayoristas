import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { indexarPublicacion, planPersonalizado } from "../lib/catalogo/canva-paginas.mjs";
import { crearPdf } from "../lib/catalogo/canva-servidor.mjs";

const partes = [
  { kind: "cover", selected_pages: [4, 7], page_count: 2 },
  { kind: "content", design_id: "DISEÑO", source_updated_at: 5, selected_pages: [1, 3, 4, 5, 6, 7, 8], page_count: 7 },
];
const job = { parts: partes, result_pages: 9 };
const textos = ["A C 1 0 0", "AC101 AC102", "AC103-A AC103-B", "Sin referencia impresa", "AC102", "AC105 AC106", "AC RETIRADA"];
const filas = partes[1].selected_pages.map((source_page, i) => ({
  source_page, design_id: "DISEÑO", part_position: 1, source_text: textos[i], prices: [],
}));
const etiquetas = [
  { design_id: "DISEÑO", source_updated_at: 5, source_page: 8, refs: ["AC107"] },
  { design_id: "DISEÑO", source_updated_at: 4, source_page: 8, refs: ["AC999"] },
];
const indice = indexarPublicacion(job, filas, etiquetas, { letter_refs: [], withdrawn: ["AC106"] });

test("índice por edición, referencias espaciadas, variantes y retiros actuales", () => {
  assert.deepEqual(indice.disponibles, ["AC100", "AC101", "AC102", "AC103-A", "AC103-B", "AC105", "AC107"]);
  assert.throws(() => indexarPublicacion(job, filas.slice(1), etiquetas, { withdrawn: [], letter_refs: [] }), /índice/);
});
test("selección exacta conserva portadas, orden y páginas completas de Canva", () => {
  assert.deepEqual(planPersonalizado(indice, "incluir", ["ac-100", "AC101", "AC102", "AC107"]).map(p => p.indice), [0, 1, 2, 3, 6, 8]);
  const plan = planPersonalizado(indice, "excluir", ["AC103-B"]);
  assert.deepEqual(plan.filter(p => p.referencia).map(p => p.referencia), ["AC103-A", "AC105"]);
  assert.ok(!plan.some(p => [4,5,7].includes(p.indice)));
  assert.throws(() => planPersonalizado(indice, "excluir", indice.disponibles), /sin productos/);
  assert.throws(() => planPersonalizado(indice, "incluir", ["AC106"]), /selección/);
});
test("una página con dos productos y un solo código se desglosa", () => {
  const paginas = indexarPublicacion(job, filas.map((f,i) => i === 0 ? {...f, source_text:"Topo de acero\nTopo en acero\nTA025", prices:[11000,15000]} : f), etiquetas, {withdrawn:[],letter_refs:[]});
  assert.deepEqual(planPersonalizado(paginas,"incluir",["TA025"]).map(p => p.indice ?? p.referencia),[0,1,"TA025"]);
});
test("el personalizado copia solo páginas autorizadas del PDF publicado y valida su huella", async () => {
  const original = await PDFDocument.create();
  for (let i = 0; i < job.result_pages; i++) original.addPage([200+i, 200]);
  const bytes = await original.save();
  const pub = {...job, result_path:"original.pdf", result_sha256:createHash("sha256").update(bytes).digest("hex")};
  const ctx = {db:{storage:{from:()=>({download:async()=>({data:new Blob([bytes])})})}}};
  const plan = planPersonalizado(indice, "incluir", ["AC100", "AC107"]);
  const pdf = await PDFDocument.load(await crearPdf(ctx,{slug:"acero-sin-precios"},pub,plan));
  assert.deepEqual(pdf.getPages().map(p => p.getWidth()), [200,201,202,208]);
  await assert.rejects(() => crearPdf(ctx,{slug:"acero-mayor"},{...pub,result_sha256:"distinto"},plan),/origen/);
});
