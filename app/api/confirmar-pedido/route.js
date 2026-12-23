import { consultarDisponibilidadCarrito } from "../../../lib/catalogo/consultar-carrito.mjs";
import { tieneTarifa } from "../../../lib/catalogo/ciudades.mjs";
import { OFICINA_PENDIENTE, cedulaCompraValida, ciudadPermiteContraentrega, entregaMayorista, permiteContraentrega } from "../../../lib/catalogo/checkout.mjs";
import { esMayoristaPrincipal } from "../../../lib/catalogo/reservas-solo-ra.mjs";
import {pedidoDirectoHabilitado,registrarPedidoDirecto,directRequestKey,buscarPedidoDirecto} from '../../../lib/integraciones/pedidosDirectos.mjs';
import {revisarPedidosMake,registrarResultadoMake} from "../../../lib/integraciones/pedidosMakeControl.mjs";
import { registrarActividadWeb } from "../../../lib/integraciones/actividad.mjs";
import { after } from "next/server";
import {
  esRaAccesoriosVillavo,
  esFormaPagoLocalValida,
  PAGO_POR_ACORDAR,
  calcularTotalesVillavo,
} from "../../../lib/catalogo/pagos-local.mjs";

function carritoActualizado(retirados) {
  return Response.json({ ok: false, codigo: "CARRITO_ACTUALIZADO", retirados }, {
    status: 409, headers: { "Cache-Control": "no-store" },
  });
}

// En la compra directa, ra_web_order_enqueue valida la ciudad en la misma
// transacción. Los flujos sin esa transacción deben comprobarla antes de guardar.
async function consultarTarifa(ciudadId) {
  const respuesta = await fetch(
    process.env.NEXT_PUBLIC_SUPABASE_URL +
      "/rest/v1/ciudades_envio?select=ciudad_id,ciudad_departamento,tiempo_estimado,costo_envio,activa,pago_en_casa,validar_recaudo_web" +
      "&ciudad_id=eq." + encodeURIComponent(ciudadId) + "&limit=1",
    { headers: { apikey: process.env.SUPABASE_SECRET_KEY,
      Authorization: "Bearer " + process.env.SUPABASE_SECRET_KEY },
      cache: "no-store" }
  );
  if (!respuesta.ok) throw new Error("SHIPPING_UNAVAILABLE");
  const ciudad = (await respuesta.json())?.[0];
  if (!tieneTarifa(ciudad) || Number(ciudad.costo_envio) > 500000) {
    throw new Error("INVALID_SHIPPING_CITY");
  }
  return ciudad;
}

async function procesarPOST(request) {
  try {
    let pedido = await request.json();

    // La política de Villavo se verifica contra una tienda real en la base:
    // no confiamos en ningún booleano o descuento recibido del navegador.
    const tiendaId = String(pedido?.tienda_id || "").trim();
    if (!/^[a-f0-9-]{36}$/i.test(tiendaId)) {
      return Response.json({ ok: false, error: "Tienda del pedido inválida." }, { status: 400 });
    }
    const respuestaTienda = await fetch(
      process.env.NEXT_PUBLIC_SUPABASE_URL +
        "/rest/v1/tiendas?select=id,slug,tipo_tienda,negocio_id,activa,creado_en&id=eq." +
        encodeURIComponent(tiendaId) + "&limit=1",
      { headers: { apikey: process.env.SUPABASE_SECRET_KEY,
        Authorization: "Bearer " + process.env.SUPABASE_SECRET_KEY },
        cache: "no-store" }
    );
    if (!respuestaTienda.ok) {
      return Response.json({ ok:false, error:"No pudimos verificar la tienda. Inténtalo más tarde." }, { status:503 });
    }
    const tiendaActual = (await respuestaTienda.json())?.[0];
    if (!tiendaActual?.activa) {
      return Response.json({ ok:false, error:"La tienda no está activa." }, { status:400 });
    }
    let directo;
    try {
      directo=await pedidoDirectoHabilitado(tiendaActual);
      if(!directo){
        const control=await revisarPedidosMake("web-confirmar-pedido");
        if(!control.activo)throw Error("Los pedidos están temporalmente en mantenimiento.");
      }
    } catch {
      return Response.json({ok:false,error:"El servicio de pedidos está temporalmente en mantenimiento. Inténtalo nuevamente."},
        {status:503,headers:{"Retry-After":"120","Cache-Control":"no-store"}});
    }
    const claveDirecta = directo ? directRequestKey(pedido, pedido.confirmacion_id) : null;
    if (directo) {
      const existente = await buscarPedidoDirecto(tiendaActual, claveDirecta);
      if (existente) return Response.json({ ok: true, pedido_id: existente.id, numero_pedido: existente.numero_pedido });
    }
    const esPrincipal = esMayoristaPrincipal(tiendaActual);
    if (esPrincipal && !cedulaCompraValida(pedido.cliente?.cedula)) {
      return Response.json({ ok: false, error: "Vuelve a «Tus datos» y escribe tu número de cédula." }, { status: 400 });
    }
    if (esRaAccesoriosVillavo(tiendaActual)) {
      const modalidad = String(pedido?.modalidad_entrega || "").toUpperCase();
      const metodo = String(pedido?.pago?.forma_pago || "").toUpperCase();

      if (!["RECOGER","ENVIO"].includes(modalidad)) {
        return Response.json({
          ok: false,
          error: "Elige si recogerás tu pedido o necesitas envío a domicilio.",
        }, { status: 400 });
      }
      // La tienda no solicita ni confirma pagos en el checkout.
      // Rechazamos métodos antiguos (efectivo, transferencia, contraentrega)
      // para impedir que se interpreten como pagos ya acordados.
      if (!esFormaPagoLocalValida(metodo, modalidad)) {
        return Response.json({
          ok: false,
          error: "La forma de pago se acordará por WhatsApp. Actualiza la página y confirma nuevamente.",
        }, { status: 400 });
      }

      let ciudadVerificada = null;
      let tarifaEnvio = 0;
      if (modalidad === "ENVIO") {
        const ciudadId = String(pedido?.cliente?.ciudad_id || "").trim();
        const direccion = String(pedido?.cliente?.direccion || "").trim();
        if (!ciudadId || ciudadId.length > 150 || !direccion || direccion.length > 220) {
          return Response.json({
            ok: false,
            error: "Para envío debes proporcionar una ciudad de la lista y una dirección de entrega.",
          }, { status: 400 });
        }
        ciudadVerificada = await consultarTarifa(ciudadId);
        tarifaEnvio = Number(ciudadVerificada.costo_envio);
      }

      const totales = calcularTotalesVillavo(pedido?.productos, modalidad, tarifaEnvio);
      if (!totales) {
        return Response.json({ok:false,error:"Los importes del pedido no son válidos."}, {status:400});
      }
      pedido = {
        ...pedido,
        modalidad_entrega: modalidad,
        pago: { ...pedido.pago, forma_pago: PAGO_POR_ACORDAR },
        valores: totales,
        cliente: modalidad === "RECOGER" ? {
          ...pedido.cliente,
          direccion: "RECOGEN EN LOCAL",
          ciudad_id: null,
          ciudad_departamento: "Villavicencio, Meta",
          tiempo_estimado: "Recoger en el local",
        } : {
          ...pedido.cliente,
          direccion: String(pedido.cliente.direccion).trim(),
          ciudad_id: ciudadVerificada.ciudad_id,
          ciudad_departamento: ciudadVerificada.ciudad_departamento,
          tiempo_estimado: ciudadVerificada.tiempo_estimado || "",
        },
      };
    }

    // ========================================
    // 1. VALIDAR PRODUCTOS RECIBIDOS
    // ========================================

    const productosRecibidos = Array.isArray(
      pedido?.productos
    )
      ? pedido.productos
      : [];

    if (!productosRecibidos.length) {
      return Response.json(
        {
          ok: false,
          error: "El pedido no tiene productos.",
        },
        {
          status: 400,
        }
      );
    }

    // Comprobar la publicación real antes de reservar, crear o enviar el pedido.
    // Los checkouts antiguos también deben revisar las referencias retiradas.
    const pago = pedido?.pago?.forma_pago;
    const validarContraentrega = esPrincipal && pago === "CONTRA_ENTREGA";
    let disponibilidad;
    try {
      disponibilidad = await consultarDisponibilidadCarrito(tiendaActual, productosRecibidos, {
        incluirPrecioMayorista: validarContraentrega,
      });
    } catch {
      return Response.json({ ok: false,
        error: "No pudimos comprobar la disponibilidad. Tus productos siguen guardados; vuelve a intentar." },
        { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    if (disponibilidad.retirados.length) {
      return carritoActualizado(disponibilidad.retirados);
    }
    if (esPrincipal && pago !== "TRANSFERENCIA" && pago !== "CONTRA_ENTREGA") {
      return Response.json({ ok: false, error: "Elige cómo quieres pagar." }, { status: 400 });
    }
    if (validarContraentrega) {
      let subtotalPedido = 0;
      let subtotalCatalogo = 0;
      const preciosActualizados = [];
      for (const { item, producto, variante } of disponibilidad.disponibles) {
        const precio = Number((variante ?? producto).costo);
        const precioPedido = Number(item.precio_unitario);
        const cantidad = Number(item.cantidad);
        if (!Number.isSafeInteger(cantidad) || cantidad < 1 || cantidad > 9999 ||
            !Number.isSafeInteger(precio) || precio <= 0 ||
            !Number.isSafeInteger(precioPedido) || precioPedido <= 0 || precioPedido > 99999999) {
          return Response.json({ ok: false, error: "Revisa los productos de tu carrito y vuelve a confirmar." }, { status: 409 });
        }
        subtotalPedido += precioPedido * cantidad;
        subtotalCatalogo += precio * cantidad;
        if (precioPedido !== precio) {
          preciosActualizados.push({ producto_id: producto.id, variante_id: variante?.id ?? null, precio });
        }
      }
      if (!permiteContraentrega(subtotalPedido) || !permiteContraentrega(subtotalCatalogo)) {
        return Response.json({ ok: false, codigo: "PAGO_NO_DISPONIBLE",
          precios: !permiteContraentrega(subtotalCatalogo) ? preciosActualizados : [],
          error: "Revisa la forma de pago y vuelve a confirmar." }, { status: 409 });
      }
    }
    const productosCompletos = disponibilidad.disponibles.map(({ item, producto, variante }) => ({
      ...item,
      producto_id: producto.id,
      variante_id: variante?.id ?? null,
      referencia: variante?.referencia || producto.referencia || "",
      nombre: producto.nombre || item.nombre || "",
      variante: variante?.nombre_variante || "",
      infoimagen: variante?.infoimagen || producto.infoimagen || item.infoimagen || "",
      producto_disponible: true,
      variante_disponible: item.variante_id != null && item.variante_id !== "" ? true : null,
      producto_retirado: false,
    }));
    if (!directo && disponibilidad.disponibles.some(({ producto }) => producto.solo_ra)) {
      if (!esPrincipal) {
        return Response.json({ ok: false, error: "Tienda no autorizada." }, { status: 409 });
      }
      // Solo el pedido directo registra la venta y la reserva en la misma transacción.
      // Respeta también una pausa o un cambio manual a la integración antigua.
      return Response.json({ ok: false,
        error: "No se pudo confirmar la disponibilidad de este pedido. Inténtalo más tarde." },
        { status: 503, headers: { "Cache-Control": "no-store" } });
    }
    if (esPrincipal && (!directo || validarContraentrega)) {
      const ciudadId = String(pedido?.cliente?.ciudad_id || "").trim();
      if (!ciudadId || ciudadId.length > 150) throw new Error("INVALID_SHIPPING_CITY");
      const destino = await consultarTarifa(ciudadId);
      if (validarContraentrega && !ciudadPermiteContraentrega(destino)) {
        return Response.json({ ok: false, codigo: "DESTINO_SIN_CONTRAENTREGA",
          error: "Este destino solo admite transferencia. Revisa el total antes de confirmar." }, { status: 409 });
      }
    }
    if (esPrincipal) {
      const cliente = pedido.cliente;
      const entrega = entregaMayorista(cliente.tipo_entrega, cliente.direccion);
      if (!entrega) {
        return Response.json({ ok: false, error: "Revisa la forma de entrega y la dirección de tu pedido." }, { status: 400 });
      }
      const ciudadId = String(cliente.ciudad_id || "").trim();
      if (!ciudadId || ciudadId.length > 150) throw new Error("INVALID_SHIPPING_CITY");
      // La sucursal y el punto de referencia de otra compra nunca vienen del navegador.
      pedido = { ...pedido, cliente: {
        nombre: cliente.nombre, cedula: cliente.cedula, whatsapp: cliente.whatsapp, correo: cliente.correo,
        ciudad_id: ciudadId, ciudad_departamento: cliente.ciudad_departamento, tiempo_estimado: cliente.tiempo_estimado,
        ...entrega,
        direccion: !directo && entrega.tipo_entrega === "OFICINA" ? OFICINA_PENDIENTE : entrega.direccion,
      }};
    }
    // ========================================
    // 3. CREAR NÚMERO ÚNICO DEL PEDIDO
    // ========================================

    let pedidoCreado;
    if(directo){
      pedidoCreado=await registrarPedidoDirecto({...pedido,tienda_id:tiendaActual.id,productos:productosCompletos},
        tiendaActual,claveDirecta);
      if (pedidoCreado.retirados) return carritoActualizado(pedidoCreado.retirados);
    }else{
    const respuestaSupabase = await fetch(
      `${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/pedidos?select=id,numero_pedido`,
      {
        method: "POST",
        headers: {
          apikey:
            process.env.SUPABASE_SECRET_KEY,
          "Content-Type": "application/json",
          Prefer: "return=representation",
        },
        body: JSON.stringify({}),
        cache: "no-store",
      }
    );

    if (!respuestaSupabase.ok) {
      const errorSupabase =
        await respuestaSupabase.text();

      console.error(
        "Error creando número de pedido:",
        errorSupabase
      );

      throw new Error(
        "No se pudo generar el número del pedido."
      );
    }

    const pedidosCreados =
      await respuestaSupabase.json();

    pedidoCreado =
      pedidosCreados?.[0];

    if (!pedidoCreado?.numero_pedido) {
      throw new Error(
        "Supabase no devolvió el número del pedido."
      );
    }

    }

    // ========================================
    // 4. ARMAR PEDIDO COMPLETO
    // ========================================

    const pedidoCompleto = {
  ...pedido,

  pedido_id: pedidoCreado.id,

  numero_pedido:
    pedidoCreado.numero_pedido,

  productos:
    productosCompletos,
};

    // ========================================
    // 5. ENVIAR PEDIDO A MAKE
    // ========================================

    if(!directo){
    let respuestaMake;
    try {
      // Mantener el destino ya operativo sin modificar la integración existente.
      respuestaMake = await fetch(
        "https://hook.us2.make.com/wax9zylhd6f1qp6yvth29pw5y3kppdhw",
        {
          method: "POST",
          headers: {"Content-Type":"application/json"},
          body: JSON.stringify(pedidoCompleto),
          cache:"no-store",
        }
      );
      after(()=>registrarResultadoMake("web-confirmar-pedido",respuestaMake.status));
    } catch {
      after(()=>registrarResultadoMake("web-confirmar-pedido",0));
      throw new Error("No hubo respuesta del servicio de pedidos.");
    }

    if (!respuestaMake.ok) {
      const errorMake =
        await respuestaMake.text();

      console.error(
        "Error enviando a Make:",
        errorMake
      );

      throw new Error(
        `Make respondió con estado ${respuestaMake.status}`
      );
    }

    }

    // Aviso a RA WhatsApp Lab: cola interna después de confirmar con Make.
    // Solo la web RA principal genera push. No afecta la compra ni el
    // inventario si la infraestructura de notificaciones está caída.
    if(esPrincipal){
      try {
        const total=Number(pedidoCompleto.valores?.total_pedido || 0);
        const response=await fetch(
          process.env.NEXT_PUBLIC_SUPABASE_URL+
          "/rest/v1/ra_webpush_events?on_conflict=pedido_id",{
          method:"POST",cache:"no-store",
          headers:{
           apikey:process.env.SUPABASE_SECRET_KEY,
           "Content-Type":"application/json",
           Prefer:"resolution=ignore-duplicates,return=minimal"
          },
          body:JSON.stringify({
           pedido_id:"CATALOGO_"+pedidoCreado.id,
           tienda_id:tiendaActual.id,
           nombre_cliente:String(pedidoCompleto.cliente?.nombre||"").slice(0,150),
           total:Number.isFinite(total)&&total>=0?total:0
          })
        });
        if(!response.ok)console.error("No fue posible guardar alerta push:",response.status);
      }catch(e){
        console.error("Fallo no crítico en alerta push:",e instanceof Error?e.name:"Error");
      }
    }

    // ========================================
    // 6. DEVOLVER NÚMERO A LA PÁGINA
    // ========================================

    return Response.json({
      ok: true,
      pedido_id: pedidoCreado.id,
      numero_pedido:
        pedidoCreado.numero_pedido,
    });
  } catch (error) {
    if (error.message === "INVALID_SHIPPING_CITY") {
      return Response.json({ ok: false, error: "Vuelve a los datos de entrega y consulta el flete por WhatsApp. La tarifa de esta ciudad está pendiente." }, { status: 400 });
    }
    if (error.message === "SHIPPING_UNAVAILABLE") {
      return Response.json({ ok: false, error: "No pudimos consultar el costo del envío. Inténtalo nuevamente." }, { status: 503 });
    }
    if(['CART_CLOSED','CART_MOVED'].includes(error.message))return Response.json({ok:false,error:error.message==='CART_CLOSED'?'Este carrito ya tiene un pedido. Escríbenos para consultarlo.':'Este carrito se retomó en otro dispositivo. Abre el enlace para continuar.'},{status:409});
    console.error(
      "Error enviando pedido:",
      error
    );

    return Response.json(
      {
        ok: false,
        error:
          "No se pudo enviar el pedido.",
      },
      {
        status: 500,
      }
    );
  }
}

/** Solo diagnóstico: jamás frena la petición del cliente ni contiene datos personales. */
export async function POST(request) {
  const response = await procesarPOST(request);
  after(() => registrarActividadWeb("web-confirmar-pedido", response.status));
  return response;
}
