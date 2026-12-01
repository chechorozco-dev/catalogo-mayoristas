export const VERSIONES_CATALOGO = [
  { slug: "acero-mayor", nombre: "Por mayor", material: "Acero", tipoPrecio: "mayor" },
  { slug: "acero-sugerido", nombre: "Precios sugeridos", material: "Acero", tipoPrecio: "sugerido" },
  { slug: "acero-sin-precios", nombre: "Sin precios", material: "Acero", tipoPrecio: "sin_precios" },
  { slug: "rodio-mayor", nombre: "Por mayor", material: "Rodio", tipoPrecio: "mayor" },
  { slug: "rodio-sugerido", nombre: "Precios sugeridos", material: "Rodio", tipoPrecio: "sugerido" },
  { slug: "rodio-sin-precios", nombre: "Sin precios", material: "Rodio", tipoPrecio: "sin_precios" },
];

export class ErrorCatalogo extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function normalizarRef(ref) {
  return ref.normalize("NFKC").trim().toUpperCase().replace(/^([A-Z]{1,5})[ -]+(?=\d)/, "$1");
}

// Canva puede separar las letras y los dígitos de una referencia al exportar.
function referenciasImpresas(texto, letras) {
  const normal = texto.normalize("NFKC").toUpperCase()
    .replace(/\b(?:SET\s*|(?:TOPOS?|SECUENCIA|SEMANARIO)\s+)X\s*\d{1,2}\b(?![-_./][A-Z0-9])/g, " ")
    .replace(/\bCOLOR\s+PLATA\s*925\b(?![-_./][A-Z0-9])/g, " ")
    .replace(/\b(R\s*A|A\s*C|C\s*M|C\s*L|T\s*A)[\s-]*(\d(?:[ \t]*\d){2,7})(?!\d)/g,
      (_, prefijo, numero) => (prefijo + numero).replace(/\s/g, ""));
  const refs = (normal.match(/\b[A-Z]{1,5}-?\d{1,8}[A-Z]*(?:[-_./][A-Z0-9]+)*\b/g) || []).map(normalizarRef);
  const lineas = texto.toUpperCase().split("\n").map(l => l.trim()).filter(Boolean);
  for (const [i, linea] of lineas.entries()) {
    const ref = linea.replace(/^REF(?:ERENCIA)?[.:\s]+/, "");
    if (letras.has(ref) && (ref !== linea || (ref !== "EN" && !/^\d/.test(lineas[i+1] || "")))) refs.push(ref);
  }
  return refs;
}

export function indexarPublicacion(job, filas, etiquetas, destino) {
  const porPagina = new Map(filas.map(f => [f.part_position + ":" + f.source_page, f]));
  const clave = (diseno, fecha, pagina) => [diseno, fecha, pagina].join(":");
  const revisadas = new Map(etiquetas.map(e => [clave(e.design_id, e.source_updated_at, e.source_page), e.refs]));
  const letras = new Set(destino.letter_refs);
  const retiradas = new Set(destino.withdrawn.map(normalizarRef));
  const paginas = [];
  const error = () => new ErrorCatalogo(409, "Se está actualizando el índice de este catálogo. Vuelve a intentarlo.");
  for (const [pos, parte] of job.parts.entries()) {
    if (!parte.selected_pages?.length || parte.selected_pages.length !== parte.page_count) throw error();
    for (const numero of parte.selected_pages) {
      if (parte.kind === "cover") { paginas.push({ portada: true, refs: [] }); continue; }
      const fila = porPagina.get(pos + ":" + numero);
      if (!fila || fila.design_id !== parte.design_id) throw error();
      const etiquetasPagina = revisadas.get(clave(parte.design_id, parte.source_updated_at, numero)) || [];
      const refs = [...new Set([...referenciasImpresas(fila.source_text, letras), ...etiquetasPagina.map(normalizarRef)])];
      // Dos descripciones o precios con una sola referencia pueden ocultar un segundo producto.
      const precios = [...new Set([...fila.source_text.matchAll(/\$+\s*(\d[\d., \t]*)/g)]
        .map(m => Number(m[1].replace(/[^0-9]/g, ""))).filter(n => n > 0))];
      const familias = fila.source_text.match(/\b(?:TOPOS?|CANDONGAS?|PULSERAS?|CADENAS?|ANILLOS?|GARGANTILLAS?|ARETES?|JUEGOS?|AROS?|COLLARES?)\b/gi) || [];
      const parcial = precios.length > refs.length || (refs.length === 1 && new Set(familias.map(s => s.toUpperCase())).size < familias.length);
      paginas.push({ refs, precios, parcial });
    }
  }
  if (paginas.length !== job.result_pages) throw error();
  const disponibles = [...new Set(paginas.flatMap(p => p.refs).filter(r => !retiradas.has(r)))].sort(
    (a, b) => a.localeCompare(b, "es", { numeric: true }));
  return { paginas, disponibles };
}

export function planPersonalizado({ paginas, disponibles }, modo, seleccion) {
  if (!["incluir", "excluir"].includes(modo) || !Array.isArray(seleccion) || !seleccion.length ||
      seleccion.length > 3000 || !seleccion.every(r => typeof r === "string" && r.length <= 64))
    throw new ErrorCatalogo(400, "Selecciona las referencias que quieres incluir o excluir.");
  const elegidas = new Set(seleccion.map(normalizarRef));
  const vigentes = new Set(disponibles);
  if ([...elegidas].some(r => !vigentes.has(r))) throw new ErrorCatalogo(409, "Cambió el catálogo. Actualiza las referencias y revisa tu selección.");
  const incluir = new Set(disponibles.filter(r => modo === "incluir" ? elegidas.has(r) : !elegidas.has(r)));
  if (!incluir.size) throw new ErrorCatalogo(400, "Tu selección dejaría el catálogo sin productos.");
  const completas = p => !p.parcial && p.refs.length > 0 && p.refs.every(r => incluir.has(r));
  const cubiertas = new Set(paginas.filter(completas).flatMap(p => p.refs));
  const plan = [];
  for (const [indice, p] of paginas.entries()) {
    if (p.portada || completas(p)) { plan.push({ indice }); continue; }
    for (const referencia of p.refs) {
      if (!incluir.has(referencia) || cubiertas.has(referencia)) continue;
      const companeras = paginas.filter(otra => otra.refs.includes(referencia)).flatMap(otra => otra.refs.filter(r => !incluir.has(r)));
      plan.push({ referencia, companeras: [...new Set(companeras)], precio: p.precios?.length === 1 ? p.precios[0] : null });
      cubiertas.add(referencia);
    }
  }
  return plan;
}
