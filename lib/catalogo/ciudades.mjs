import { limpiarTexto, normalizarWhatsappTienda } from "./formatos.mjs";

export function tieneTarifa(ciudad) {
  const valor = ciudad?.costo_envio;
  return ciudad?.activa === true &&
    (typeof valor === "number" || (typeof valor === "string" && valor.trim() !== "")) &&
    Number.isSafeInteger(Number(valor)) && Number(valor) >= 0;
}

function normalizar(texto) {
  return limpiarTexto(texto).replace(/[^a-z0-9]+/g, " ").trim();
}

export function buscarCiudades(ciudades, texto) {
  const consulta = normalizar(texto);
  if (!consulta) return ciudades;
  const exactas = [], prefijos = [], otras = [];
  for (const ciudad of ciudades) {
    const nombre = ciudad.ciudad_departamento;
    const completo = normalizar(nombre);
    if (!completo.includes(consulta)) continue;
    // El municipio va antes de sus veredas y de coincidencias como Yopalosa.
    if (completo === consulta || normalizar(nombre.split(",")[0]) === consulta) {
      exactas.push(ciudad);
    } else if (completo.startsWith(consulta)) {
      prefijos.push(ciudad);
    } else {
      otras.push(ciudad);
    }
  }
  return [...exactas, ...prefijos, ...otras];
}

export function enlaceConsultaFlete(whatsapp, ciudad) {
  const numero = normalizarWhatsappTienda(whatsapp);
  if (!numero || !ciudad?.ciudad_departamento || tieneTarifa(ciudad)) return "";
  const mensaje = `Hola, estoy haciendo un pedido en la página. ¿Cuánto cuesta el envío a ${ciudad.ciudad_departamento} y hay pago contra entrega?`;
  return `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`;
}
