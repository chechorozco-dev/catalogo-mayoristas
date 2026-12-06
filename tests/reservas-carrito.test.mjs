import test from "node:test";
import assert from "node:assert/strict";
import { cantidadPorProducto, actualizarReservas, quitarReservasVencidas } from "../lib/catalogo/reservas-carrito.mjs";

const hasta = "2026-12-06T18:00:00Z";
const reloj = Date.parse(hasta);
const lineas = [
  { id: 12, variante_id: 3, cantidad: 1 },
  { id_producto: 12, variante_id: 5, cantidad: 2 },
  { id: 30, cantidad: 1 },
];

test("las variantes solicitan la suma de unidades del mismo producto", () => {
  assert.equal(cantidadPorProducto(lineas, 12), 3);
  assert.equal(cantidadPorProducto(lineas, 30), 1);
});

test("un carrito recuperado conserva la hora original y las demás referencias al vencer", () => {
  const reservas = [{ producto_id: 12, cantidad: 3, expires_at: hasta }];
  const carrito = actualizarReservas(lineas, reservas);
  assert.equal(actualizarReservas(carrito, reservas), carrito);
  assert.equal(quitarReservasVencidas(carrito, reloj - 1), carrito);
  assert.deepEqual(quitarReservasVencidas(carrito, reloj), [lineas[2]]);
});

test("las cantidades de una pestaña desactualizada se limitan al total que le pertenece", () => {
  const actualizado = actualizarReservas(lineas, [{ producto_id: 12, cantidad: 1, expires_at: hasta }]);
  assert.deepEqual(actualizado.map(item => [item.id, item.cantidad]), [[12, 1], [30, 1]]);
});
