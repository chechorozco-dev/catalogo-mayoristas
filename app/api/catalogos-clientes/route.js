import { accesoCatalogos, destinos, edicion, enlaceCompleto, indice, crearPdf } from "../../../lib/catalogo/canva-servidor.mjs";
import { VERSIONES_CATALOGO, ErrorCatalogo, planPersonalizado } from "../../../lib/catalogo/canva-paginas.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

const headers = { "Cache-Control": "private, no-store, no-transform", Vary: "Cookie", "Referrer-Policy": "no-referrer" };
const json = (body, status = 200) => Response.json(body, { status, headers });
function mensaje(err) {
  if (err instanceof ErrorCatalogo) return err.message;
  console.error("Catálogo de clientes", err.cause?.code || err.message);
  return "No pudimos preparar la descarga. Vuelve a intentarlo.";
}

export async function GET(request) {
  try {
    const ctx = await accesoCatalogos(request);
    const params = request.nextUrl.searchParams;
    if (!params.has("slug")) {
      const lista = await destinos(ctx);
      return json({ versiones: VERSIONES_CATALOGO.map(v => {
        const e = lista.find(t => t.slug === v.slug)?.edition;
        return { ...v, lista: !!e, bytes: e?.bytes, paginas: e?.pages };
      }) });
    }
    const destino = await edicion(ctx, params.get("slug"));
    if (params.get("vista") === "referencias") {
      const { disponibles, paginas } = await indice(ctx, destino);
      return json({ referencias: disponibles, edicion: destino.edition.id, sinIdentificar: paginas.filter(p => !p.portada && !p.refs.length).length });
    }
    return json({ url: await enlaceCompleto(ctx, destino) });
  } catch (err) { return json({ mensaje: mensaje(err) }, err.status || 503); }
}

export async function POST(request) {
  try {
    const ctx = await accesoCatalogos(request);
    const origin = request.headers.get("origin");
    if (origin && new URL(origin).host !== request.headers.get("host") || request.headers.get("sec-fetch-site") === "cross-site")
      throw new ErrorCatalogo(403, "Abre la descarga desde el administrador de tu tienda.");
    const raw = await request.text();
    if (raw.length > 80000) throw new ErrorCatalogo(400, "La lista de referencias es demasiado larga.");
    let body;
    try { body = JSON.parse(raw); } catch { throw new ErrorCatalogo(400, "Revisa la selección."); }
    const destino = await edicion(ctx, body?.slug);
    const cambio = new ErrorCatalogo(409, "El catálogo se actualizó. Vuelve a cargar las referencias y revisa tu selección.");
    if (body.edicion !== destino.edition.id) throw cambio;
    const publicacion = await indice(ctx, destino);
    const plan = planPersonalizado(publicacion, body.modo, body.referencias);
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        const enviar = e => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        try {
          enviar({ type: "progress", percent: 20, etapa: "Preparando las páginas seleccionadas…" });
          const bytes = await crearPdf(ctx, destino, publicacion.job, plan);
          if (request.signal.aborted) return;
          if ((await edicion(ctx, body.slug)).edition.id !== destino.edition.id) throw cambio;
          enviar({ type: "pdf", length: bytes.length });
          for (let i = 0; i < bytes.length; i += 65536) controller.enqueue(bytes.subarray(i, i + 65536));
        } catch (err) {
          if (!request.signal.aborted) enviar({ type: "error", mensaje: mensaje(err) });
        } finally { if (!request.signal.aborted) controller.close(); }
      },
    });
    return new Response(stream, { headers: { ...headers, "Content-Type": "application/octet-stream", "X-Accel-Buffering": "no" } });
  } catch (err) { return json({ mensaje: mensaje(err) }, err.status || 503); }
}
