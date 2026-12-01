set local lock_timeout = '4s';

-- One physical line per add in an apartado. Mark the UUID returned by Lab,
-- including each line of a multi-product selection in the same transaction.
create table public.ra_portal_apartado_item_origen (
  item_id uuid primary key references public.ra_chat_pedido_items(id) on delete cascade
);
alter table public.ra_portal_apartado_item_origen enable row level security;
revoke all on public.ra_portal_apartado_item_origen from public, anon, authenticated, service_role;
grant select, insert, delete on public.ra_portal_apartado_item_origen to service_role;

-- Lab can replace a SKU without replacing the physical row ID. That new
-- product was chosen by staff. Changes to price, name or preparation keep the mark.
create function public.ra_portal_limpiar_origen_reemplazado()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  delete from public.ra_portal_apartado_item_origen where item_id = old.id;
  return new;
end
$$;
revoke all on function public.ra_portal_limpiar_origen_reemplazado() from public, anon, authenticated;
grant execute on function public.ra_portal_limpiar_origen_reemplazado() to service_role;
create trigger ra_portal_limpiar_origen_reemplazado
after update of producto_ra_id, variante_ra_id on public.ra_chat_pedido_items
for each row when (
  old.producto_ra_id is distinct from new.producto_ra_id or
  old.variante_ra_id is distinct from new.variante_ra_id
) execute function public.ra_portal_limpiar_origen_reemplazado();

-- PostgREST computed field for the authorized staff order/item queries.
create function public.apartado_por_cliente(public.ra_chat_pedido_items)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.ra_portal_apartado_item_origen o where o.item_id = ($1).id
  )
$$;
revoke all on function public.apartado_por_cliente(public.ra_chat_pedido_items) from public, anon, authenticated;
grant execute on function public.apartado_por_cliente(public.ra_chat_pedido_items) to service_role;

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

-- Previous receipts and their inserted items share the transaction's exact now().
-- Resolve only a unique line for the recorded order, instant and selected SKU.
-- The independent ID survives later changes to prices, names and preparation.
with candidatas as (
  select i.id, count(*) over (partition by e.cliente_id, e.solicitud, x.clave) as coincidencias
  from public.ra_portal_apartado_envios e
  join public.ra_chat_pedido_items i on i.pedido_id = e.pedido_id and i.creado_en = e.creado_en
  join public.ra_productos_principal p on p.id = i.producto_ra_id
  left join public.ra_producto_variantes_principal v
    on v.id = i.variante_ra_id and v.producto_ra_id = i.producto_ra_id
  cross join lateral jsonb_to_recordset(e.seleccion->'lineas') as x(clave text)
  where not exists (
    select 1 from public.ra_chat_pedido_cambios cambio
    where cambio.pedido_id = i.pedido_id and cambio.item_id = i.id and cambio.accion = 'CAMBIAR_PRODUCTO'
  ) and (x.clave = 'r:' || coalesce(i.variante_ra_id, i.producto_ra_id)::text
     or x.clave = 'w:' || p.fuente_catalogo_id::text || ':' ||
          case when i.variante_ra_id is null then '0' else v.fuente_variante_id::text end)
)
insert into public.ra_portal_apartado_item_origen(item_id)
select id from candidatas where coincidencias = 1
on conflict (item_id) do nothing;

notify pgrst, 'reload schema';
