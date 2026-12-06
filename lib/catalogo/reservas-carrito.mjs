import { identidadItemCarrito } from "./carrito-disponibilidad.mjs";

export function cantidadPorProducto(carrito, id) {
  return carrito.reduce((total, item) => identidadItemCarrito(item).producto_id === id
    ? total + Number(item.cantidad) : total, 0);
}

// Las variantes comparten las existencias y la fecha de vencimiento del producto.
export function actualizarReservas(carrito, reservas) {
  if (!Array.isArray(reservas)) return carrito;
  const porId = new Map(reservas.map(reserva => [
    Number(reserva.producto_id), { cantidad: Number(reserva.cantidad), hasta: reserva.expires_at },
  ]));
  let cambio = false;
  const siguiente = carrito.flatMap(item => {
    const reserva = porId.get(identidadItemCarrito(item).producto_id);
    if (!reserva) return [item]; // Los vencidos vienen identificados en "retirados".
    const cantidad = Math.min(Number(item.cantidad), reserva.cantidad);
    reserva.cantidad -= cantidad;
    if (cantidad === 0) { cambio = true; return []; }
    if (item.solo_ra && item.expires_at === reserva.hasta && Number(item.cantidad) === cantidad) return [item];
    cambio = true;
    return [{ ...item, solo_ra: true, expires_at: reserva.hasta, cantidad }];
  });
  return cambio ? siguiente : carrito;
}

export function quitarReservasVencidas(carrito, ahora = Date.now()) {
  const siguiente = carrito.filter(item =>
    !item.solo_ra || !(Date.parse(item.expires_at) <= ahora));
  return siguiente.length === carrito.length ? carrito : siguiente;
}
