import { notFound } from "next/navigation";
import { disponiblesSoloRa, esMayoristaPrincipal as esTiendaMayoristaPrincipal } from "../../lib/catalogo/reservas-solo-ra.mjs";
import { supabase } from "../../lib/supabase";
import TiendaCliente from "./TiendaCliente";
import "./villavo-catalogo.css";
import { esRaAccesoriosVillavo } from "../../lib/catalogo/pagos-local.mjs";
import { precioVentaTienda } from "../../lib/catalogo/monedas.mjs";
import { fetchSupabasePaginado, dividirEnBloques } from "../../lib/supabasePagination";
import { limitarGruposAProductos } from "../../lib/catalogo/grupos-variantes.mjs";

export const dynamic = "force-dynamic";

/* =========================================
   METADATOS PARA WHATSAPP / REDES SOCIALES
========================================= */

export async function generateMetadata({ params }) {
  try {
    const { slug } = await params;

    const {
      data: tienda,
      error,
    } = await supabase
      .from("tiendas")
      .select(
        "nombre_tienda,slug,logo_url,mensaje_portada"
      )
      .eq("slug", slug)
      .eq("activa", true)
      .single();

    if (error || !tienda) {
      return {
        title: "Catálogo digital",
        description: "Catálogo digital de productos",
      };
    }

    const nombreTienda =
      tienda.nombre_tienda || "Catálogo digital";

  const esRA =
  String(tienda.slug || "")
    .trim()
    .toLowerCase() === "mayoristas-ra";

const descripcion = esRA
  ? "RA Accesorios | Joyería y accesorios al por mayor en Colombia. Sitio web oficial: MAYORISTASRA.COM."
  : tienda.mensaje_portada ||
    `Descubre los productos de ${nombreTienda}`;

   const esTiendaRA =
  String(tienda.slug || "")
    .trim()
    .toLowerCase() === "mayoristas-ra";

const urlCatalogo = esTiendaRA
  ? "https://www.mayoristasra.com/mayoristas-ra"
  : `https://mi-catalogo-accesorios.vercel.app/${encodeURIComponent(
      tienda.slug
    )}`;

    const imagen = tienda.logo_url || null;

    return {
    title: esRA
  ? "RA Accesorios | Joyería y accesorios al por mayor"
  : nombreTienda,

      description: descripcion,

      alternates: {
        canonical: urlCatalogo,
      },

      openGraph: {
      title: esRA ? "RA Accesorios" : nombreTienda,
        description: descripcion,
        url: urlCatalogo,
        siteName: esRA ? "RA Accesorios" : nombreTienda,
        type: "website",
        locale: "es_CO",

        ...(imagen
          ? {
              images: [
                {
                  url: imagen,
                  alt: nombreTienda,
                },
              ],
            }
          : {}),
      },

      twitter: {
        card: imagen
          ? "summary_large_image"
          : "summary",

        title: esRA ? "RA Accesorios" : nombreTienda,
        description: descripcion,

        ...(imagen
          ? {
              images: [imagen],
            }
          : {}),
      },

      robots: {
        index: true,
        follow: true,
      },
    };
  } catch (error) {
    console.error(
      "ERROR GENERANDO METADATA:",
      error
    );

    return {
      title: "Catálogo digital",
      description: "Catálogo digital de productos",
    };
  }
}

/* =========================================
   PÁGINA DE LA TIENDA
========================================= */

export default async function TiendaPage({
  params,
}) {
  const { slug } = await params;

  // =========================================
  // 1. BUSCAR TIENDA
  // =========================================

  const {
    data: tienda,
    error: tiendaError,
  } = await supabase
    .from("tiendas")
   .select(
  "id,nombre_tienda,slug,whatsapp,logo_url,color_principal,color_fondo,mensaje_portada,instagram,facebook,tiktok,tipo_tienda,creado_en,negocio_id,moneda"
)
    .eq("slug", slug)
    .eq("activa", true)
    .single();

  if (tiendaError || !tienda || !tienda.negocio_id) {
    notFound();
  }

  // =========================================
  // 2. CONFIGURACIÓN PRIVADA DEL SERVIDOR
  // =========================================
  //
  // IMPORTANTE:
  // SUPABASE_SECRET_KEY solamente se utiliza
  // en este archivo del servidor.
  //
  // Nunca se envía al navegador.
  // =========================================

  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL;

  const supabaseSecretKey =
    process.env.SUPABASE_SECRET_KEY;

  if (!supabaseUrl) {
    throw new Error(
      "Falta NEXT_PUBLIC_SUPABASE_URL"
    );
  }

  if (!supabaseSecretKey) {
    throw new Error(
      "Falta SUPABASE_SECRET_KEY"
    );
  }

  // =========================================
  // 3. BUSCAR PRODUCTOS DESDE EL SERVIDOR
  // =========================================
  //
  // Usamos la clave secreta para poder leer
  // "costo" sin darle permiso público a esa
  // columna/tabla.
  //
  // El costo NO será enviado al navegador.
  // Solamente calcularemos el precio final.
  // =========================================

  let productosData = [];

  try {
    const urlProductos =
      `${supabaseUrl}` +
      `/rest/v1/productos` +
      `?select=` +
      [
        "id",
        "referencia",
        "nombre",
        "categoria",
        "descripcion",
        "foto_url",
        "foto_url_2",
        "precio_detal",
        "costo",
        "activo",
        "solo_ra",
        "cant",
        "created_at",
        "tiene_variantes",
      ].join(",") +
      `&activo=eq.true` +
      `&negocio_id=eq.${encodeURIComponent(tienda.negocio_id)}` +
      `&order=created_at.desc,id.desc`;

    const respuestaProductos =
      await fetchSupabasePaginado(urlProductos, {
        method: "GET",

        headers: {
          apikey: supabaseSecretKey,

          "Content-Type":
            "application/json",
        },

        cache: "no-store",
      });

    const textoProductos =
      await respuestaProductos.text();

    if (!respuestaProductos.ok) {
      console.error(
        "ERROR SUPABASE PRODUCTOS:",
        respuestaProductos.status,
        textoProductos
      );

      throw new Error(
        `Error cargando productos: ${respuestaProductos.status}`
      );
    }

    if (textoProductos) {
      const datosProductos =
        JSON.parse(textoProductos);

      if (Array.isArray(datosProductos)) {
        productosData = datosProductos;
      }
    }
  } catch (error) {
    console.error(
      "ERROR CARGANDO PRODUCTOS:",
      error
    );

    return (
      <main
        style={{
          padding: "40px 20px",
          maxWidth: "900px",
          margin: "auto",
        }}
      >
        <h1>{tienda.nombre_tienda}</h1>

        <h2
          style={{
            color: "red",
          }}
        >
          Error cargando productos
        </h2>

        <p>
          No fue posible cargar los productos.
        </p>
      </main>
    );
  }
// =========================================
// VISIBILIDAD + PUBLICACIÓN DE PRODUCTOS
// =========================================
//
// REGLAS:
//
// 1. visible = false
//    Siempre oculta el producto.
//
// 2. Tienda RA:
//    Los productos nuevos aparecen inmediatamente.
//
// 3. Tienda CLIENTE:
//    Los productos nuevos esperan 24 horas.
//
// 4. Si el cliente pulsa "Publicar ahora":
//    publicar_anticipadamente = true
//    y aparece inmediatamente.
//
// 5. Después de 24 horas:
//    aparece automáticamente.
//
// 6. Si created_at no existe:
//    lo tratamos como producto antiguo.
// =========================================

try {
  const urlConfiguracionProductos =
    `${supabaseUrl}` +
    `/rest/v1/tienda_productos` +
    `?select=producto_id,visible,publicar_anticipadamente` +
    `&tienda_id=eq.${encodeURIComponent(
      tienda.id
    )}` +
    `&negocio_id=eq.${encodeURIComponent(tienda.negocio_id)}` +
    `&order=producto_id.asc`;

  const respuestaConfiguracionProductos =
    await fetchSupabasePaginado(urlConfiguracionProductos, {
      method: "GET",

      headers: {
        apikey: supabaseSecretKey,

        "Content-Type":
          "application/json",
      },

      cache: "no-store",
    });

  const textoConfiguracionProductos =
    await respuestaConfiguracionProductos.text();

  if (!respuestaConfiguracionProductos.ok) {
    console.error(
      "ERROR CARGANDO CONFIGURACIÓN DE PRODUCTOS:",
      respuestaConfiguracionProductos.status,
      textoConfiguracionProductos
    );

    throw new Error(
      "No se pudo cargar la configuración de los productos."
    );
  }

  let configuracionProductos = [];

  if (textoConfiguracionProductos) {
    const datosConfiguracion =
      JSON.parse(
        textoConfiguracionProductos
      );

    if (Array.isArray(datosConfiguracion)) {
      configuracionProductos =
        datosConfiguracion;
    }
  }

  // -----------------------------------------
  // MAPA DE CONFIGURACIÓN POR PRODUCTO
  // -----------------------------------------

  const mapaConfiguracion =
    new Map();

  configuracionProductos.forEach(
    (registro) => {
      mapaConfiguracion.set(
        String(registro.producto_id),
        registro
      );
    }
  );

  // -----------------------------------------
  // ¿ES LA TIENDA PRINCIPAL DE RA?
  // -----------------------------------------

  const esTiendaRAParaPublicacion =
    String(
      tienda.tipo_tienda || ""
    )
      .trim()
      .toUpperCase() === "RA";

  const ahoraMs = Date.now();

  const VEINTICUATRO_HORAS_MS =
    24 * 60 * 60 * 1000;

  // -----------------------------------------
  // FILTRAR PRODUCTOS
  // -----------------------------------------

  productosData =
    productosData.filter(
      (producto) => {
        // Los exclusivos de RA no pueden llegar a las tiendas de clientes.
        // Este filtro se aplica en el servidor, antes de renderizar la tienda.
        if (!esTiendaRAParaPublicacion && producto.solo_ra === true) {
          return false;
        }

        const configuracion =
          mapaConfiguracion.get(
            String(producto.id)
          );

        // -------------------------------------
        // 1. OCULTO MANUALMENTE
        // -------------------------------------

        if (
          configuracion?.visible === false
        ) {
          return false;
        }

        // -------------------------------------
        // 2. RA PUBLICA INMEDIATAMENTE
        // -------------------------------------

        if (esTiendaRAParaPublicacion) {
          return true;
        }

       // -------------------------------------
// 3. PUBLICACIÓN ANTICIPADA
// -------------------------------------

if (
  configuracion
    ?.publicar_anticipadamente ===
  true
) {
  return true;
}

// -------------------------------------
// 4. PRODUCTOS QUE YA EXISTÍAN
//    CUANDO SE CREÓ LA TIENDA
// -------------------------------------
//
// Si el producto fue creado antes
// o al mismo tiempo que la tienda,
// queda publicado inmediatamente.
//
// Así una tienda nueva recibe todo
// el catálogo existente desde el inicio.
// -------------------------------------

if (
  producto.created_at &&
  tienda.creado_en
) {
  const fechaProducto =
    new Date(
      producto.created_at
    ).getTime();

  const fechaTienda =
    new Date(
      tienda.creado_en
    ).getTime();

  if (
    Number.isFinite(fechaProducto) &&
    Number.isFinite(fechaTienda) &&
    fechaProducto <= fechaTienda
  ) {
    return true;
  }
}

// -------------------------------------
// 5. PRODUCTOS SIN FECHA
//    SE CONSIDERAN ANTIGUOS
// -------------------------------------

if (!producto.created_at) {
  return true;
}

        const fechaCreacionMs =
          new Date(
            producto.created_at
          ).getTime();

        // Si por alguna razón la fecha
        // no es válida, no ocultamos un
        // producto antiguo accidentalmente.
        if (
          !Number.isFinite(
            fechaCreacionMs
          )
        ) {
          return true;
        }

        // -------------------------------------
        // 5. CALCULAR EDAD DEL PRODUCTO
        // -------------------------------------

        const edadProductoMs =
          ahoraMs - fechaCreacionMs;

        // Si ya cumplió 24 horas,
        // aparece automáticamente.
        if (
          edadProductoMs >=
          VEINTICUATRO_HORAS_MS
        ) {
          return true;
        }

        // -------------------------------------
        // MENOS DE 24 HORAS:
        // TODAVÍA NO SE PUBLICA
        // -------------------------------------

        return false;
      }
    );
} catch (error) {
  console.error(
    "ERROR APLICANDO VISIBILIDAD Y PUBLICACIÓN:",
    error
  );

  // Si falla esta comprobación,
  // no mostramos productos por seguridad.
  productosData = [];
}
  // La vitrina muestra las unidades libres. El carrito conserva su propia reserva.
  const esMayoristaPrincipal = esTiendaMayoristaPrincipal(tienda);
  const disponibilidadSoloRa = new Map();
  let idsSoloRaDisponibles = [];
  if (esMayoristaPrincipal) {
    try {
      for (const fila of await disponiblesSoloRa(tienda.id)) {
        disponibilidadSoloRa.set(Number(fila.producto_id), fila.disponible);
      }
      idsSoloRaDisponibles = [...disponibilidadSoloRa.keys()];
      productosData = productosData.filter(
        (producto) => !producto.solo_ra || disponibilidadSoloRa.has(Number(producto.id))
      );
    } catch (error) {
      console.error("Error reservas SOLO_RA:", error);
      productosData = productosData.filter((producto) => !producto.solo_ra);
    }
  }

  // =========================================
  // 4. IDENTIFICAR PRODUCTOS CON VARIANTES
  // =========================================

  const productosConVariantes =
    productosData.filter(
      (producto) =>
        producto.tiene_variantes === true
    );

  const idsProductosConVariantes =
    productosConVariantes.map(
      (producto) => producto.id
    );

  // =========================================
  // 5. CARGAR VARIANTES DESDE EL SERVIDOR
  // =========================================

  let variantesData = [];

  if (
    idsProductosConVariantes.length > 0
  ) {
    try {
      // Grupos pequeños para no exceder el tamaño máximo de las URLs
      // cuando el catálogo tenga miles de productos.
      const ids = idsProductosConVariantes
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id));

      for (const bloqueIds of dividirEnBloques(ids, 80)) {
        const urlVariantes =
          `${supabaseUrl}` +
          `/rest/v1/producto_variantes` +
          `?select=` +
          [
            "id",
            "producto_id",
            "nombre_variante",
            "referencia",
            "foto_url",
            "foto_url_2",
            "precio_detal",
            "costo",
            "activo",
            "orden",
          ].join(",") +
          `&producto_id=in.(${bloqueIds.join(",")})` +
          `&activo=eq.true` +
          `&negocio_id=eq.${encodeURIComponent(tienda.negocio_id)}` +
          `&order=orden.asc,id.asc`;

        const respuestaVariantes = await fetchSupabasePaginado(
          urlVariantes,
          {
            method: "GET",
            headers: {
              apikey: supabaseSecretKey,
              "Content-Type": "application/json",
            },
            cache: "no-store",
          }
        );

        if (!respuestaVariantes.ok) {
          const texto = await respuestaVariantes.text();
          console.error("ERROR SUPABASE VARIANTES:", texto);
          throw new Error(
            `Error cargando variantes: ${respuestaVariantes.status}`
          );
        }

        const datosVariantes = await respuestaVariantes.json();
        variantesData.push(...datosVariantes);
      }
    } catch (error) {
      console.error(
        "ERROR CARGANDO VARIANTES:",
        error
      );

      variantesData = [];
    }
  }

  // =========================================
  // 6. CARGAR PRECIOS PERSONALIZADOS
  //    DE ESTA TIENDA
  // =========================================

  let preciosPersonalizados = [];

  try {
    const urlPrecios =
      `${supabaseUrl}` +
      `/rest/v1/precios_tienda` +
      `?select=` +
      [
        "producto_id",
        "variante_id",
        "precio_sugerido",
        "actualizado_en",
      ].join(",") +
      `&tienda_id=eq.${encodeURIComponent(
        tienda.id
      )}` +
      `&negocio_id=eq.${encodeURIComponent(tienda.negocio_id)}` +
      `&order=actualizado_en.desc,id.desc`;

    const respuestaPrecios =
      await fetchSupabasePaginado(urlPrecios, {
        method: "GET",

        headers: {
          apikey: supabaseSecretKey,

          "Content-Type":
            "application/json",
        },

        cache: "no-store",
      });

    const textoPrecios =
      await respuestaPrecios.text();

    if (!respuestaPrecios.ok) {
      console.error(
        "ERROR SUPABASE PRECIOS TIENDA:",
        respuestaPrecios.status,
        textoPrecios
      );

      throw new Error(
        `Error cargando precios personalizados: ${respuestaPrecios.status}`
      );
    }

    if (textoPrecios) {
      const datosPrecios =
        JSON.parse(textoPrecios);

      if (
        Array.isArray(datosPrecios)
      ) {
        preciosPersonalizados =
          datosPrecios;
      }
    }
  } catch (error) {
    console.error(
      "ERROR CARGANDO PRECIOS PERSONALIZADOS:",
      error
    );

    preciosPersonalizados = [];
  }

  // =========================================
  // 7. BUSCAR PRECIO PERSONALIZADO
  // =========================================

  // Mapas en memoria: evitan recorrer todos los precios y variantes
  // para cada producto cuando el catálogo alcanza miles de registros.
  const mapaPreciosPersonalizados = new Map();

  for (const precio of preciosPersonalizados) {
    const clave =
      String(precio.producto_id) + ":" +
      (precio.variante_id == null ? "" : String(precio.variante_id));

    // La consulta ya viene ordenada por fecha; conservar el más reciente.
    if (!mapaPreciosPersonalizados.has(clave)) {
      mapaPreciosPersonalizados.set(clave, precio);
    }
  }

  function obtenerPrecioPersonalizado(productoId, varianteId = null) {
    const clave =
      String(productoId) + ":" +
      (varianteId == null ? "" : String(varianteId));

    const encontrado = mapaPreciosPersonalizados.get(clave);
    if (!encontrado) return null;

    const precio = Number(encontrado.precio_sugerido);
    return Number.isFinite(precio) ? precio : null;
  }

  const variantesPorProducto = new Map();

  for (const variante of variantesData) {
    const clave = String(variante.producto_id);

    if (!variantesPorProducto.has(clave)) {
      variantesPorProducto.set(clave, []);
    }

    variantesPorProducto.get(clave).push(variante);
  }

  // =========================================
  // 8. IDENTIFICAR SI ES LA TIENDA DE RA
  // =========================================

  const esTiendaRA =
    String(
      tienda.tipo_tienda || ""
    )
      .trim()
      .toUpperCase() === "RA";

  // =========================================
  // 9. PREPARAR PRODUCTOS
  // =========================================

  const productos =
    productosData.map(
      (producto) => {

        // =====================================
        // VARIANTES DEL PRODUCTO
        // =====================================

        const variantesDelProducto =
          (variantesPorProducto.get(String(producto.id)) || [])
            .sort(
              (a, b) =>
                Number(
                  a.orden || 0
                ) -
                Number(
                  b.orden || 0
                )
            )
            .map(
              (variante) => {

                // ===============================
                // PRECIO PERSONALIZADO
                // ===============================

                const precioPersonalizado =
                  obtenerPrecioPersonalizado(
                    producto.id,
                    variante.id
                  );

                // ===============================
                // PRECIO FINAL DE LA VARIANTE
                // ===============================
                //
                // MAYORISTAS RA:
                // usa COSTO.
                //
                // TIENDA CLIENTE:
                // usa precio personalizado.
                // Si no tiene, precio_detal.
                // ===============================

                const precioFinal = precioVentaTienda({
                  precioBase: esTiendaRA ? variante.costo : variante.precio_detal,
                  personalizado: precioPersonalizado,
                  moneda: tienda.moneda,
                  esRa: esTiendaRA,
                });

                // IMPORTANTE:
                // Aquí NO devolvemos "costo".

                return {
                  id: variante.id,

                  producto_id:
                    variante.producto_id,

                  nombre_variante:
                    variante.nombre_variante,

                  referencia:
                    variante.referencia,

                  foto_url:
                    variante.foto_url,

                  foto_url_2:
                    variante.foto_url_2,

                  precio:
  precioFinal,

precio_detal:
  Number(
    variante.precio_detal || 0
  ),

activo:
  variante.activo,

                  orden:
                    variante.orden,
                };
              }
            )
            // Jamás ofrecer al cliente una variante sin precio de venta válido.
            .filter((variante) =>
              Number.isFinite(variante.precio) && variante.precio > 0
            );

        // =====================================
        // ¿REALMENTE TIENE VARIANTES?
        // =====================================

        const tieneVariantes =
          producto.tiene_variantes ===
            true &&
          variantesDelProducto.length >
            0;

        // =====================================
        // PRIMERA VARIANTE
        // =====================================

        const primeraVariante =
          tieneVariantes
            ? variantesDelProducto[0]
            : null;

        // =====================================
        // PRECIO PERSONALIZADO PRODUCTO NORMAL
        // =====================================

        const precioPersonalizadoProducto =
          obtenerPrecioPersonalizado(
            producto.id,
            null
          );

        // =====================================
        // PRECIO FINAL PRODUCTO NORMAL
        // =====================================
        //
        // MAYORISTAS RA:
        // usa COSTO.
        //
        // TIENDA CLIENTE:
        // usa precio personalizado.
        // Si no tiene, precio_detal.
        // =====================================

        const precioProductoNormal = precioVentaTienda({
          precioBase: esTiendaRA ? producto.costo : producto.precio_detal,
          personalizado: precioPersonalizadoProducto,
          moneda: tienda.moneda,
          esRa: esTiendaRA,
        });

        // Un importe base COP nunca debe aparecer como USD en la tienda.
        if (!esTiendaRA && tienda.moneda === "USD" &&
            !producto.tiene_variantes && precioProductoNormal === null) {
          return null;
        }

        // No presentar productos con variantes si ninguna opción tiene precio.
        if (producto.tiene_variantes === true && !tieneVariantes) {
          return null;
        }

        // =====================================
        // PRODUCTO QUE SE ENVÍA AL NAVEGADOR
        // =====================================
        //
        // IMPORTANTE:
        // NO enviamos:
        //
        // costo
        // precio_minimo
        // infoimagen
        //
        // Solamente enviamos "precio".
        // =====================================

        return {
          id: producto.id,
          solo_ra: producto.solo_ra === true,
          // Existencias públicas únicamente para la tienda mayorista principal.
          cantidad_disponible: esMayoristaPrincipal
            ? (producto.solo_ra ? disponibilidadSoloRa.get(Number(producto.id)) ?? null : producto.cant)
            : null,

          referencia:
            primeraVariante?.referencia ||
            producto.referencia,

          nombre:
            producto.nombre,

          categoria:
            producto.categoria || "",

          descripcion:
            producto.descripcion || "",

          foto_url:
            primeraVariante?.foto_url ||
            producto.foto_url ||
            "",

          foto_url_2:
            primeraVariante?.foto_url_2 ||
            producto.foto_url_2 ||
            "",

          precio:
  primeraVariante
    ? Number(
        primeraVariante.precio ||
          0
      )
    : precioProductoNormal,

precio_detal:
  esTiendaRA
    ? Number(
        primeraVariante
          ? primeraVariante.precio_detal || 0
          : producto.precio_detal || 0
      )
    : null,

created_at:
  producto.created_at,

          tiene_variantes:
            tieneVariantes,

          variantes:
            variantesDelProducto,
        };
      }
    )
    // Nunca mostrar ni permitir vender productos con precio $0 o indefinido.
    // No sustituir por precio_detal ni por el costo privado de compra.
    .filter((producto) =>
      producto !== null &&
      Number.isFinite(producto.precio) &&
      producto.precio > 0
    );
  // =========================================
  // 10. CARGAR ANUNCIOS DE ESTA TIENDA
  // =========================================

  // Optional presentation metadata only; regular catalog remains available on errors.
  let gruposVariantes = [];
  if (esMayoristaPrincipal && process.env.RA_WEB_VARIANT_GROUPS_ENABLED === "1") {
    try {
      const negocio = encodeURIComponent(tienda.negocio_id);
      const signal = AbortSignal.timeout(8000);
      const readGroups = async (query) => {
        const res = await fetchSupabasePaginado(supabaseUrl + "/rest/v1/" + query, {
          headers: {apikey:supabaseSecretKey,"Content-Type":"application/json"}, cache:"no-store", signal
        });
        if (!res.ok) throw new Error("Grupos no disponibles");
        const rows=await res.json();
        if(!Array.isArray(rows)) throw new Error("Respuesta inválida");
        return rows;
      };
      const groups = await readGroups("ra_web_variant_groups?select=id,name,option_type,cover_product_id&business_id=eq."+negocio+"&published=eq.true&order=id");
      const allMembers=[];
      for (const ids of dividirEnBloques(groups.map(g=>g.id),40)) {
        const rows=await readGroups("ra_web_variant_group_members?select=group_id,product_id,label,position,product:ra_productos_principal(fuente_catalogo_id,negocio_id,referencia,activo_administrativo,tiene_variantes)&business_id=eq."+negocio+"&group_id=in.("+ids.join(",")+")&order=group_id,position");
        allMembers.push(...rows);
      }
      gruposVariantes=groups.map(g=>{
        const members=allMembers.filter(m=>m.group_id===g.id);
        if(members.some(m=>m.product?.negocio_id!==tienda.negocio_id || m.product?.fuente_catalogo_id==null || m.product?.activo_administrativo!==true || m.product?.tiene_variantes===true)) return null;
        return {id:g.id,name:g.name,optionType:g.option_type,coverWebProductId:members.find(m=>m.product_id===g.cover_product_id)?.product?.fuente_catalogo_id,
          members:members.map(m=>({webProductId:m.product.fuente_catalogo_id,reference:m.product.referencia,label:m.label}))};
      }).filter(g=>g && g.members.length>=2);
      gruposVariantes = limitarGruposAProductos(gruposVariantes, productos);
    } catch (e) {
      console.error("Agrupaciones comerciales no disponibles; se conserva el catálogo individual.");
    }
  }

  let anuncios = [];

  try {
    const ahora = new Date().toISOString();

    const urlAnuncios =
      `${supabaseUrl}` +
      `/rest/v1/anuncios_tienda` +
      `?select=` +
      [
        "id",
        "tipo",
        "titulo",
        "mensaje",
        "texto_boton",
        "enlace_boton",
        "color_fondo",
        "color_texto",
        "imagen_url",
        "fecha_inicio",
        "fecha_fin",
        "orden",
      ].join(",") +
      `&tienda_id=eq.${encodeURIComponent(
        tienda.id
      )}` +
      `&activo=eq.true` +
      `&order=orden.asc,id.asc`;

    const respuestaAnuncios =
      await fetchSupabasePaginado(urlAnuncios, {
        method: "GET",

        headers: {
          apikey: supabaseSecretKey,

          "Content-Type":
            "application/json",
        },

        cache: "no-store",
      });

    const textoAnuncios =
      await respuestaAnuncios.text();

    if (!respuestaAnuncios.ok) {
      console.error(
        "ERROR SUPABASE ANUNCIOS:",
        respuestaAnuncios.status,
        textoAnuncios
      );

      throw new Error(
        `Error cargando anuncios: ${respuestaAnuncios.status}`
      );
    }

    if (textoAnuncios) {
      const datosAnuncios =
        JSON.parse(textoAnuncios);

      if (Array.isArray(datosAnuncios)) {
        anuncios = datosAnuncios.filter(
          (anuncio) => {
            const inicioValido =
              !anuncio.fecha_inicio ||
              anuncio.fecha_inicio <= ahora;

            const finValido =
              !anuncio.fecha_fin ||
              anuncio.fecha_fin >= ahora;

            return (
              inicioValido && finValido
            );
          }
        );
      }
    }
  } catch (error) {
    console.error(
      "ERROR CARGANDO ANUNCIOS:",
      error
    );

    anuncios = [];
  }

  // =========================================
  // 11. CATÁLOGO
  // =========================================

 return (
  <main data-villavo-catalogo={esRaAccesoriosVillavo(tienda) ? "" : undefined}>
{/* META PIXEL - SOLO TIENDA RA */}
{esTiendaRA && (
  <>
    <script
      dangerouslySetInnerHTML={{
        __html: `
          !function(f,b,e,v,n,t,s)
          {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
          n.callMethod.apply(n,arguments):n.queue.push(arguments)};
          if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
          n.queue=[];t=b.createElement(e);t.async=!0;
          t.src=v;s=b.getElementsByTagName(e)[0];
          s.parentNode.insertBefore(t,s)}(window, document,'script',
          'https://connect.facebook.net/en_US/fbevents.js');
          fbq('init', '1045814194042910');
          fbq('track', 'PageView');
        `,
      }}
    />

    <noscript>
      <img
        height="1"
        width="1"
        style={{ display: "none" }}
        src="https://www.facebook.com/tr?id=1045814194042910&ev=PageView&noscript=1"
        alt=""
      />
    </noscript>
  </>
)}
    {esTiendaRA && (
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Organization",
            name: "RA Accesorios",
            url: "https://www.mayoristasra.com/mayoristas-ra",
            logo: tienda.logo_url || undefined,
            description:
              "Joyería y accesorios al por mayor en Colombia.",
            address: {
              "@type": "PostalAddress",
              addressLocality: "Villavicencio",
              addressRegion: "Meta",
              addressCountry: "CO",
            },
          }),
        }}
      />
    )}

    <TiendaCliente
  tiendaId={tienda.id}
  moneda={esTiendaRA ? "COP" : tienda.moneda || "COP"}
  esMayoristaPrincipal={esMayoristaPrincipal}
  esLocalVillavo={esRaAccesoriosVillavo(tienda)}

  tipoTienda={
    tienda.tipo_tienda || "CLIENTE"
  }
        nombreTienda={
          tienda.nombre_tienda
        }

        logoUrl={
          tienda.logo_url || ""
        }

        whatsapp={
          tienda.whatsapp || ""
        }

        colorPrincipal={
          tienda.color_principal ||
          "#000000"
        }

        colorFondo={
          tienda.color_fondo ||
          "#FFFFFF"
        }

        mensajePortada={
          tienda.mensaje_portada ||
          ""
        }

        instagram={
          tienda.instagram || ""
        }

        facebook={
          tienda.facebook || ""
        }

        tiktok={
          tienda.tiktok || ""
        }

                productos={
          productos
        }
        gruposVariantes={gruposVariantes}
        idsSoloRaDisponibles={idsSoloRaDisponibles}

        anuncios={
          anuncios
        }
      />
    </main>
  );
}
