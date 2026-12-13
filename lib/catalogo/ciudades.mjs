import { limpiarTexto, normalizarWhatsappTienda } from "./formatos.mjs";

export function importeEnvioValido(valor) {
  return Number.isFinite(valor) && valor >= 0 && valor <= 500000 &&
    Number(valor.toFixed(2)) === valor;
}

export function tieneTarifa(ciudad) {
  const valor = ciudad?.costo_envio;
  if (ciudad?.activa !== true || (typeof valor !== "number" &&
      !(typeof valor === "string" && /^\d+(?:\.\d{1,2})?$/.test(valor.trim())))) return false;
  const importe = Number(valor);
  if (ciudad.validar_recaudo_web === true) return importe > 0 && importeEnvioValido(importe);
  return Number.isSafeInteger(importe) && importe >= 0;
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
