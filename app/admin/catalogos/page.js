"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { VERSIONES_CATALOGO, normalizarRef } from "../../../lib/catalogo/canva-paginas.mjs";
import { recibirPdfConProgreso } from "../../../lib/catalogo/pdf-progress.mjs";
import styles from "./catalogos.module.css";

const api = "/api/catalogos-clientes";

async function consultar(query, signal) {
  const r = await fetch(api + query, { cache: "no-store", signal });
  const data = await r.json();
  if (!r.ok) throw Object.assign(new Error(data.mensaje), { status: r.status });
  return data;
}

function Personalizar({ version }) {
  const material = VERSIONES_CATALOGO.find(v => v.slug === version).material;
  const [indice, setIndice] = useState(null);
  const [intento, setIntento] = useState(0);
  const [modo, setModo] = useState("incluir");
  const [seleccion, setSeleccion] = useState(new Set());
  const [busqueda, setBusqueda] = useState("");
  const [mensaje, setMensaje] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [estado, setEstado] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    setIndice(null); setMensaje("");
    consultar("?vista=referencias&slug=" + version, abort.signal)
      .then(datos => {
        setIndice(datos);
        setSeleccion(prev => new Set(datos.referencias.filter(r => prev.has(r))));
      }).catch(e => { if (!abort.signal.aborted) setMensaje(e.message); });
    return () => abort.abort();
  }, [version, intento]);

  function alternar(ref) {
    setSeleccion(prev => { const next = new Set(prev); if (next.has(ref)) next.delete(ref); else next.add(ref); return next; });
    setMensaje("");
  }
  const tokens = busqueda.trim().split(/[\s,;]+/).filter(Boolean).map(normalizarRef);
  const filtro = tokens.length === 1 ? tokens[0] : "";
  const visibles = (indice?.referencias || []).filter(r => tokens.length > 1 ? tokens.includes(r) : r.includes(filtro));
  function agregarLista() {
    const faltan = tokens.filter(r => !indice.referencias.includes(r));
    if (faltan.length) { setMensaje("No encontramos en esta versión: " + [...new Set(faltan)].join(", ")); return; }
    setSeleccion(prev => new Set([...prev, ...tokens])); setBusqueda(""); setMensaje("");
  }
  async function descargar() {
    setOcupado(true); setMensaje(""); setEstado("Preparando tu PDF…");
    try {
      const r = await fetch(api, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: version, modo, edicion: indice.edicion, referencias: [...seleccion] }) });
      const blob = await recibirPdfConProgreso(r, ({ etapa }) => setEstado(etapa));
      const enlace = document.createElement("a");
      const url = URL.createObjectURL(blob);
      enlace.href = url; enlace.download = version + "-personalizado.pdf";
      document.body.appendChild(enlace); enlace.click(); enlace.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      setEstado("Tu PDF personalizado está listo.");
    } catch (e) { setMensaje(e.message); setEstado(""); }
    finally { setOcupado(false); }
  }
  const cantidad = modo === "incluir" ? seleccion.size : (indice?.referencias.length || 0) - seleccion.size;
  return <div className={styles.custom}>
    <fieldset disabled={ocupado || !indice}>
      <legend>Referencias del catálogo</legend>
      <div className={styles.modes}>{[["incluir", "Incluir solo las elegidas"], ["excluir", "Excluir las elegidas"]].map(([id, texto]) =>
        <label key={id}><input type="radio" name="modo" checked={modo === id} onChange={() => setModo(id)}/>{texto}</label>)}</div>
      <label className={styles.label} htmlFor="buscar-ref">Busca una referencia o pega una lista</label>
      <div className={styles.search}><input id="buscar-ref" value={busqueda} placeholder={material === "Rodio" ? "Ej. RA7789, RA7790" : "Ej. AC1888, AC1889"}
        onChange={e => setBusqueda(e.target.value)} onKeyDown={e => { if (e.key === "Enter" && tokens.length) agregarLista(); }}/>
        <button type="button" onClick={agregarLista} disabled={!tokens.length}>Marcar lista</button></div>
      {indice && <div className={styles.checks}>{visibles.map(ref => <label key={ref}>
        <input type="checkbox" checked={seleccion.has(ref)} onChange={() => alternar(ref)}/>{ref}</label>)}
        {!visibles.length && <p>Sin coincidencias en esta versión.</p>}</div>}
      {seleccion.size > 0 && <button className={styles.clear} onClick={() => setSeleccion(new Set())}>Limpiar selección ({seleccion.size})</button>}
    </fieldset>
    {!indice && !mensaje && <p role="status">Cargando referencias…</p>}
    {indice && <p>{cantidad} {cantidad === 1 ? "referencia en tu PDF" : "referencias en tu PDF"} · Incluye la portada de {material.toLowerCase()}.
      {indice.sinIdentificar > 0 && <small>Las páginas sin referencia identificada se incluyen solo en el catálogo completo.</small>}</p>}
    <button className={styles.primary} disabled={!indice || !cantidad || !seleccion.size || ocupado} onClick={descargar}>Descargar PDF personalizado</button>
    {estado && <p role="status">{estado}</p>}
    {mensaje && <div role="alert" className={styles.error}>{mensaje} <button onClick={() => setIntento(i => i+1)}>Actualizar referencias</button></div>}
  </div>;
}

export default function CatalogosClientes() {
  const router = useRouter();
  const [versiones, setVersiones] = useState([]);
  const [recarga, setRecarga] = useState(0);
  const [error, setError] = useState("");
  const [cargando, setCargando] = useState(true);
  const [descargando, setDescargando] = useState("");
  const [personalizar, setPersonalizar] = useState(false);
  const [version, setVersion] = useState("");

  useEffect(() => {
    const abort = new AbortController();
    setCargando(true); setError("");
    consultar("", abort.signal).then(data => {
      setVersiones(data.versiones);
      const listas = data.versiones.filter(v => v.lista);
      setVersion(prev => listas.some(v => v.slug === prev) ? prev : listas[0]?.slug || "");
    }).catch(e => {
      if (abort.signal.aborted) return;
      if (e.status === 401) router.replace("/login");
      setError(e.message);
    }).finally(() => { if (!abort.signal.aborted) setCargando(false); });
    return () => abort.abort();
  }, [recarga, router]);

  async function descargar(slug) {
    setDescargando(slug); setError("");
    try { const { url } = await consultar("?slug=" + slug); window.location.assign(url); }
    catch (e) { setError(e.message); }
    finally { setDescargando(""); }
  }
  return <main className={styles.page}><div className={styles.wrap}>
    <Link href="/admin" className={styles.back}>← Mi negocio</Link>
    <header><h1>Catálogos PDF actualizados</h1><p>Descarga el catálogo actualizado con los precios que quieras mostrar.</p></header>
    {cargando && <p role="status">Consultando las versiones disponibles…</p>}
    {["Acero", "Rodio"].map(material => <section key={material} className={styles.card} aria-label={"Catálogos completos de " + material.toLowerCase()}>
      <h2>{material}</h2>
      {versiones.filter(v => v.material === material).map(v => <div key={v.slug} className={styles.row}>
        <div><h3>{v.nombre}</h3><small>{v.lista ? v.paginas + " páginas · " + (v.bytes / 1000000).toLocaleString("es-CO", { maximumFractionDigits: 1 }) + " MB" : "En actualización"}</small></div>
        <button aria-label={"Descargar PDF · " + material + " · " + v.nombre} className={styles.primary} disabled={!v.lista || !!descargando}
          onClick={() => descargar(v.slug)}>{descargando === v.slug ? "Abriendo…" : "Descargar PDF"}</button>
      </div>)}
    </section>)}
    {error && <p role="alert" className={styles.error}>{error}</p>}
    {!cargando && (error || versiones.some(v => !v.lista)) && <button className={styles.clear} onClick={() => setRecarga(i => i+1)}>Actualizar lista</button>}
    <section className={styles.card}>
      <button className={styles.toggle} aria-expanded={personalizar} aria-controls="seleccion-pdf" onClick={() => setPersonalizar(v => !v)}>
        <span>Personalizar por referencia</span><span aria-hidden="true">{personalizar ? "−" : "+"}</span></button>
      {personalizar && <div id="seleccion-pdf"><label className={styles.label} htmlFor="version-pdf">Versión del catálogo</label>
        <select id="version-pdf" value={version} onChange={e => setVersion(e.target.value)} disabled={!version}>
          {!version && <option value="">Esperando una versión disponible</option>}
          {VERSIONES_CATALOGO.map(v => <option key={v.slug} value={v.slug} disabled={!versiones.some(x => x.slug === v.slug && x.lista)}>{v.material} · {v.nombre}</option>)}
        </select>
        {version && <Personalizar key={version} version={version}/>}
      </div>}
    </section>
  </div></main>;
}
