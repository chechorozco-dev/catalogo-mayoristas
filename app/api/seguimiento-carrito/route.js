import {sesionOriginal,esSesionCompartida} from "../../../lib/catalogo/sesion-carrito-servidor.mjs";
export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const body = await request.json();

    const {
  sesion_id,
  tienda_id,
  visitante_id = "",
  estado = "EN_PROCESO",
  productos = [],
  nombre_cliente = "",
  cedula_cliente = "",
  telefono_cliente = "",
  correo_cliente = "",
  direccion_cliente = "",
  ciudad = "",
  forma_pago = "",
} = body || {};

    // ========================================
    // VALIDACIONES BÁSICAS
    // ========================================

    if (!sesion_id || !tienda_id) {
      return Response.json(
        {
          ok: false,
          error:
            "Faltan sesion_id o tienda_id.",
        },
        {
          status: 400,
        }
      );
    }
const visitanteLimpio =
  String(visitante_id || "").trim();

if (
  visitanteLimpio &&
  !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    visitanteLimpio
  )
) {
  return Response.json(
    {
      ok: false,
      error: "Identificador de visitante no válido.",
    },
    { status: 400 }
  );
}
    const estadosPermitidos = [
      "EN_PROCESO",
      "CHECKOUT",
      "COMPLETADO",
      "ABANDONADO",
    ];

    if (!estadosPermitidos.includes(estado)) {
      return Response.json(
        {
          ok: false,
          error: "Estado no válido.",
        },
        {
          status: 400,
        }
      );
    }

    const productosLimpios =
      Array.isArray(productos)
        ? productos.map((item) => ({
            producto_id:
              item.id_producto ||
              item.producto_id ||
              item.id ||
              null,

            variante_id:
              item.variante_id || null,

            nombre:
              String(item.nombre || "").slice(
                0,
                200
              ),

            referencia:
              String(
                item.referencia || ""
              ).slice(0, 100),

            variante:
              String(
                item.variante_nombre ||
                  item.variante ||
                  ""
              ).slice(0, 150),

            cantidad: Math.max(
              0,
              Number(item.cantidad || 0)
            ),

            precio: Math.max(
              0,
              Number(item.precio || 0)
            ),
          }))
        : [];

    const cantidadProductos =
      productosLimpios.reduce(
        (total, item) =>
          total +
          Number(item.cantidad || 0),
        0
      );

    const subtotal =
      productosLimpios.reduce(
        (total, item) =>
          total +
          Number(item.precio || 0) *
            Number(item.cantidad || 0),
        0
      );

    // ========================================
    // SUPABASE
    // ========================================

    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL;

    const supabaseSecretKey =
      process.env.SUPABASE_SECRET_KEY;

    if (
      !supabaseUrl ||
      !supabaseSecretKey
    ) {
      console.error(
        "Faltan variables de Supabase."
      );

      return Response.json(
        {
          ok: false,
          error:
            "Error de configuración del servidor.",
        },
        {
          status: 500,
        }
      );
    }

    const compartida=esSesionCompartida(sesion_id);
    let sesionReal=sesion_id;
    if(compartida){
      try{sesionReal=await sesionOriginal(tienda_id,sesion_id);}
      catch{return Response.json({ok:false,codigo:'CART_MOVED'},{status:409});}
    }
    const ahora =
      new Date().toISOString();

    // ========================================
    // BUSCAR SI YA EXISTE EL CARRITO
    // ========================================

    const urlBuscar =
      `${supabaseUrl}` +
      `/rest/v1/carritos_web` +
      `?select=id,estado,ultima_actividad,ra_live_cart_access(device_session),visitante_id,completado_en,nombre_cliente,cedula_cliente,telefono_cliente,correo_cliente,direccion_cliente,ciudad,forma_pago` +
      `&sesion_id=eq.${encodeURIComponent(
        sesionReal
      )}` +
      `&tienda_id=eq.${encodeURIComponent(
        tienda_id
      )}` +
      `&limit=1`;

    const respuestaBuscar =
      await fetch(urlBuscar, {
        method: "GET",

        headers: {
          apikey: supabaseSecretKey,
          "Content-Type":
            "application/json",
        },

        cache: "no-store",
      });

    if (!respuestaBuscar.ok) {
      const texto =
        await respuestaBuscar.text();

      console.error(
        "ERROR BUSCANDO CARRITO:",
        respuestaBuscar.status,
        texto
      );

      throw new Error(
        "No se pudo buscar el carrito."
      );
    }

    const existentes =
      await respuestaBuscar.json();

    const carritoExistente =
      Array.isArray(existentes)
        ? existentes[0]
        : null;

    // ========================================
    // DATOS QUE GUARDAREMOS
    // ========================================
if (
  carritoExistente?.estado === "COMPLETADO"
) {
  return Response.json({
    ok: true,
    accion: "YA_COMPLETADO",
    carrito: {id:carritoExistente.id,estado:"COMPLETADO"},
  });
}
    const acceso=carritoExistente?.ra_live_cart_access;
    const dispositivo=(Array.isArray(acceso)?acceso[0]:acceso)?.device_session;
    if((dispositivo&&dispositivo!==sesion_id)||(compartida&&!dispositivo)){
      return Response.json({ok:false,codigo:"CART_MOVED"},{status:409});
    }
    const datos = {
  sesion_id:
    String(sesionReal).slice(0, 200),

  visitante_id:
    carritoExistente?.visitante_id ||
    visitanteLimpio ||
    null,

  tienda_id,

      estado,

      productos: productosLimpios,

      cantidad_productos:
        cantidadProductos,

      subtotal,

      nombre_cliente:
  String(
    nombre_cliente ||
      carritoExistente?.nombre_cliente ||
      ""
  ).slice(0, 200) || null,

cedula_cliente:
  String(
    cedula_cliente ||
      carritoExistente?.cedula_cliente ||
      ""
  ).slice(0, 30) || null,

telefono_cliente:
  String(
    telefono_cliente ||
      carritoExistente?.telefono_cliente ||
      ""
  ).slice(0, 30) || null,

correo_cliente:
  String(
    correo_cliente ||
      carritoExistente?.correo_cliente ||
      ""
  ).slice(0, 200) || null,

direccion_cliente:
  String(
    Object.hasOwn(body, "direccion_cliente") ? direccion_cliente || "" : carritoExistente?.direccion_cliente || ""
  ).slice(0, 300) || null,

ciudad:
  String(
    ciudad ||
      carritoExistente?.ciudad ||
      ""
  ).slice(0, 200) || null,

forma_pago:
  String(
    forma_pago ||
      carritoExistente?.forma_pago ||
      ""
  ).slice(0, 50) || null,

      ultima_actividad: ahora,

      completado_en:
  estado === "COMPLETADO"
    ? carritoExistente?.completado_en || ahora
    : null,
    };

    // ========================================
    // ACTUALIZAR SI YA EXISTE
    // ========================================

    if (carritoExistente?.id) {
      const urlActualizar =
        `${supabaseUrl}` +
        `/rest/v1/carritos_web` +
        `?id=eq.${encodeURIComponent(
          carritoExistente.id
        )}&estado=neq.COMPLETADO&ultima_actividad=eq.${encodeURIComponent(carritoExistente.ultima_actividad)}`;

      const respuestaActualizar =
        await fetch(urlActualizar, {
          method: "PATCH",

          headers: {
            apikey:
              supabaseSecretKey,

            "Content-Type":
              "application/json",

            Prefer:
              "return=representation",
          },

          body: JSON.stringify(datos),

          cache: "no-store",
        });

      const texto =
        await respuestaActualizar.text();

      if (!respuestaActualizar.ok) {
        console.error(
          "ERROR ACTUALIZANDO CARRITO:",
          respuestaActualizar.status,
          texto
        );

        throw new Error(
          "No se pudo actualizar el carrito."
        );
      }

      const actualizado =
        texto ? JSON.parse(texto) : [];

      if (!actualizado?.length) return Response.json({ok:false,codigo:"CART_STALE"},{status:409});
      return Response.json({
        ok: true,
        accion: "ACTUALIZADO",
        carrito:
          actualizado?.[0]?{id:actualizado[0].id,estado:actualizado[0].estado}:null,
      });
    }

    // ========================================
    // CREAR NUEVO CARRITO
    // ========================================

    const urlCrear =
      `${supabaseUrl}` +
      `/rest/v1/carritos_web`;

    const respuestaCrear =
      await fetch(urlCrear, {
        method: "POST",

        headers: {
          apikey: supabaseSecretKey,

          "Content-Type":
            "application/json",

          Prefer:
            "return=representation",
        },

        body: JSON.stringify(datos),

        cache: "no-store",
      });

    const textoCrear =
      await respuestaCrear.text();

    if (!respuestaCrear.ok) {
      console.error(
        "ERROR CREANDO CARRITO:",
        respuestaCrear.status,
        textoCrear
      );

      throw new Error(
        "No se pudo crear el carrito."
      );
    }

    const creado =
      textoCrear
        ? JSON.parse(textoCrear)
        : [];

    return Response.json({
      ok: true,
      accion: "CREADO",
      carrito: creado?.[0]?{id:creado[0].id,estado:creado[0].estado}:null,
    });
  } catch (error) {
    console.error(
      "ERROR SEGUIMIENTO CARRITO:",
      error
    );

    return Response.json(
      {
        ok: false,
        error:
          "No se pudo guardar el seguimiento del carrito.",
      },
      {
        status: 500,
      }
    );
  }
}