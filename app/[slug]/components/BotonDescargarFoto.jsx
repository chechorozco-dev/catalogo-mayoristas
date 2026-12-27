"use client";

import { useEffect, useRef, useState } from "react";
import { obtenerArchivoFoto, urlFotoParaVista } from "../../../lib/catalogo/fotos-web.mjs";

function descargarArchivo(archivo) {
  const enlace = document.createElement("a");
  enlace.href = URL.createObjectURL(archivo);
  enlace.download = archivo.name;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  // Safari puede iniciar la descarga después de que termine el clic.
  setTimeout(() => URL.revokeObjectURL(enlace.href), 60_000);
}

function usaFotosApple() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

// También funciona en navegadores integrados que bloquean la descarga directa.
function GuardarManualmente({ src, titulo, cerrar }) {
  const dialogo = useRef(null);
  const [fallo, setFallo] = useState(false);
  useEffect(() => { dialogo.current.showModal(); }, []);

  return (
    <dialog ref={dialogo} className="guardar-foto" aria-label={titulo} onClose={cerrar}>
      {fallo ? (
        <p>La foto no está disponible. Inténtalo de nuevo más tarde.</p>
      ) : (
        <>
          <p>Mantén presionada la foto o haz clic derecho sobre ella y elige guardar la imagen.</p>
          <img src={urlFotoParaVista(src, 1400)} alt={titulo} onError={() => setFallo(true)} />
        </>
      )}
      <button type="button" onClick={cerrar}>Cerrar</button>
    </dialog>
  );
}

export default function BotonDescargarFoto({ src, referencia, numero }) {
  const [cargando, setCargando] = useState(false);
  const [manual, setManual] = useState(false);
  const solicitud = useRef(null);
  const titulo = `Descargar foto ${numero} de ${referencia || "este producto"}`;

  useEffect(() => () => {
    // Las descargas pueden terminar aunque el cliente pase a la siguiente
    // foto. En iOS evitamos abrir el menú de una foto que ya no está viendo.
    if (solicitud.current && usaFotosApple()) solicitud.current.abort();
  }, [src]);

  async function descargar(evento) {
    evento.stopPropagation();
    if (solicitud.current) return;
    const control = new AbortController();
    solicitud.current = control;
    setCargando(true);
    const limite = setTimeout(() => control.abort(), 20_000);
    try {
      const archivo = await obtenerArchivoFoto(src, referencia, numero, control.signal);
      clearTimeout(limite);
      if (control.signal.aborted) return;
      if (usaFotosApple()) {
        // El menú de iOS incluye «Guardar imagen» para añadirla a Fotos.
        const datos = { files: [archivo] };
        if (!navigator.share || !navigator.canShare?.(datos)) {
          setManual(true);
          return;
        }
        try {
          await navigator.share(datos);
        } catch (error) {
          // Si el usuario cancela, no iniciar otra descarga.
          if (error.name !== "AbortError") setManual(true);
        }
      } else {
        descargarArchivo(archivo);
      }
    } catch {
      setManual(true);
    } finally {
      clearTimeout(limite);
      solicitud.current = null;
      setCargando(false);
    }
  }

  return (
    <>
      <button type="button" className="boton-descargar-foto" title={titulo}
        aria-label={cargando ? "Preparando foto…" : titulo} aria-busy={cargando}
        disabled={cargando} onClick={descargar}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          {cargando ? <path d="M21 12a9 9 0 1 1-9-9" /> :
            <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />}
        </svg>
      </button>
      {manual && <GuardarManualmente src={src} titulo={titulo} cerrar={() => setManual(false)} />}
    </>
  );
}
