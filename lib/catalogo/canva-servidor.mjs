import { createClient } from "@supabase/supabase-js";
import { createHash } from "node:crypto";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import sharp from "sharp";
import { verificarToken } from "../apartados/sesion.mjs";
import { descargarFotoCatalogo } from "./visual.mjs";
import { fotosProducto } from "./pdf-layout.mjs";
import { VERSIONES_CATALOGO, ErrorCatalogo, indexarPublicacion } from "./canva-paginas.mjs";

const BUCKET = "ra-catalog-pdfs";
const slugs = VERSIONES_CATALOGO.map(v => v.slug);
const datos = ({ data, error }) => { if (error) throw new Error("Consulta de catálogo fallida", { cause: error }); return data; };

export async function accesoCatalogos(request) {
  const sesion = verificarToken(request.cookies.get("ra_session")?.value, process.env.AUTH_SESSION_SECRET);
  if (!sesion?.cliente_id || !sesion.telefono) throw new ErrorCatalogo(401, "Inicia sesión para descargar tus catálogos.");
  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SECRET_KEY,
    { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (url, opts) => fetch(url, { ...opts, cache: "no-store" }) } });
  const cliente = await db.rpc("ra_portal_cliente", { p_cliente: sesion.cliente_id, p_telefono: sesion.telefono }).select("negocio_id").single();
  if (cliente.error?.message === "PORTAL_ACCESO") throw new ErrorCatalogo(403, "Tu cuenta no tiene acceso a estos catálogos.");
  const { negocio_id } = datos(cliente);
  return { db, negocio: negocio_id };
}

export async function destinos({ db, negocio }, slug) {
  if (slug && !slugs.includes(slug)) throw new ErrorCatalogo(404, "No encontramos ese catálogo.");
  return datos(await db.rpc("ra_pdf_catalog_live_targets", { p_slugs: slug ? [slug] : slugs })
    .eq("negocio_id", negocio));
}

export async function edicion(ctx, slug) {
  if (!slugs.includes(slug)) throw new ErrorCatalogo(404, "Elige una versión del catálogo.");
  const [destino] = await destinos(ctx, slug);
  if (!destino?.edition) throw new ErrorCatalogo(409, "WhatsApp Lab está preparando esta versión. Actualiza la lista en un momento.");
  return destino;
}

export async function enlaceCompleto({ db }, destino) {
  const { signedUrl } = datos(await db.storage.from(BUCKET).createSignedUrl(destino.edition.path, 300, { download: destino.slug + ".pdf" }));
  return signedUrl;
}

async function todas(consulta) {
  const filas = [];
  for (let i = 0; ; i += 500) {
    const bloque = datos(await consulta().range(i, i + 499));
    filas.push(...bloque);
    if (bloque.length < 500) return filas;
  }
}

export async function indice({ db, negocio }, destino) {
  const job = datos(await db.from("ra_pdf_catalog_jobs").select("parts,result_path,result_sha256,result_pages")
    .eq("id", destino.job_id).eq("catalog_slug", destino.slug).eq("state", "done").single());
  const [filas, etiquetas] = await Promise.all([
    todas(() => db.from("ra_pdf_catalog_page_index").select("part_position,design_id,source_page,source_text")
      .eq("job_id", destino.job_id).order("part_position").order("source_page")),
    todas(() => db.from("ra_pdf_catalog_page_labels").select("design_id,source_updated_at,source_page,refs")
      .eq("negocio_id", negocio).in("design_id", job.parts.map(p => p.design_id))
      .in("source_updated_at", job.parts.map(p => p.source_updated_at)).order("design_id").order("source_updated_at").order("source_page")),
  ]);
  return { job, ...indexarPublicacion(job, filas, etiquetas, destino) };
}

function claveFoto(raw) {
  const url = new URL(raw);
  return url.hostname === "drive.google.com" ? url.searchParams.get("id") || url.pathname.match(/\/file\/d\/([^/]+)/)?.[1] || raw : url.origin + url.pathname;
}

async function fichasCompartidas({ db, negocio }, plan, tipoPrecio) {
  const fichas = plan.filter(p => p.referencia);
  if (!fichas.length) return new Map();
  const referencias = [...new Set(fichas.flatMap(f => [f.referencia, ...f.companeras]))];
  const columnas = "referencia_clave,foto_url,foto_url_2,precio_mayorista,precio_sugerido";
  const filas = [];
  for (let i = 0; i < referencias.length; i += 60) {
    const lote = referencias.slice(i, i + 60);
    const [productos, variantes] = await Promise.all([
      db.from("ra_productos_principal").select(columnas+",nombre").eq("negocio_id", negocio).in("referencia_clave", lote),
      db.from("ra_producto_variantes_principal").select(columnas+",nombre:nombre_variante").eq("negocio_id", negocio).in("referencia_clave", lote),
    ]);
    filas.push(...datos(productos), ...datos(variantes));
  }
  const resultado = new Map();
  for (const f of fichas) {
    const candidatas = filas.filter(p => p.referencia_clave === f.referencia);
    const producto = candidatas.length === 1 ? candidatas[0] : null;
    const ajenas = new Set(filas.filter(p => f.companeras.includes(p.referencia_clave)).flatMap(fotosProducto).map(claveFoto));
    let jpeg;
    for (const url of fotosProducto(producto).filter(url => !ajenas.has(claveFoto(url)))) {
      try {
        const imagen = await descargarFotoCatalogo(url);
        jpeg = await sharp(imagen, { limitInputPixels: 25000000 }).rotate().resize({ width: 1000, height: 700, fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 85 }).toBuffer();
        break;
      } catch { /* Probar la segunda fotografía de esta misma referencia. */ }
    }
    const precio = f.precio || (tipoPrecio === "mayor" ? producto?.precio_mayorista : producto?.precio_sugerido);
    resultado.set(f.referencia, { nombre: producto?.nombre, precio, jpeg });
  }
  return resultado;
}

export async function crearPdf(ctx, destino, job, plan) {
  const version = VERSIONES_CATALOGO.find(v => v.slug === destino.slug);
  const [archivo, fichas] = await Promise.all([
    ctx.db.storage.from(BUCKET).download(job.result_path).then(datos),
    fichasCompartidas(ctx, plan, version.tipoPrecio),
  ]);
  const bytes = new Uint8Array(await archivo.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== job.result_sha256) throw new Error("PDF de origen no coincide con el índice");
  const original = await PDFDocument.load(bytes);
  if (original.getPageCount() !== job.result_pages) throw new Error("Número de páginas no coincide");
  const pdf = await PDFDocument.create();
  pdf.setTitle("Catálogo de " + version.material.toLowerCase() + " · " + version.nombre);
  const copias = await pdf.copyPages(original, plan.filter(p => p.indice !== undefined).map(p => p.indice));
  let posicion = 0;
  const font = fichas.size ? await pdf.embedFont(StandardFonts.Helvetica) : null;
  for (const p of plan) {
    if (p.indice !== undefined) { pdf.addPage(copias[posicion++]); continue; }
    const ficha = fichas.get(p.referencia);
    const pagina = pdf.addPage([720, 400]);
    if (ficha.jpeg) {
      const img = await pdf.embedJpg(ficha.jpeg);
      const { width, height } = img.scaleToFit(680, 290);
      pagina.drawImage(img, { x: (720-width)/2, y: 85+(290-height)/2, width, height });
    } else {
      pagina.drawText("Fotografía individual no disponible", { x: 24, y: 185, size: 15, font, color: rgb(.4,.4,.4) });
    }
    pagina.drawText(p.referencia, { x: 24, y: 48, size: 23, font, color: rgb(.15,.30,.24) });
    const nombre = (ficha.nombre || "").replace(/[^\x20-\x7e\xa0-\xff]/g, " ").slice(0, 70);
    pagina.drawText(nombre, { x: 24, y: 24, size: 12, font });
    if (version.tipoPrecio !== "sin_precios") {
      const precio = ficha.precio > 0 ? "$ " + Number(ficha.precio).toLocaleString("es-CO") : "Consultar precio";
      pagina.drawText(precio, { x: 696-font.widthOfTextAtSize(precio, 19), y: 48, size: 19, font });
    }
  }
  return pdf.save();
}
