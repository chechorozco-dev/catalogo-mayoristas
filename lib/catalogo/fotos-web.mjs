// Miniaturas ligeras sin modificar las URL almacenadas en Supabase.
// Google Drive entrega variantes oficiales mediante el parámetro sz.
export function urlFotoParaVista(valor, ancho = 640) {
  if (typeof valor !== "string") return "";
  const original = valor.trim();
  if (!original) return "";
  try {
    const url = new URL(original);
    if (!["http:", "https:"].includes(url.protocol)) return "";
    const host = url.hostname.toLowerCase();
    if ((host === "drive.google.com" || host === "www.drive.google.com") &&
        url.pathname === "/thumbnail") {
      // Evita solicitudes a URLs formales sin foto real (id vacío).
      if (!url.searchParams.get("id")?.trim()) return "";
      const pixeles = Number(ancho);
      const valido = Number.isFinite(pixeles) && pixeles > 0 ? pixeles : 640;
      const tamaño = valido <= 96 ? 192
        : valido <= 192 ? 384
        : valido <= 640 ? 640
        : 1200;
      url.searchParams.set("sz", "w" + tamaño);
      return url.toString();
    }
    return original;
  } catch {
    return "";
  }
}

export function urlFotoParaDescarga(valor) {
  const grande = urlFotoParaVista(valor, 1400);
  if (!grande) return "";
  const url = new URL(grande);
  // El salto de /thumbnail no permite CORS. Su destino sí permite leer
  // la foto pública con el mismo tamaño que en la galería ampliada.
  if (["drive.google.com", "www.drive.google.com"].includes(url.hostname) &&
      url.pathname === "/thumbnail") {
    const id = url.searchParams.get("id");
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return "";
    return `https://lh3.googleusercontent.com/d/${id}=w1200`;
  }
  return grande;
}

const extensionesFoto = new Map([
  ["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"],
  ["image/avif", "avif"], ["image/heic", "heic"], ["image/heif", "heif"],
]);

export async function obtenerArchivoFoto(src, referencia, numero, signal) {
  const url = urlFotoParaDescarga(src);
  if (!url) throw new Error("Enlace de foto inválido");
  const respuesta = await fetch(url, { credentials: "omit", signal });
  if (!respuesta.ok) throw new Error("Foto no disponible");
  const tipo = respuesta.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  const extension = extensionesFoto.get(tipo);
  if (!extension) throw new Error("Formato de foto no compatible");
  const foto = await respuesta.blob();
  if (!foto.size) throw new Error("Foto vacía");
  const ref = String(referencia || "").trim().replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "").slice(0, 80) || "RA";
  return new File([foto], `${ref}-${numero}.${extension}`, { type: tipo });
}
