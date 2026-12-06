import { consultarControlProductos } from "../../../../lib/integraciones/productosControl.mjs";
import { registrarActividadWeb } from "../../../../lib/integraciones/actividad.mjs";
import { NextResponse, after } from "next/server";
import {
  obtenerPrecioMayoristaWebhook,
  obtenerNombreProductoWebhook,
  obtenerCostoCompraWebhook,
  parsearCostoCompraOpcional,
} from "../../../../lib/catalogo/costoWebhook.mjs";
import {
  constants,
  createPublicKey,
  verify as verifyCrypto,
} from "crypto";

const VERCEL_OWNER =
  "sergio-orozco";

const VERCEL_ISSUER =
  `https://oidc.vercel.com/${VERCEL_OWNER}`;

const VERCEL_AUDIENCE =
  `https://vercel.com/${VERCEL_OWNER}`;

const ALLOWED_CALLER_PROJECT =
  "ra-whatsapp-lab";

const ALLOWED_CALLER_ENVS =
  new Set([
    "production",
    "preview",
  ]);

function decodePart(value) {
  return JSON.parse(
    Buffer.from(
      value,
      "base64url"
    ).toString("utf8")
  );
}

async function verificarOidcVercel(
  request,
  tokenOverride = ""
) {
  /*
  | Mantener una llave manual como respaldo opcional.
  | No es necesaria para la operación normal entre
  | los dos proyectos de Vercel.
  */
  const legacySecret =
    process.env
      .RA_AUTOMATION_SECRET;

  const legacyReceived =
    request.headers.get(
      "x-ra-automation-secret"
    );

  if (
    legacySecret &&
    legacyReceived ===
      legacySecret
  ) {
    return {
      ok: true,
      via:
        "LEGACY_SECRET",
    };
  }

  const authorization =
    tokenOverride
      ? "Bearer " +
        tokenOverride
      : (
          request.headers.get(
            "authorization"
          ) || ""
        );

  if (
    !authorization.startsWith(
      "Bearer "
    )
  ) {
    return {
      ok: false,
      error:
        "Falta autenticación interna.",
    };
  }

  const token =
    authorization
      .slice(7)
      .trim();

  const parts =
    token.split(".");

  if (
    parts.length !== 3
  ) {
    return {
      ok: false,
      error:
        "Token interno inválido.",
    };
  }

  let header;
  let payload;

  try {
    header =
      decodePart(parts[0]);

    payload =
      decodePart(parts[1]);
  } catch {
    return {
      ok: false,
      error:
        "Token interno ilegible.",
    };
  }

  if (
    payload?.iss !==
      VERCEL_ISSUER
  ) {
    return {
      ok: false,
      error:
        "Emisor interno no autorizado.",
    };
  }

  const audiences =
    Array.isArray(
      payload?.aud
    )
      ? payload.aud
      : [payload?.aud];

  if (
    !audiences.includes(
      VERCEL_AUDIENCE
    )
  ) {
    return {
      ok: false,
      error:
        "Audiencia interna no autorizada.",
    };
  }

  const subject =
    String(
      payload?.sub ||
        ""
    );

  const prefix =
    `owner:${VERCEL_OWNER}:project:${ALLOWED_CALLER_PROJECT}:environment:`;

  if (
    !subject.startsWith(
      prefix
    )
  ) {
    return {
      ok: false,
      error:
        "Proyecto llamador no autorizado.",
    };
  }

  const environment =
    subject.slice(
      prefix.length
    );

  if (
    !ALLOWED_CALLER_ENVS.has(
      environment
    )
  ) {
    return {
      ok: false,
      error:
        "Entorno llamador no autorizado.",
    };
  }

  const now =
    Math.floor(
      Date.now() / 1000
    );

  if (
    typeof payload?.exp !==
      "number" ||
    payload.exp <= now
  ) {
    return {
      ok: false,
      error:
        "Token interno vencido.",
    };
  }

  if (
    typeof payload?.nbf ===
      "number" &&
    payload.nbf >
      now + 30
  ) {
    return {
      ok: false,
      error:
        "Token interno todavía no es válido.",
    };
  }

  const jwksResponse =
    await fetch(
      VERCEL_ISSUER +
        "/.well-known/jwks",
      {
        cache:
          "no-store",
      }
    );

  if (
    !jwksResponse.ok
  ) {
    return {
      ok: false,
      error:
        "No se pudo validar la identidad interna.",
    };
  }

  const jwks =
    await jwksResponse.json();

  const jwk =
    Array.isArray(
      jwks?.keys
    )
      ? jwks.keys.find(
          (item) =>
            item.kid ===
            header?.kid
        )
      : null;

  if (!jwk) {
    return {
      ok: false,
      error:
        "La llave de firma interna no existe.",
    };
  }

  const publicKey =
    createPublicKey({
      key:
        jwk,
      format:
        "jwk",
    });

  const signingInput =
    Buffer.from(
      parts[0] +
        "." +
        parts[1]
    );

  const signature =
    Buffer.from(
      parts[2],
      "base64url"
    );

  let valid = false;

  if (
    header?.alg ===
      "RS256"
  ) {
    valid =
      verifyCrypto(
        "RSA-SHA256",
        signingInput,
        publicKey,
        signature
      );
  } else if (
    header?.alg ===
      "PS256"
  ) {
    valid =
      verifyCrypto(
        "sha256",
        signingInput,
        {
          key:
            publicKey,
          padding:
            constants
              .RSA_PKCS1_PSS_PADDING,
          saltLength:
            32,
        },
        signature
      );
  } else if (
    header?.alg ===
      "ES256"
  ) {
    valid =
      verifyCrypto(
        "sha256",
        signingInput,
        {
          key:
            publicKey,
          dsaEncoding:
            "ieee-p1363",
        },
        signature
      );
  } else {
    return {
      ok: false,
      error:
        "Algoritmo de firma no permitido.",
    };
  }

  if (!valid) {
    return {
      ok: false,
      error:
        "Firma interna inválida.",
    };
  }

  return {
    ok: true,
    via:
      "VERCEL_OIDC",
    environment,
  };
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function textoONull(valor) {
  const texto = String(valor ?? "").trim();
  return texto || null;
}

function numeroONull(valor) {
  if (
    valor === "" ||
    valor === null ||
    valor === undefined
  ) {
    return null;
  }

  const numero = Number(
    String(valor)
      .replace(/\./g, "")
      .replace(/,/g, ".")
      .replace(/[^\d.-]/g, "")
  );

  return Number.isFinite(numero)
    ? numero
    : null;
}

function booleano(valor, porDefecto = false) {
  if (
    valor === undefined ||
    valor === null ||
    valor === ""
  ) {
    return porDefecto;
  }

  if (typeof valor === "boolean") {
    return valor;
  }

  const normalizado =
    String(valor)
      .trim()
      .toUpperCase();

  return [
    "TRUE",
    "SI",
    "SÍ",
    "YES",
    "1",
    "ACTIVO",
  ].includes(normalizado);
}

function obtener(body, ...claves) {
  for (const clave of claves) {
    if (
      Object.prototype.hasOwnProperty.call(
        body || {},
        clave
      )
    ) {
      return body[clave];
    }
  }

  return undefined;
}

function limpiarProducto(body) {
  const referencia =
    String(
      obtener(
        body,
        "referencia",
        "REFERENCIA",
        "codigo",
        "CODIGO",
        "ref",
        "REF"
      ) ?? ""
    ).trim();

  const nombreRaw = obtenerNombreProductoWebhook(body);

  const precioDetalRaw =
    obtener(
      body,
      "precio_detal",
      "PRECIO_DETAL",
      "precioDetal",
      "PRECIO DETAL",
      "PRECIO SUGERIDO",
      "precio SUGERIDO",
      "precio_sugerido",
      "PRECIO_SUGERIDO"
    );

  const payload = {
    referencia,
  };

  if (nombreRaw !== undefined) {
    payload.nombre =
      String(nombreRaw ?? "").trim();
  }

  const camposTexto = [
    ["categoria", ["categoria", "CATEGORIA"]],
    ["descripcion", ["descripcion", "DESCRIPCION"]],
    ["foto_url", ["foto_url", "FOTO_URL", "IMAG URL", "imagen", "IMAGEN", "url_1", "URL_1"]],
    ["foto_url_2", ["foto_url_2", "FOTO_URL_2", "IMAG URL 2", "imagen_2", "IMAGEN_2", "url_2", "URL_2"]],
    ["infoimagen", ["infoimagen", "INFOIMAGEN", "INFO IMAGEN"]],
  ];

  for (const [destino, claves] of camposTexto) {
    const valor =
      obtener(
        body,
        ...claves
      );

    if (valor !== undefined) {
      payload[destino] =
        textoONull(valor);
    }
  }

  const camposNumero = [
    // El campo publico "costo" es el PRECIO DE VENTA mayorista.
    // AppSheet envia "precio" = venta y "COSTO" = costo real privado.
    ["costo", []],
    ["precio_detal", ["precio_detal", "PRECIO_DETAL", "precioDetal", "PRECIO DETAL", "PRECIO SUGERIDO", "precio SUGERIDO", "precio_sugerido", "PRECIO_SUGERIDO"]],
    ["precio_minimo", ["precio_minimo", "PRECIO_MINIMO", "precioMinimo", "PRECIO MINIMO"]],
  ];

  for (const [destino, claves] of camposNumero) {
    const valor =
      destino === "costo"
        ? obtenerPrecioMayoristaWebhook(body)
        : obtener(body, ...claves);

    if (valor !== undefined) {
      payload[destino] =
        numeroONull(valor);
    }
  }

  // CANT de AppSheet: guardar unidades, pero solo SOLO_RA usa el control
  // de disponibilidad. Una celda vacía nunca elimina la cantidad anterior.
  const cantidadRaw = obtener(body, "CANT", "cant", "CANTIDAD", "cantidad");
  if (cantidadRaw !== undefined && cantidadRaw !== null &&
      String(cantidadRaw).trim() !== "") {
    const cantidadTexto = String(cantidadRaw).trim();
    payload.cant = /^\d+$/.test(cantidadTexto) && Number.isSafeInteger(Number(cantidadTexto))
      ? Number(cantidadTexto)
      : -1;
  }

  if (payload.cant !== undefined) payload.conteo_appsheet = payload.cant;

  const mostrar = String(body.MOSTRAR ?? "").trim().toUpperCase();
  const mostrarSoloRa = mostrar === "SOLO_RA" || mostrar === "SOLO RA";
  const activo = obtener(body, "activo", "ACTIVO");
  if (activo != null && String(activo).trim() !== "") {
    payload.activo = booleano(activo);
  } else if (mostrar) {
    payload.activo = mostrarSoloRa || booleano(mostrar);
  }

  const soloRa = obtener(body, "solo_ra", "SOLO_RA", "soloRa", "SOLO RA");
  if (soloRa != null && String(soloRa).trim() !== "") {
    payload.solo_ra = booleano(soloRa);
  } else if (mostrarSoloRa) {
    payload.solo_ra = true;
  }

  const variantesRaw =
    obtener(
      body,
      "tiene_variantes",
      "TIENE_VARIANTES",
      "tieneVariantes"
    );

  if (variantesRaw !== undefined) {
    payload.tiene_variantes =
      booleano(
        variantesRaw,
        false
      );
  }

  return {
    referencia,
    nombre:
      payload.nombre,
    precioDetal:
      precioDetalRaw === undefined
        ? undefined
        : payload.precio_detal,
    payload,
  };
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    servicio:
      "RA Automatizaciones · productos",
    autenticacion:
      "VERCEL_OIDC",
  });
}

async function procesarPOST(request) {
  try {
    const body =
      await request.json();

    const internalToken =
      String(
        body?.__ra_oidc ||
          ""
      ).trim();

    const auth =
      await verificarOidcVercel(
        request,
        internalToken
      );

    if (!auth.ok) {
      return NextResponse.json(
        {
          ok: false,
          mensaje:
            auth.error ||
            "No autorizado.",
        },
        {
          status: 401,
        }
      );
    }

    delete body.__ra_oidc;

    // Pausa compartida que ADMIN MAESTRO puede cambiar desde RA WhatsApp Lab.
    // Se verifica DESPUÉS de autenticar el origen y ANTES de escribir productos.
    // Un error de consulta NO debe anular una pausa que ya fue solicitada.
    let control;
    try {
      control = await consultarControlProductos();
    } catch {
      return NextResponse.json({ok:false,
       mensaje:"La sincronización está temporalmente indisponible. Reintenta esta referencia cuando se restablezca el servicio.",
       codigo:"RA_CONTROL_NO_DISPONIBLE"},{status:503,
       headers:{"Retry-After":"120","Cache-Control":"no-store"}});
    }
    if (!control.activo) {
      return NextResponse.json({ok:false,
       mensaje:"Sincronización de productos pausada por el administrador. No se modificó ninguna referencia. Debes reenviar la actualización cuando se reactive.",
       codigo:"RA_SYNC_PAUSADA"},{status:503,
       headers:{"Retry-After":"300","Cache-Control":"no-store"}});
    }

    const supabaseUrl =
      process.env
        .NEXT_PUBLIC_SUPABASE_URL;

    const supabaseSecretKey =
      process.env
        .SUPABASE_SECRET_KEY;

    if (
      !supabaseUrl ||
      !supabaseSecretKey
    ) {
      throw new Error(
        "Falta configuración de Supabase."
      );
    }

    const accion =
      String(
        body?.accion ||
          body?.action ||
          ""
      )
        .trim()
        .toUpperCase();

    const eliminar =
      accion ===
        "ELIMINAR" ||
      accion ===
        "DELETE";

    // Optional real PURCHASE cost. Missing, null, or empty AppSheet
    // <<[COSTO]>> must not fail the webhook or erase an existing cost.
    // "precio" stays the public WHOLESALE SALE price.
    let costoCompra;
    if (!eliminar) {
      try {
        costoCompra = parsearCostoCompraOpcional(
          obtenerCostoCompraWebhook(body)
        );
      } catch (error) {
        return NextResponse.json({
          ok: false,
          mensaje: error instanceof Error ? error.message : "COSTO inválido.",
        }, { status: 400 });
      }
    }

    // Referencia del proveedor: AppSheet también envía la clave "ref prov".
    // Solo se sincroniza con el maestro privado RA.
    // Un valor ausente o en blanco no borra la referencia guardada.
    const referenciaProveedorRaw = eliminar ? undefined : obtener(
      body, "referencia_proveedor", "REFERENCIA_PROVEEDOR",
      "REFERENCIA PROVEEDOR", "referenciaProveedor", "ref prov", "REF PROV"
    );
    let referenciaProveedor;
    if (referenciaProveedorRaw !== undefined && referenciaProveedorRaw !== null &&
        String(referenciaProveedorRaw).trim() !== "") {
      if (typeof referenciaProveedorRaw !== "string" ||
          referenciaProveedorRaw.trim().length > 160) {
        return NextResponse.json({
          ok:false, mensaje:"REFERENCIA PROVEEDOR debe ser texto de máximo 160 caracteres."
        },{status:400});
      }
      referenciaProveedor = referenciaProveedorRaw.trim();
    }

    const {
      referencia,
      nombre,
      precioDetal,
      payload,
    } = limpiarProducto(
      body
    );

    if (payload.cant !== undefined && (payload.cant < 0 || payload.cant > 999999)) {
      return NextResponse.json({
        ok: false,
        mensaje: "CANT debe ser una cantidad entera válida, desde 0. Si está vacía, se conserva la anterior.",
      }, { status: 400 });
    }

    // Never allow a purchase-cost field to replace the wholesale SALE price.
    // Blank prices in an update may be omitted; an explicit non-positive price
    // must be rejected before writing to the database.
    if (payload.costo !== undefined &&
      (!Number.isFinite(payload.costo) || payload.costo <= 0)) {
      return NextResponse.json({
        ok: false,
        mensaje: "PRECIO_SHOPIFY (venta mayorista) debe ser mayor que cero. COSTO es únicamente costo interno.",
      }, { status: 400 });
    }

    if (!referencia) {
      return NextResponse.json(
        {
          ok: false,
          mensaje:
            "La referencia es obligatoria.",
        },
        {
          status: 400,
        }
      );
    }

    const headersSupabase = {
      apikey:
        supabaseSecretKey,
      Authorization:
        "Bearer " +
        supabaseSecretKey,
      "Content-Type":
        "application/json",
    };

    // Este receptor atiende el catálogo principal; el negocio no se toma del payload.
    const tiendaResponse = await fetch(
      supabaseUrl + "/rest/v1/tiendas?select=negocio_id&slug=eq.mayoristas-ra&tipo_tienda=eq.RA&limit=1",
      { headers: headersSupabase, cache: "no-store" }
    );
    if (!tiendaResponse.ok) throw Error("No se pudo identificar el negocio de Mayoristas RA.");
    const negocioId = (await tiendaResponse.json())[0]?.negocio_id;
    if (typeof negocioId !== "string" || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(negocioId)) {
      throw Error("La tienda Mayoristas RA no tiene un negocio válido.");
    }
    const filtroNegocio = "negocio_id=eq." + encodeURIComponent(negocioId);
    const urlProductos = supabaseUrl + "/rest/v1/productos";

    const guardarDatosInternos = async (catalogoId) => {
      if (costoCompra === undefined && referenciaProveedor === undefined) return;
      if (!Number.isSafeInteger(Number(catalogoId))) {
        throw Error("No se pudo identificar el producto para guardar datos internos.");
      }
      const response = await fetch(
        supabaseUrl + "/rest/v1/ra_productos_principal" +
          "?fuente_catalogo_id=eq." + encodeURIComponent(catalogoId) +
          "&" + filtroNegocio + "&select=id",
        {
          method:"PATCH",
          headers:{...headersSupabase,Prefer:"return=representation"},
          body:JSON.stringify({
            ...(costoCompra !== undefined ? {costo_compra:costoCompra} : {}),
            ...(referenciaProveedor !== undefined ? {referencia_proveedor:referenciaProveedor} : {}),
            actualizado_en:new Date().toISOString(),
          }),
        }
      );
      if (!response.ok) {
        const reason=await response.text();
        throw Error("El producto llegó al catálogo pero falló la actualización interna RA: "+reason);
      }
      const changed=await response.json();
      if (!Array.isArray(changed) || changed.length!==1) {
        throw Error("El producto llegó al catálogo pero no se confirmó la actualización interna RA.");
      }
    };

    async function buscarProducto() {
      const respuesta = await fetch(urlProductos + "?" + filtroNegocio +
        "&referencia=eq." + encodeURIComponent(referencia) + "&select=*&limit=1", {
        headers: headersSupabase, cache: "no-store",
      });
      if (!respuesta.ok) throw Error("No se pudo consultar la referencia en Mayoristas RA.");
      return (await respuesta.json())[0] || null;
    }
    let existente = await buscarProducto();
    if (eliminar) {
      if (!existente) {
        return NextResponse.json(
          {
            ok: false,
            accion:
              "NO_EXISTE",
            mensaje:
              "El producto no existe.",
          },
          {
            status: 404,
          }
        );
      }

      const eliminarResponse = await fetch(supabaseUrl + "/rest/v1/rpc/ra_web_retirar_producto_principal", {
        method: "POST", headers: headersSupabase, cache: "no-store",
        body: JSON.stringify({ p_negocio: negocioId, p_producto_id: existente.id }),
      });

      const eliminarTexto =
        await eliminarResponse.text();

      if (
        !eliminarResponse.ok
      ) {
        throw new Error(
          "Supabase no pudo eliminar el producto. " +
            eliminarTexto
        );
      }

      const eliminados =
        eliminarTexto
          ? JSON.parse(
              eliminarTexto
            )
          : [];

      if (
        !Array.isArray(
          eliminados
        ) ||
        eliminados.length ===
          0
      ) {
        return NextResponse.json(
          {
            ok: false,
            accion:
              "NO_EXISTE",
            mensaje:
              "El producto no existe.",
          },
          {
            status: 404,
          }
        );
      }

      return NextResponse.json({
        ok: true,
        accion:
          "ELIMINADO",
        mensaje:
          "Producto eliminado correctamente.",
        producto:
          eliminados[0],
      });
    }

    if (!existente) {
      if (!nombre) {
        return NextResponse.json(
          {
            ok: false,
            mensaje:
              "El nombre es obligatorio para crear un producto nuevo.",
          },
          {
            status: 400,
          }
        );
      }

      if (
        precioDetal ===
          undefined ||
        precioDetal === null ||
        precioDetal < 0
      ) {
        return NextResponse.json(
          {
            ok: false,
            mensaje:
              "El precio sugerido es obligatorio y debe ser válido para crear un producto nuevo.",
          },
          {
            status: 400,
          }
        );
      }

      if (!Number.isFinite(payload.costo) || payload.costo <= 0) {
        return NextResponse.json({
          ok: false,
          mensaje: "Para crear un producto se requiere PRECIO_SHOPIFY mayor que cero. COSTO no reemplaza el precio de venta.",
        }, { status: 400 });
      }

      const nuevo = {
        ...payload,
        negocio_id: negocioId,
        ...(payload.solo_ra === true && payload.cant !== undefined ? { cupo_web_solo_ra: payload.cant } : {}),
        nombre,
        precio_detal:
          precioDetal,
        activo:
          payload.activo !==
          undefined
            ? payload.activo
            : true,
        solo_ra:
          payload.solo_ra !==
          undefined
            ? payload.solo_ra
            : false,
        tiene_variantes:
          payload
            .tiene_variantes !==
          undefined
            ? payload
                .tiene_variantes
            : false,
        origen:
          "RA_AUTOMATION",
      };

      const crearResponse =
        await fetch(
          urlProductos + "?on_conflict=negocio_id,referencia",
          {
            method:
              "POST",
            headers: {
              ...headersSupabase,
              Prefer:
                "resolution=ignore-duplicates,return=representation",
            },
            body:
              JSON.stringify(
                nuevo
              ),
          }
        );

      const crearTexto =
        await crearResponse.text();

      if (
        !crearResponse.ok
      ) {
        throw new Error(
          "Supabase no pudo crear el producto. " +
            crearTexto
        );
      }

      const creados =
        crearTexto
          ? JSON.parse(
              crearTexto
            )
          : [];

      if (creados?.[0]?.id) {
        await guardarDatosInternos(creados[0].id);
        return NextResponse.json({
          ok: true, accion: "CREADO", mensaje: "Producto creado correctamente.", producto: creados[0],
        });
      }
      // Otro envío creó esta misma referencia. Aplicar solo los campos del evento actual.
      existente = await buscarProducto();
      if (!existente) throw Error("La referencia cambió durante la sincronización. Reintenta el envío.");
    }

    const cambios = {
      ...payload,
    };

    delete cambios.referencia;
    if ((payload.solo_ra ?? existente.solo_ra) === true && payload.cant !== undefined) {
      cambios.cupo_web_solo_ra = payload.cant;
    }

    if (
      cambios.nombre === ""
    ) {
      delete cambios.nombre;
    }

    if (
      cambios.precio_detal !==
        undefined &&
      (
        cambios.precio_detal ===
          null ||
        cambios.precio_detal <
          0
      )
    ) {
      return NextResponse.json(
        {
          ok: false,
          mensaje:
            "El precio sugerido no es válido.",
        },
        {
          status: 400,
        }
      );
    }

    if (
      Object.keys(
        cambios
      ).length === 0
    ) {
      await guardarDatosInternos(existente.id);
      return NextResponse.json({
        ok: true,
        accion:
          "SIN_CAMBIOS",
        mensaje:
          "El producto ya existe y no llegaron campos para actualizar.",
        producto:
          existente,
      });
    }

    const actualizarResponse =
      await fetch(
        supabaseUrl +
          "/rest/v1/productos" +
          "?id=eq." +
          encodeURIComponent(
            existente.id
          ) + "&" + filtroNegocio,
        {
          method:
            "PATCH",
          headers: {
            ...headersSupabase,
            Prefer:
              "return=representation",
          },
          body:
            JSON.stringify(
              cambios
            ),
        }
      );

    const actualizarTexto =
      await actualizarResponse.text();

    if (
      !actualizarResponse.ok
    ) {
      throw new Error(
        "Supabase no pudo actualizar el producto. " +
          actualizarTexto
      );
    }

    const actualizados =
      actualizarTexto
        ? JSON.parse(
            actualizarTexto
          )
        : [];

    if (actualizados.length !== 1) {
      throw Error("La referencia cambió durante la sincronización. Reintenta el envío.");
    }
    await guardarDatosInternos(existente.id);
    return NextResponse.json({
      ok: true,
      accion:
        "ACTUALIZADO",
      mensaje:
        "Producto actualizado correctamente.",
      producto:
        actualizados[0],
    });
  } catch (error) {
    console.error(
      "automation producto:",
      error
    );

    return NextResponse.json(
      {
        ok: false,
        mensaje:
          error instanceof Error
            ? error.message
            : "No se pudo procesar el producto.",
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
  after(() => registrarActividadWeb("web-productos-appsheet", response.status));
  return response;
}
