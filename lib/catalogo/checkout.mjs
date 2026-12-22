import { normalizarTelefonoColombia } from "./formatos.mjs";
import { tieneTarifa } from "./ciudades.mjs";

export function esNegocioMayoristasRA(negocioId) {
  return negocioId === "bde2b2d9-808f-4708-afa0-720f07f1f6df";
}

export function ciudadPermiteContraentrega(ciudad) {
  // Solo el lote nuevo controla cobertura. Las ciudades anteriores conservan el mínimo por monto.
  return ciudad?.validar_recaudo_web !== true || ciudad.pago_en_casa === "SI HAY PAGO EN CASA";
}

export function permiteContraentrega(subtotalProductos, ciudad = null) {
  return Number.isFinite(subtotalProductos) && subtotalProductos >= 60_000 &&
    (!ciudad || ciudadPermiteContraentrega(ciudad));
}

export function cedulaCompraValida(cedula) {
  return typeof cedula === "string" && /^\d+$/.test(cedula);
}

// La misma validación se usa al avanzar y justo antes de enviar el pedido.
export function validarDatosCompra(datos, { incluirPago = true } = {}) {
  const errores = {};
  const retiro = datos.esPuntoVillavo && datos.modalidad === "RECOGER";
  if (datos.esPuntoVillavo && !["RECOGER", "ENVIO"].includes(datos.modalidad)) {
    errores.modalidad = "Elige cómo quieres recibir tu pedido.";
  }
  if (!String(datos.nombre || "").trim()) errores.nombre = "Escribe tu nombre completo.";
  if (!/^573\d{9}$/.test(normalizarTelefonoColombia(datos.telefono))) {
    errores.telefono = "Escribe los 10 números de tu WhatsApp.";
  }
  if (datos.esMayoristaPrincipal && !cedulaCompraValida(datos.cedula)) {
    errores.cedula = "Escribe tu número de cédula.";
  }
  if (!retiro && datos.correo?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(datos.correo.trim())) {
    errores.correo = "Revisa el correo o deja este campo vacío.";
  }
  if (!retiro && !String(datos.direccion || "").trim()) {
    errores.direccion = "Escribe la dirección donde recibirás el pedido.";
  }
  if (!retiro) {
    if (!datos.ciudad?.ciudad_id) errores.ciudad = "Elige tu ciudad de la lista.";
    else if (!tieneTarifa(datos.ciudad)) errores.ciudad = "Consulta el flete por WhatsApp antes de confirmar tu pedido.";
  }
  if (incluirPago && !datos.esPuntoVillavo && !["CONTRA_ENTREGA", "TRANSFERENCIA"].includes(datos.pago)) {
    errores.pago = "Elige cómo quieres pagar.";
  }
  return errores;
}

export function pasoConErrores(errores) {
  return ["modalidad", "nombre", "telefono", "cedula", "correo", "direccion", "ciudad"].some(campo => errores[campo]) ? 1 : 2;
}
