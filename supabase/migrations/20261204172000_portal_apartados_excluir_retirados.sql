set local lock_timeout = '4s';

-- A current storefront row is authoritative, including after republication.
-- Without a source, only stock that has never been withdrawn can qualify.
create or replace function public.ra_portal_skus(p_negocio uuid, p_busca text, p_claves text[])
returns table(clave text, producto uuid, variante uuid, referencia text, nombre text,
              foto text, mayor numeric, sugerido numeric)
language sql stable security invoker set search_path = '' as $$
 with padres as not materialized (
  select p.*
  from public.ra_productos_principal p
  left join public.productos web on web.negocio_id=p.negocio_id and web.id=p.fuente_catalogo_id
  where p.negocio_id=p_negocio and p.activo_administrativo
   and (web.activo is true or (p.fuente_catalogo_id is null and p.eliminado_del_catalogo_en is null))
 ), skus as (
  select case when p.fuente_catalogo_id is null then 'r:'||p.id else 'w:'||p.fuente_catalogo_id||':0' end clave,
   p.id producto, null::uuid variante, p.referencia, p.nombre, coalesce(nullif(p.foto_url,''),p.foto_url_2) foto,
   p.precio_mayorista mayor, p.precio_sugerido sugerido
  from padres p where not p.tiene_variantes
  union all
  select case when p.fuente_catalogo_id is null or v.fuente_variante_id is null
              then 'r:'||v.id else 'w:'||p.fuente_catalogo_id||':'||v.fuente_variante_id end,
   p.id, v.id, v.referencia, concat_ws(' · ',p.nombre,nullif(v.nombre_variante,'')),
   coalesce(nullif(v.foto_url,''),nullif(v.foto_url_2,''),nullif(p.foto_url,''),p.foto_url_2),
   coalesce(v.precio_mayorista,p.precio_mayorista), coalesce(v.precio_sugerido,p.precio_sugerido)
  from padres p
  join public.ra_producto_variantes_principal v on v.producto_ra_id=p.id and v.negocio_id=p.negocio_id
  left join public.producto_variantes web on web.negocio_id=v.negocio_id and web.producto_id=p.fuente_catalogo_id and web.id=v.fuente_variante_id
  where p.tiene_variantes and v.activo_administrativo
   and (web.activo is true or (v.fuente_variante_id is null and v.eliminado_del_catalogo_en is null))
 )
 select * from skus s where (p_claves is null or s.clave=any(p_claves))
  and (p_busca='' or position(lower(p_busca) in lower(s.referencia||' '||s.nombre))>0)
$$;

CREATE OR REPLACE FUNCTION public.ra_portal_confirmar_apartado(p_cliente uuid, p_telefono text, p_pedido uuid, p_solicitud uuid, p_lineas jsonb, p_compromiso boolean, p_entrega jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare c public.clientes_autorizados; o public.ra_chat_pedidos; previo public.ra_portal_apartado_envios;
 linea public.ra_phone_lines; loc uuid; contacto uuid; chat public.whatsapp_conversations; oferta record;
 claves text[]; saldos integer; seleccion jsonb; productos jsonb;
begin
 c:=public.ra_portal_cliente(p_cliente,p_telefono);
 if p_compromiso is distinct from true or p_solicitud is null or jsonb_typeof(p_lineas) is distinct from 'array' then raise exception 'PORTAL_DATOS';end if;
 if jsonb_array_length(p_lineas) not between 1 and 250 then raise exception 'PORTAL_DATOS';end if;
 if exists(select 1 from jsonb_to_recordset(p_lineas) as x(clave text,cantidad int,mayor numeric)
  where clave is null or length(clave)>90 or cantidad is null or cantidad not between 1 and 999 or mayor is null or mayor<=0)
 then raise exception 'PORTAL_DATOS';end if;
 select array_agg(distinct x.clave order by x.clave) into claves from jsonb_to_recordset(p_lineas) as x(clave text);
 if cardinality(claves)<>jsonb_array_length(p_lineas) then raise exception 'PORTAL_DATOS';end if;
 seleccion:=jsonb_build_object('destino',p_pedido,'lineas',p_lineas,'compromiso',1);
 if p_entrega is not null and p_entrega<>'{}'::jsonb then
  if p_pedido is not null or jsonb_typeof(p_entrega)<>'object' then raise exception 'PORTAL_ENTREGA';end if;
  seleccion:=seleccion||jsonb_build_object('entrega',p_entrega);
 end if;
 perform pg_advisory_xact_lock(hashtextextended('ra-portal:'||c.negocio_id||':'||public.ra_contact_commercial_phone(null,c.telefono),0));
 select * into previo from public.ra_portal_apartado_envios where cliente_id=c.id and solicitud=p_solicitud;
 if found then
  if previo.seleccion<>seleccion then raise exception 'PORTAL_SOLICITUD';end if;
  return jsonb_build_object('id',previo.pedido_id);
 end if;
 -- Lock matching contacts in the same way as the staff penalty workflow.
 perform 1 from public.whatsapp_contacts ct where ct.id in (select contacto_id from public.ra_portal_documentos(c.negocio_id,c.telefono))
 or ct.id=c.contacto_id order by ct.id for update;
 if not public.ra_portal_puede_apartar(c.negocio_id,c.telefono) then raise exception 'PORTAL_PENALIZADO';end if;
 if p_pedido is not null then
  select h.* into o from public.ra_chat_pedidos h where h.id=p_pedido and h.id in
   (select id from public.ra_portal_documentos(c.negocio_id,c.telefono)) for update;
  if not found or public.ra_portal_estado(o)<>'Abierto' then raise exception 'PORTAL_DESTINO';end if;
  select l.* into linea from public.ra_phone_lines l join public.ra_locations s on s.id=l.location_id
   where l.phone_number_id=o.phone_number_id and l.active and s.active and s.stock_enabled and s.catalogo_negocio_id=c.negocio_id;
 else
  if exists(select from public.ra_portal_documentos(c.negocio_id,c.telefono) d where public.ra_portal_estado(d)='Abierto') then raise exception 'PORTAL_DESTINO';end if;
  select l.* into linea from public.ra_phone_lines l join public.ra_locations s on s.id=l.location_id
   where l.provider='wati' and l.active and s.active and s.stock_enabled and s.catalogo_negocio_id=c.negocio_id order by l.created_at limit 1;
 end if;
 if linea.id is null then raise exception 'PORTAL_LINEA';end if;
 loc:=linea.location_id;
 -- Serialize portal checkouts for the same SKU, in a deterministic order.
 perform pg_advisory_xact_lock(hashtextextended('ra-portal-sku:'||loc||':'||k,0)) from unnest(claves) k order by k;
 -- Use the same storefront row locks and order as Lab's withdrawal operation.
 -- A withdrawal committed while the checkout waits is visible to the final offer query.
 perform web.id from public.ra_portal_skus(c.negocio_id,'',claves) k
 join public.ra_productos_principal p on p.negocio_id=c.negocio_id and p.id=k.producto
 join public.productos web on web.negocio_id=p.negocio_id and web.id=p.fuente_catalogo_id
 order by web.id for share of web;
 perform web.id from public.ra_portal_skus(c.negocio_id,'',claves) k
 join public.ra_producto_variantes_principal v on v.negocio_id=c.negocio_id and v.id=k.variante and v.producto_ra_id=k.producto
 join public.producto_variantes web on web.negocio_id=v.negocio_id and web.id=v.fuente_variante_id
 order by web.id for share of web;
 -- Serialize the final read with physical movements and pending reservations in Lab.
 perform s.id from public.ra_portal_skus(c.negocio_id,'',claves) k
 join public.ra_inventario_saldos s on s.negocio_id=c.negocio_id and s.local_id=loc
  and s.producto_ra_id=k.producto and s.variante_ra_id is not distinct from k.variante
 order by s.id for update of s;
 get diagnostics saldos=row_count;
 if saldos<>cardinality(claves) then raise exception 'PORTAL_DISPONIBILIDAD';end if;
 select coalesce(jsonb_agg(to_jsonb(q) order by q.clave),'[]') into productos from (
  select f.*,x.cantidad solicitada,x.mayor revisado from public.ra_portal_oferta(c.negocio_id,loc,'',claves) f
  join jsonb_to_recordset(p_lineas) as x(clave text,cantidad int,mayor numeric) using(clave)
 ) q;
 if jsonb_array_length(productos)<>cardinality(claves) then raise exception 'PORTAL_DISPONIBILIDAD';end if;
 for oferta in select * from jsonb_to_recordset(productos) as x(disponible int, solicitada int, revisado numeric, mayor numeric,referencia text) loop
  if oferta.disponible is null or oferta.solicitada>oferta.disponible then raise exception 'PORTAL_DISPONIBILIDAD' using detail=oferta.referencia;end if;
  if oferta.revisado<>oferta.mayor then raise exception 'PORTAL_PRECIO';end if;
 end loop;
 if p_pedido is null then
  contacto:=public.ra_order_contact_for_phone(linea.phone_number_id,c.telefono,c.nombre,'portal_mayorista');
  select * into chat from public.whatsapp_conversations where contacto_id=contacto and phone_number_id=linea.phone_number_id and merged_into is null;
  if chat.id is null then
   insert into public.whatsapp_conversations(contacto_id,telefono_empresa,phone_number_id) values(contacto,public.ra_phone_normalized(linea.display_phone),linea.phone_number_id)
   on conflict(contacto_id,phone_number_id) do update set contacto_id=excluded.contacto_id returning * into chat;
  end if;
  if chat.merged_into is not null then raise exception 'PORTAL_LINEA';end if;
  if p_entrega is not null then
   perform public.ra_portal_validar_entrega(p_entrega->>'forma_pago',p_entrega->>'transportadora',
    (select sum(x.mayor*x.solicitada) from jsonb_to_recordset(productos) x(mayor numeric,solicitada integer)),chat.contacto_id);
  end if;
  insert into public.ra_chat_pedidos(conversacion_id,contacto_id,phone_number_id,nombre_cliente,tipo_documento,sync_state)
   values(chat.id,chat.contacto_id,linea.phone_number_id,c.nombre,'APARTADO','pending') returning * into o;
  if p_entrega is not null then
   update public.ra_chat_pedidos set forma_pago=p_entrega->>'forma_pago',transportadora_apartado=p_entrega->>'transportadora',
    actualizado_en=now() where id=o.id;
  end if;
 end if;
 for oferta in select * from jsonb_to_recordset(productos) as x(producto uuid,variante uuid,referencia text,nombre text,foto text,mayor numeric,solicitada int) loop
  perform public.ra_chat_pedido_agregar(o.id,oferta.producto,oferta.variante,oferta.referencia,oferta.nombre,oferta.foto,oferta.mayor,oferta.solicitada);
  insert into public.ra_portal_apartado_item_origen(item_id)
    values (current_setting('ra.chat_last_added_item')::uuid);
 end loop;
 insert into public.ra_portal_apartado_envios values(c.id,p_solicitud,o.id,seleccion,now());
 insert into public.ra_chat_pedido_cambios(pedido_id,accion,despues)
  values(o.id,'AGREGAR_DESDE_PORTAL',jsonb_build_object('solicitud',p_solicitud,'cliente',c.id,'referencias',cardinality(claves),'compromiso',1));
 return jsonb_build_object('id',o.id);
end $function$;
