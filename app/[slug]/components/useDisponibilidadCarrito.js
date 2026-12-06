"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { identidadItemCarrito, claveItemCarrito, quitarProductosRetirados } from "../../../lib/catalogo/carrito-disponibilidad.mjs";
import { actualizarReservas, quitarReservasVencidas } from "../../../lib/catalogo/reservas-carrito.mjs";

export default function useDisponibilidadCarrito({
  tiendaId, sesion, carrito, cargado, abierto, suspendido, setCarrito, reservasEnCurso,
}) {
  const actual = useRef(carrito);
  actual.current = carrito;
  const firma = carrito.map(item => claveItemCarrito(item) + ":" + item.cantidad).sort().join(",");
  const [revision, setRevision] = useState(0);
  const revisar = useCallback(() => setRevision(anterior => anterior + 1), []);
  const desfaseReloj = useRef(0);
  const aplicarRetirados = useCallback(retirados => {
    if (Array.isArray(retirados) && retirados.length) {
      setCarrito(anterior => quitarProductosRetirados(anterior, retirados));
    }
  }, [setCarrito]);

  useEffect(() => {
    if (!cargado || suspendido || !carrito.length) return;
    const vencimientos = carrito.filter(item => item.solo_ra).map(item => Date.parse(item.expires_at)).filter(Number.isFinite);
    if (!vencimientos.length) return;
    const ahora = () => Date.now() + desfaseReloj.current;
    const vencer = () => setCarrito(anterior => quitarReservasVencidas(anterior, ahora()));
    const timer = setTimeout(vencer, Math.max(0, Math.min(...vencimientos) - ahora()));
    window.addEventListener("pageshow", vencer);
    document.addEventListener("visibilitychange", vencer);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", vencer);
      document.removeEventListener("visibilitychange", vencer);
    };
  }, [cargado, suspendido, carrito, setCarrito]);

  useEffect(() => {
    if (!cargado || !sesion || !tiendaId || !firma || suspendido) return;
    let activo = true;
    let enCurso = false;
    let controlador;
    async function comprobar() {
      if (!activo || enCurso || reservasEnCurso.current.size || document.visibilityState === "hidden") return;
      enCurso = true;
      controlador = new AbortController();
      const limite = setTimeout(() => controlador.abort(), 12000);
      const consultado = actual.current;
      try {
        const respuesta = await fetch("/api/carrito/disponibilidad", {
          method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
          signal: controlador.signal,
          body: JSON.stringify({ tienda_id: tiendaId, sesion_id: sesion, productos: consultado.map(item =>
            ({ ...identidadItemCarrito(item), cantidad: item.cantidad })) }),
        });
        const datos = await respuesta.json();
        if (!activo || !respuesta.ok || !datos.ok || reservasEnCurso.current.size) return;
        const fecha = Date.parse(respuesta.headers.get("date"));
        if (Number.isFinite(fecha)) desfaseReloj.current = fecha - Date.now();
        setCarrito(anterior => anterior === consultado
          ? actualizarReservas(quitarProductosRetirados(anterior, datos.retirados || []), datos.reservas)
          : anterior);
      } catch {
        // Un fallo temporal no cambia las líneas que verificará el servidor al confirmar.
      } finally {
        clearTimeout(limite);
        enCurso = false;
      }
    }
    const inicio = setTimeout(comprobar, abierto || revision ? 0 : 300);
    const intervalo = setInterval(comprobar, 30000);
    window.addEventListener("focus", comprobar);
    window.addEventListener("online", comprobar);
    document.addEventListener("visibilitychange", comprobar);
    return () => {
      activo = false;
      controlador?.abort();
      clearTimeout(inicio);
      clearInterval(intervalo);
      window.removeEventListener("focus", comprobar);
      window.removeEventListener("online", comprobar);
      document.removeEventListener("visibilitychange", comprobar);
    };
  }, [tiendaId, sesion, cargado, abierto, suspendido, firma, revision, setCarrito, reservasEnCurso]);

  return { aplicarRetirados, revisar };
}
