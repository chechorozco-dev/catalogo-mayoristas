-- Existing carts keep the time of their first addition. Expired rows never contribute
-- to availability, even if nobody reopens the cart and no cleanup job has run.
update public.ra_reservas_solo_ra
set expira_en = creado_en + interval '6 hours'
where expira_en > now() and expira_en > creado_en + interval '6 hours';

alter table public.ra_consumos_solo_ra add column lab_pedido_id uuid;
create index ra_reservas_solo_ra_sesion_idx on public.ra_reservas_solo_ra(tienda_id,sesion_id,expira_en);
create index ra_consumos_solo_ra_producto_idx on public.ra_consumos_solo_ra(producto_id);

-- A Lab dispatch already changes the physical balance. Only the portion of a
-- confirmed sale not yet reflected in that balance or its reservations is extra.
-- Call after the balance and product rows have been locked when writing.
create or replace function public.ra_solo_ra_existencias(p_producto_id bigint)
returns integer language sql stable security invoker set search_path = '' as $$
  with producto as (
    select p.id, p.cant, p.negocio_id, m.id as maestro
    from public.productos p
    left join public.ra_productos_principal m on m.negocio_id=p.negocio_id and m.fuente_catalogo_id=p.id
    where p.id=p_producto_id
  ), saldo as materialized (
    select s.id, s.producto_ra_id, s.local_id, s.fisico, s.apartado
    from producto p
    join public.ra_locations l on l.catalogo_negocio_id=p.negocio_id and l.active and l.stock_enabled
      and l.inventory_source='LAB'
    join public.ra_inventario_saldos s on s.negocio_id=p.negocio_id and s.local_id=l.id
      and s.producto_ra_id=p.maestro and s.variante_ra_id is null
    where not exists (select 1 from public.ra_locations otra where otra.catalogo_negocio_id=p.negocio_id
      and otra.active and otra.stock_enabled and otra.id<>l.id)
  ), pendientes as materialized (
    select r.item_id, r.cantidad from public.ra_reservas_pendientes r
    where r.producto_ra_id=(select producto_ra_id from saldo) and r.local_id=(select local_id from saldo)
      and r.variante_ra_id is null
  ), ventas as (
    select c.cantidad, coalesce(c.lab_pedido_id, w.lab_order_id) as documento
    from public.ra_consumos_solo_ra c left join public.ra_web_orders w on w.id=c.pedido_id
    where c.producto_id=p_producto_id
  ), sin_descontar as (
    select greatest(0, v.cantidad - coalesce(contada.cantidad,0)) as cantidad from ventas v
    left join lateral (
      select sum(coalesce(pend.cantidad,0) + coalesce(g.cantidad,0) +
        case when d.item_id is not null then d.cantidad
             else greatest(0,coalesce(prep.cantidad_apartada,0)-coalesce(g.cantidad,0)) end) as cantidad
      from saldo s
      join public.ra_chat_pedido_items i on i.pedido_id=v.documento and i.producto_ra_id=s.producto_ra_id
        and i.variante_ra_id is null
      left join pendientes pend on pend.item_id=i.id
      left join public.ra_dispatch_stock_commits d on d.item_id=i.id and d.saldo_id=s.id and d.returned_at is null
      left join public.ra_preparacion_items prep on prep.item_id=i.id and prep.local_id=s.local_id
      left join public.ra_reservas_guardadas_antes g on g.item_id=i.id and g.devuelta_en is null and not g.excluida_previa
        and (g.guardado_saldo_id=s.id or (g.guardado_saldo_id is null and prep.item_id is not null))
    ) contada on true
  )
  select greatest(0,
    coalesce((select fisico-apartado from saldo),(select cant from producto),0)
    - coalesce((select sum(cantidad) from pendientes),0)
    - coalesce((select sum(cantidad) from sin_descontar),0)
  )::integer;
$$;

-- Dispatch and stock edits lock the balance before the storefront mirror.
-- Stock rows are locked in Lab's dispatch SKU order, then web rows in ID order.
create or replace function public.ra_solo_ra_bloquear(p_ids bigint[])
returns void language plpgsql volatile security invoker set search_path = '' as $$
begin
  perform s.id from public.productos p
    join public.ra_productos_principal m on m.negocio_id=p.negocio_id and m.fuente_catalogo_id=p.id
    join public.ra_locations l on l.catalogo_negocio_id=p.negocio_id and l.active and l.stock_enabled
      and l.inventory_source='LAB'
    join public.ra_inventario_saldos s on s.negocio_id=p.negocio_id and s.local_id=l.id
      and s.producto_ra_id=m.id and s.variante_ra_id is null
    where p.id=any(p_ids) order by m.id, s.id for update of s;
  perform p.id from public.productos p where p.id=any(p_ids) order by p.id for update of p;
end;
$$;
revoke all on function public.ra_solo_ra_existencias(bigint),public.ra_solo_ra_bloquear(bigint[]) from public, anon, authenticated;
grant execute on function public.ra_solo_ra_existencias(bigint),public.ra_solo_ra_bloquear(bigint[]) to service_role;

-- Customer availability excludes every live hold, including those owned by the
-- current cart. Its own lines are recovered through the separate owner query.
create or replace function public.ra_solo_ra_disponibles(p_tienda_id uuid)
returns table(producto_id bigint, disponible integer)
language sql stable security invoker set search_path = '' as $$
  select p.id, greatest(public.ra_solo_ra_existencias(p.id)::bigint - coalesce((
    select sum(r.cantidad) from public.ra_reservas_solo_ra r
    where r.producto_id=p.id and r.expira_en>statement_timestamp()
  ),0),0)::integer
  from public.productos p join public.tiendas t on t.negocio_id=p.negocio_id
  where t.id=p_tienda_id and t.activa and t.slug='mayoristas-ra' and t.tipo_tienda='RA'
    and p.solo_ra and p.activo
$$;

create function public.ra_solo_ra_mis_reservas(p_tienda_id uuid, p_sesion_id text)
returns table(producto_id bigint, cantidad integer, expira_en timestamptz)
language sql stable security invoker set search_path = '' as $$
  select r.producto_id,r.cantidad,r.expira_en
  from public.ra_reservas_solo_ra r
  join public.tiendas t on t.id=r.tienda_id
  join public.productos p on p.id=r.producto_id and p.negocio_id=t.negocio_id
  where r.tienda_id=p_tienda_id and r.sesion_id=p_sesion_id and r.expira_en>statement_timestamp()
    and t.activa and t.slug='mayoristas-ra' and t.tipo_tienda='RA' and p.activo and p.solo_ra
$$;

-- Compare the previous quantity under the same locks as the new allocation.
-- In particular, a tap in a stale tab must never renew a six-hour-old line.
create function public.ra_solo_ra_ajustar(p_producto_id bigint,p_tienda_id uuid,p_sesion_id text,
                                          p_cantidad integer,p_cantidad_anterior integer)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  original text;
  estado text;
  activo boolean;
  instante timestamptz;
  plazo timestamptz;
  actual integer;
  otras bigint;
begin
  if p_sesion_id is null or length(p_sesion_id) not between 16 and 200 or
     p_cantidad is null or p_cantidad not between 0 and 99 or p_cantidad_anterior not between 0 and 99 then
    return jsonb_build_object('ok',false,'error','Solicitud inválida.');
  end if;
  if not exists (
    select 1 from public.productos p join public.tiendas t on t.negocio_id=p.negocio_id
    where p.id=p_producto_id and p.solo_ra and t.id=p_tienda_id and t.activa
      and t.tipo_tienda='RA' and t.slug='mayoristas-ra' and (p.activo or p_cantidad=0)
  ) then
    return jsonb_build_object('ok',false,'codigo','NO_DISPONIBLE','error','Producto no disponible.');
  end if;
  original:=public.ra_live_cart_session(p_tienda_id,p_sesion_id);
  -- The first add can precede debounced cart tracking. Materialize the same cart
  -- the checkout locks, so even a concurrent first add and confirmation serialize.
  if p_cantidad>0 then
    insert into public.carritos_web(tienda_id,negocio_id,sesion_id,estado,productos,cantidad_productos,subtotal,ultima_actividad)
      select t.id,t.negocio_id,original,'EN_PROCESO','[]'::jsonb,0,0,clock_timestamp()
      from public.tiendas t join public.productos p on p.negocio_id=t.negocio_id and p.id=p_producto_id
      where t.id=p_tienda_id and t.activa and t.slug='mayoristas-ra' and t.tipo_tienda='RA' and p.activo and p.solo_ra
      on conflict(sesion_id,tienda_id) do nothing;
  end if;
  select c.estado into estado from public.carritos_web c
  where c.tienda_id=p_tienda_id and c.sesion_id=original for update;
  perform public.ra_live_cart_session(p_tienda_id,p_sesion_id);
  if estado='COMPLETADO' then
    return jsonb_build_object('ok',false,'codigo','CART_CLOSED','error','Este carrito ya se confirmó.');
  end if;

  perform public.ra_solo_ra_bloquear(array[p_producto_id]);
  select p.activo into activo
  from public.productos p join public.tiendas t on t.negocio_id=p.negocio_id
  where p.id=p_producto_id and p.solo_ra and t.id=p_tienda_id and t.activa
    and t.tipo_tienda='RA' and t.slug='mayoristas-ra';
  if not found or (not activo and p_cantidad>0) then
    return jsonb_build_object('ok',false,'codigo','NO_DISPONIBLE','error','Producto no disponible.');
  end if;
  instante:=clock_timestamp();
  select r.cantidad,r.expira_en into actual,plazo from public.ra_reservas_solo_ra r
  where r.producto_id=p_producto_id and r.tienda_id=p_tienda_id and r.sesion_id=original
    and r.expira_en>instante;
  actual:=coalesce(actual,0);
  if p_cantidad_anterior is not null and p_cantidad_anterior<>actual then
    return jsonb_build_object('ok',false,'codigo','RESERVA_CAMBIO','cantidad',actual,'expira_en',plazo);
  end if;
  delete from public.ra_reservas_solo_ra
  where producto_id=p_producto_id and expira_en<=instante;
  if p_cantidad=0 then
    delete from public.ra_reservas_solo_ra
    where producto_id=p_producto_id and tienda_id=p_tienda_id and sesion_id=original;
    return jsonb_build_object('ok',true,'cantidad',0,'expira_en',null);
  end if;
  if p_cantidad>actual then
    select coalesce(sum(r.cantidad),0) into otras from public.ra_reservas_solo_ra r
    where r.producto_id=p_producto_id and r.expira_en>instante
      and (r.tienda_id,r.sesion_id)<>(p_tienda_id,original);
    if public.ra_solo_ra_existencias(p_producto_id)<p_cantidad+otras then
      return jsonb_build_object('ok',false,'codigo','NO_DISPONIBLE',
        'error','Ya no quedan suficientes unidades disponibles.','cantidad',actual,'expira_en',plazo);
    end if;
  end if;
  plazo:=coalesce(plazo,instante+interval '6 hours');
  insert into public.ra_reservas_solo_ra(producto_id,tienda_id,sesion_id,cantidad,creado_en,expira_en)
    values(p_producto_id,p_tienda_id,original,p_cantidad,instante,plazo)
    on conflict(producto_id,tienda_id,sesion_id) do update set cantidad=excluded.cantidad;
  return jsonb_build_object('ok',true,'cantidad',p_cantidad,'expira_en',plazo);
end $$;

-- Four-argument clients can still update an existing reservation. Their old
-- API supplied canonical session IDs, including after a cart had been shared.
create or replace function public.ra_solo_ra_reservar(p_producto_id bigint,p_tienda_id uuid,p_sesion_id text,p_cantidad integer)
returns jsonb language sql security invoker set search_path = '' as $$
  select public.ra_solo_ra_ajustar(p_producto_id,p_tienda_id,coalesce((
    select a.device_session from public.carritos_web c join public.ra_live_cart_access a on a.cart_id=c.id
    where c.tienda_id=p_tienda_id and c.sesion_id=p_sesion_id and c.estado<>'COMPLETADO'
  ),p_sesion_id),p_cantidad,null)
$$;

-- Canonicalize older cart snapshots and combine variant rows that share
-- their parent product's CANT. Expiration removes each affected variant key.
create function public.ra_solo_ra_lineas(p_tienda_id uuid,p_items jsonb)
returns table(producto_id bigint,cantidad bigint,identidades jsonb)
language sql stable security invoker set search_path = '' as $$
  select p.id,sum((i->>'cantidad')::integer),
    jsonb_agg(distinct jsonb_build_object('producto_id',p.id,'variante_id',nullif(i->>'variante_id','')::bigint))
  from jsonb_array_elements(p_items) i
  join public.productos p on p.id=coalesce(i->>'producto_id',i->>'id_producto',i->>'id')::bigint
  join public.tiendas t on t.negocio_id=p.negocio_id
  where t.id=p_tienda_id and t.tipo_tienda='RA' and t.slug='mayoristas-ra' and p.solo_ra
  group by p.id
$$;

create function public.ra_solo_ra_confirmar(p_pedido_id uuid,p_tienda_id uuid,p_sesion_id text,p_items jsonb,p_lab_pedido_id uuid)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  ids bigint[];
  linea record;
  consumido integer;
  instante timestamptz;
  retirados jsonb:='[]';
begin
  select array_agg(l.producto_id order by l.producto_id) into ids
  from public.ra_solo_ra_lineas(p_tienda_id,p_items) l;
  if ids is null then return; end if;
  perform public.ra_solo_ra_bloquear(ids);
  instante:=clock_timestamp();
  for linea in select * from public.ra_solo_ra_lineas(p_tienda_id,p_items) order by producto_id loop
    select c.cantidad into consumido from public.ra_consumos_solo_ra c
    where c.pedido_id=p_pedido_id and c.producto_id=linea.producto_id;
    if consumido is not null then
      if consumido is distinct from linea.cantidad then raise exception 'WEB_ITEM_QUANTITY_CONFLICT'; end if;
      continue;
    end if;
    if linea.cantidad is null or linea.cantidad not between 1 and 99
      or not exists(select 1 from public.productos p where p.id=linea.producto_id and p.activo)
      or not exists(select 1 from public.ra_reservas_solo_ra r
                    where r.producto_id=linea.producto_id and r.tienda_id=p_tienda_id and r.sesion_id=p_sesion_id
                      and r.expira_en>instante and r.cantidad>=linea.cantidad)
      or public.ra_solo_ra_existencias(linea.producto_id)<linea.cantidad then
      retirados:=retirados||linea.identidades;
    else
      insert into public.ra_consumos_solo_ra(pedido_id,producto_id,cantidad,lab_pedido_id)
      values(p_pedido_id,linea.producto_id,linea.cantidad,p_lab_pedido_id);
      delete from public.ra_reservas_solo_ra
      where producto_id=linea.producto_id and tienda_id=p_tienda_id and sesion_id=p_sesion_id;
    end if;
  end loop;
  -- Raising rolls *all* earlier writes back, including the newly allocated order.
  if jsonb_array_length(retirados)>0 then
    raise exception 'CART_RESERVATION_EXPIRED' using detail=retirados::text;
  end if;
end $$;

-- This compatibility call becomes an idempotent no-op after atomic checkout.
create or replace function public.ra_solo_ra_consumir(p_pedido_id uuid,p_tienda_id uuid,p_sesion_id text,p_items jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
begin
  perform public.ra_solo_ra_confirmar(p_pedido_id,p_tienda_id,p_sesion_id,p_items,null);
  return jsonb_build_object('ok',true);
end $$;

create or replace function public.ra_solo_ra_verificar(p_tienda_id uuid,p_sesion_id text,p_items jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select case when exists (
    select 1 from public.ra_solo_ra_lineas(p_tienda_id,p_items) l
    left join public.ra_solo_ra_mis_reservas(p_tienda_id,p_sesion_id) r on r.producto_id=l.producto_id
    where coalesce(r.cantidad,0)<l.cantidad or public.ra_solo_ra_existencias(l.producto_id)<l.cantidad
      or l.cantidad is null or l.cantidad not between 1 and 99
  ) then jsonb_build_object('ok',false,'error','La selección del carrito ha cambiado.')
  else jsonb_build_object('ok',true) end
$$;

revoke all on function public.ra_solo_ra_mis_reservas(uuid,text),
  public.ra_solo_ra_ajustar(bigint,uuid,text,integer,integer),
  public.ra_solo_ra_lineas(uuid,jsonb), public.ra_solo_ra_confirmar(uuid,uuid,text,jsonb,uuid)
  from public,anon,authenticated;
grant execute on function public.ra_solo_ra_mis_reservas(uuid,text),
  public.ra_solo_ra_ajustar(bigint,uuid,text,integer,integer),
  public.ra_solo_ra_lineas(uuid,jsonb), public.ra_solo_ra_confirmar(uuid,uuid,text,jsonb,uuid)
  to service_role;

CREATE OR REPLACE FUNCTION public.ra_web_order_enqueue(p_tienda_id uuid, p_payload jsonb, p_request_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
 cfg public.ra_web_order_control%rowtype; existing public.ra_web_orders%rowtype;
 shop public.tiendas%rowtype; customer jsonb; item jsonb; normalized jsonb;
 city public.ciudades_envio%rowtype; order_row public.pedidos%rowtype;
 phone text; payment text; subtotal numeric:=0; discount numeric; shipping numeric;
 contact_id uuid; chat_id uuid; lab_id uuid; prod_id uuid; variant_id uuid; contact_scope text;
 normalized_items jsonb:='[]'; qty numeric; price numeric; n integer:=0;
begin
 if p_request_key is null or p_request_key !~ '^[A-Za-z0-9_:-]{8,150}$' then raise exception 'INVALID_REQUEST_KEY'; end if;
 if p_payload is null or octet_length(p_payload::text)>524288 then raise exception 'INVALID_PAYLOAD'; end if;
 perform pg_advisory_xact_lock(hashtextextended('ra-web:'||p_tienda_id::text||':'||p_request_key,0));
 select * into existing from public.ra_web_orders where tienda_id=p_tienda_id and request_key=p_request_key;
 if found then
  return jsonb_build_object('id',existing.id,'numero_pedido',existing.payload->>'numero_pedido','lab_order_id',existing.lab_order_id,'duplicate',true);
 end if;
 select * into cfg from public.ra_web_order_control where id='principal' and tienda_id=p_tienda_id for share;
 if not found or cfg.mode<>'direct' then raise exception 'DIRECT_ORDERS_NOT_ENABLED'; end if;
 select * into shop from public.tiendas where id=p_tienda_id and activa and negocio_id=cfg.negocio_id and tipo_tienda='RA' and slug='mayoristas-ra';
 if not found then raise exception 'STORE_NOT_AUTHORIZED'; end if;
 if not exists(select 1 from public.ra_phone_lines p join public.ra_locations l on l.id=p.location_id
   where p.phone_number_id=cfg.phone_number_id and p.active and l.active and l.catalogo_negocio_id=cfg.negocio_id)
 then raise exception 'ORDER_LINE_UNAVAILABLE'; end if;
 customer:=p_payload->'cliente';
 phone:=public.ra_contact_commercial_phone(null,customer->>'whatsapp');
 if phone is null or phone !~ '^573[0-9]{9}$' or length(trim(coalesce(customer->>'nombre','')))=0
 or length(coalesce(customer->>'nombre',''))>150 or length(coalesce(customer->>'direccion',''))>250
 or length(coalesce(customer->>'cedula',''))>32 or length(coalesce(customer->>'correo',''))>254
 then raise exception 'INVALID_CUSTOMER'; end if;
 payment:=p_payload#>>'{pago,forma_pago}';
 if payment is null or payment not in ('TRANSFERENCIA','CONTRA_ENTREGA') then raise exception 'INVALID_PAYMENT'; end if;
 select * into city from public.ciudades_envio where ciudad_id=customer->>'ciudad_id' and activa;
 if not found or city.costo_envio is null or city.costo_envio<0 then raise exception 'INVALID_SHIPPING_CITY'; end if;
 if jsonb_typeof(p_payload->'productos') is distinct from 'array' or jsonb_array_length(p_payload->'productos') not between 1 and 500
 then raise exception 'INVALID_ITEMS'; end if;
 for item in select value from jsonb_array_elements(p_payload->'productos') loop
  qty:=(item->>'cantidad')::numeric;price:=(item->>'precio_unitario')::numeric;
  if qty is null or qty<>trunc(qty) or qty not between 1 and 9999 or price is null or price<0 or price>99999999
  or price<>trunc(price) or length(trim(coalesce(item->>'referencia','')))=0 or length(item->>'referencia')>100
  then raise exception 'INVALID_ORDER_ITEM'; end if;
  subtotal:=subtotal+price*qty;n:=n+1;
  normalized_items:=normalized_items||jsonb_build_array(item||jsonb_build_object('cantidad',qty,'precio_unitario',price,'subtotal',price*qty,'index',n));
 end loop;
 discount:=case when payment='TRANSFERENCIA' then round(subtotal*0.06) else 0 end;
 shipping:=case when subtotal>400000 and city.costo_envio<18000 then 0 else city.costo_envio end;
 normalized:=p_payload||jsonb_build_object('tienda_id',shop.id,'negocio_id',shop.negocio_id,
 'cliente',customer||jsonb_build_object('whatsapp',phone,'ciudad_id',city.ciudad_id,'ciudad_departamento',city.ciudad_departamento,'tiempo_estimado',city.tiempo_estimado),
 'productos',normalized_items,'valores',jsonb_build_object('subtotal_productos',subtotal,'porcentaje_descuento',case when payment='TRANSFERENCIA' then 6 else 0 end,
 'descuento',discount,'costo_envio_original',city.costo_envio,'envio_gratis',shipping=0,'costo_envio_final',shipping,'total_pedido',subtotal-discount+shipping));
 insert into public.pedidos(negocio_id) values(shop.negocio_id) returning * into order_row;
 normalized:=normalized||jsonb_build_object('pedido_id',order_row.id,'numero_pedido',order_row.numero_pedido);
 contact_id:=public.ra_order_contact_for_phone(cfg.phone_number_id,phone,customer->>'nombre','WEB');
 perform public.ra_apply_web_customer_profile(contact_id,customer,city.ciudad_departamento,city.ciudad_id,true);
 insert into public.whatsapp_conversations(contacto_id,phone_number_id,telefono_empresa)
 select contact_id,cfg.phone_number_id,regexp_replace(p.display_phone,'[^0-9]','','g') from public.ra_phone_lines p where p.phone_number_id=cfg.phone_number_id
 on conflict(contacto_id,phone_number_id) do update set contacto_id=excluded.contacto_id returning id into chat_id;
 -- Staff still prepares/accepts the imported order in Pedidos. Do not fabricate inbound messages,
 -- reopen a 24h window or consume the website's inventory for a second time.
 insert into public.ra_chat_pedidos(web_pedido_id,numero_web,conversacion_id,contacto_id,phone_number_id,forma_pago,envio_valor_manual,descuento_porcentaje_manual,observaciones)
 values(order_row.id,order_row.numero_pedido,chat_id,contact_id,cfg.phone_number_id,case when payment='TRANSFERENCIA' then 'CONTADO_CON_ENVIO' else 'PAGO_EN_CASA' end,
 shipping,case when payment='TRANSFERENCIA' then 6 else 0 end,'Pedido web '||order_row.numero_pedido||' · Compra confirmada en la tienda web. Pendiente de preparación.') returning id into lab_id;
 -- Claim the held stock before the new Lab lines begin reserving the very
 -- same units. A failure rolls the order and the ledger back together.
 perform public.ra_solo_ra_confirmar(order_row.id,p_tienda_id,p_payload->>'sesion_id',normalized_items,lab_id);
 for item in select value from jsonb_array_elements(normalized_items) loop
  prod_id:=null;variant_id:=null;
  if coalesce(item->>'variante_id','') ~ '^[0-9]+$' then
   select v.id,v.producto_ra_id into variant_id,prod_id from public.ra_producto_variantes_principal v
   join public.ra_productos_principal r on r.id=v.producto_ra_id
   where v.negocio_id=shop.negocio_id and v.fuente_variante_id=(item->>'variante_id')::bigint
   and r.fuente_catalogo_id=(item->>'producto_id')::bigint limit 1;
  end if;
  if prod_id is null then
   select id,producto_ra_id into variant_id,prod_id from public.ra_producto_variantes_principal where negocio_id=shop.negocio_id and referencia=item->>'referencia' limit 1;
  end if;
  if prod_id is null then
   select id into prod_id from public.ra_productos_principal where negocio_id=shop.negocio_id and referencia=item->>'referencia' limit 1;
  end if;
  insert into public.ra_chat_pedido_items(web_pedido_id,pedido_id,producto_ra_id,variante_ra_id,referencia,nombre,foto_url,precio_unitario,precio_catalogo,cantidad)
  values(order_row.id,lab_id,prod_id,variant_id,item->>'referencia',left(coalesce(nullif(item->>'nombre',''),item->>'referencia')||coalesce(' · '||nullif(item->>'variante',''),''),400),
   coalesce(nullif(item->>'foto_url',''),nullif(item->>'infoimagen','')),(item->>'precio_unitario')::numeric,(item->>'precio_unitario')::numeric,(item->>'cantidad')::integer)
  on conflict(pedido_id,producto_ra_id,variante_ra_id,clave_manual) do update
   set cantidad=public.ra_chat_pedido_items.cantidad+excluded.cantidad
   where public.ra_chat_pedido_items.precio_unitario=excluded.precio_unitario;
  if not found then raise exception 'WEB_ITEM_PRICE_CONFLICT'; end if;
 end loop;
 insert into public.ra_web_orders(id,tienda_id,negocio_id,request_key,payload,lab_order_id)
 values(order_row.id,shop.id,shop.negocio_id,p_request_key,normalized,lab_id);
 return jsonb_build_object('id',order_row.id,'numero_pedido',order_row.numero_pedido,'lab_order_id',lab_id,'duplicate',false);
end $function$;

-- Live-cart snapshots also serve the shared links and the staff order converter.
-- A snapshot never creates a reservation. Allocate a parent's held quantity once
-- across its variant lines, in their original order.
create or replace function public.ra_live_cart_current_items(p_store uuid, p_session text, p_items jsonb)
returns jsonb language sql stable set search_path = '' as $$
 select case when not exists(select 1 from public.tiendas where id=p_store and slug='mayoristas-ra' and tipo_tienda='RA')
   then p_items else (
 with lines as (
  select item, ord, coalesce(item->>'producto_id',item->>'id_producto',item->>'id') as raw_id,
    case when item->>'cantidad' ~ '^[0-9]{1,9}$' then (item->>'cantidad')::bigint else 0 end as qty
  from jsonb_array_elements(case when jsonb_typeof(p_items)='array' then p_items else '[]'::jsonb end)
       with ordinality as x(item,ord)
 ), held as (
  select l.*, p.id as limited_id, r.cantidad as held_qty, r.expira_en,
    coalesce(sum(l.qty) over(partition by p.id order by l.ord rows between unbounded preceding and 1 preceding),0) as prior_qty
  from lines l
  left join public.productos p on p.solo_ra and p.id=case when l.raw_id ~ '^[0-9]{1,18}$' then l.raw_id::bigint end
  left join public.ra_reservas_solo_ra r on r.producto_id=p.id and r.tienda_id=p_store and r.sesion_id=p_session
    and r.expira_en>statement_timestamp() and p.activo
 )
 select coalesce(jsonb_agg(case when limited_id is null then item
    else item || jsonb_build_object('cantidad',least(qty,held_qty-prior_qty),'solo_ra',true,'expires_at',expira_en) end
    order by ord) filter(where limited_id is null or (qty>0 and held_qty>prior_qty)), '[]'::jsonb)
 from held
 ) end
$$;
revoke all on function public.ra_live_cart_current_items(uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.ra_live_cart_current_items(uuid,text,jsonb) to service_role;

-- Staff views read carritos_web directly. Refresh only open snapshots that
-- actually contain a due reservation, including when the browser is closed.
alter table public.carritos_web add column if not exists proxima_reserva_expira_en timestamptz;
create index if not exists carritos_web_reserva_expira_idx on public.carritos_web(proxima_reserva_expira_en)
 where proxima_reserva_expira_en is not null;

create or replace function public.ra_live_cart_clean_snapshot() returns trigger
language plpgsql set search_path = '' as $$
declare items jsonb; total_qty numeric; total_price numeric;
begin
 if new.estado = 'COMPLETADO' or jsonb_typeof(new.productos) is distinct from 'array' or not exists (
   select 1 from public.tiendas where id=new.tienda_id and slug='mayoristas-ra' and tipo_tienda='RA'
 ) then
   new.proxima_reserva_expira_en := null;
   return new;
 end if;
 items := public.ra_live_cart_current_items(new.tienda_id,new.sesion_id,new.productos);
 select min(r.expira_en) into new.proxima_reserva_expira_en
 from jsonb_array_elements(items) item join public.ra_reservas_solo_ra r
   on r.tienda_id=new.tienda_id and r.sesion_id=new.sesion_id and r.expira_en>statement_timestamp()
   and r.producto_id=case when coalesce(item->>'producto_id',item->>'id_producto',item->>'id') ~ '^[0-9]{1,18}$'
     then coalesce(item->>'producto_id',item->>'id_producto',item->>'id')::bigint end;
 if items is distinct from new.productos then
   new.productos := items;
   -- Keep legacy owner-supplied totals if a mixed cart has a malformed ordinary line.
   select case when count(*)=count(qty) then coalesce(sum(qty),0) end,
          case when count(*)=count(qty*price) then coalesce(sum(qty*price),0) end
   into total_qty,total_price
   from (select case when item->>'cantidad' ~ '^[0-9]{1,9}$' then (item->>'cantidad')::numeric end as qty,
        case when coalesce(item->>'precio',item->>'precio_unitario','0') ~ '^[0-9]{1,18}([.][0-9]{1,8})?$'
          then coalesce(item->>'precio',item->>'precio_unitario','0')::numeric end as price
        from jsonb_array_elements(items) item) safe;
   if total_qty between 0 and 2147483647 then new.cantidad_productos:=total_qty;end if;
   if total_price is not null then new.subtotal:=total_price;end if;
 end if;
 return new;
end $$;
revoke all on function public.ra_live_cart_clean_snapshot() from public, anon, authenticated;
drop trigger if exists trg_ra_live_cart_clean_snapshot on public.carritos_web;
create trigger trg_ra_live_cart_clean_snapshot before insert or update of productos,estado on public.carritos_web
 for each row execute function public.ra_live_cart_clean_snapshot();

-- A closed cart can no longer use leftover holds for lines omitted at checkout.
create or replace function public.ra_live_cart_release_remaining() returns trigger
language plpgsql set search_path = '' as $$
begin
 delete from public.ra_reservas_solo_ra where tienda_id=old.tienda_id and sesion_id=old.sesion_id
  and exists(select 1 from public.tiendas where id=old.tienda_id and slug='mayoristas-ra' and tipo_tienda='RA');
 return old;
end $$;
revoke all on function public.ra_live_cart_release_remaining() from public, anon, authenticated;
drop trigger if exists trg_ra_live_cart_release_deleted on public.carritos_web;
create trigger trg_ra_live_cart_release_deleted after delete on public.carritos_web
 for each row execute function public.ra_live_cart_release_remaining();
drop trigger if exists trg_ra_live_cart_release_completed on public.carritos_web;
create trigger trg_ra_live_cart_release_completed after update of estado on public.carritos_web
 for each row when (new.estado='COMPLETADO' and old.estado is distinct from new.estado)
 execute function public.ra_live_cart_release_remaining();

update public.carritos_web c set productos=c.productos
 where c.estado<>'COMPLETADO'
 and exists(select 1 from public.tiendas where id=c.tienda_id and slug='mayoristas-ra' and tipo_tienda='RA')
 and exists(
  select 1 from jsonb_array_elements(case when jsonb_typeof(c.productos)='array' then c.productos else '[]'::jsonb end) i
  join public.productos p on p.solo_ra and p.id=case when coalesce(i->>'producto_id',i->>'id_producto',i->>'id') ~ '^[0-9]{1,18}$'
    then coalesce(i->>'producto_id',i->>'id_producto',i->>'id')::bigint end
 );
do $$
begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
  perform cron.schedule('ra_live_cart_prune_expired_reservations','* * * * *',
    'update public.carritos_web set productos=productos where proxima_reserva_expira_en <= statement_timestamp() and estado <> ''COMPLETADO''');
 end if;
end $$;

CREATE OR REPLACE FUNCTION public.ra_live_cart_resume(p_store uuid, p_token uuid, p_device text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare c public.carritos_web%rowtype; a public.ra_live_cart_access%rowtype; lines jsonb;
begin
 if (p_token is null)=(p_device is null) then raise exception 'CART_LINK_INVALID';end if;
 select w.* into c from public.carritos_web w join public.ra_live_cart_access x on x.cart_id=w.id
 join public.tiendas t on t.id=w.tienda_id and t.negocio_id=w.negocio_id and t.activa
 where w.tienda_id=p_store and (x.share_token=p_token or x.device_session=p_device) for update of w;
 if not found then raise exception 'CART_LINK_INVALID';end if;
 select * into strict a from public.ra_live_cart_access where cart_id=c.id for update;
 if c.estado='COMPLETADO' or a.lab_order_id is not null then raise exception 'CART_CLOSED';end if;
 if p_token is not null then
  update public.ra_live_cart_access set device_session='rcl_'||gen_random_uuid()::text where cart_id=c.id returning * into a;
  update public.carritos_web set ultima_actividad=clock_timestamp() where id=c.id;
 elsif a.device_session is distinct from p_device then raise exception 'CART_LINK_INVALID';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('producto_id',v->'producto_id','variante_id',v->'variante_id',
  'cantidad',v->'cantidad','referencia',v->'referencia','nombre',v->'nombre','variante',v->'variante','precio',v->'precio',
  'solo_ra',v->'solo_ra','expires_at',v->'expires_at') order by ord),'[]')
 into lines from jsonb_array_elements(public.ra_live_cart_current_items(c.tienda_id,c.sesion_id,c.productos)) with ordinality z(v,ord);
 return jsonb_build_object('sesion',a.device_session,'productos',lines);
end $function$;

CREATE OR REPLACE FUNCTION public.ra_live_cart_share(p_cart uuid, p_store uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare c public.carritos_web%rowtype; token uuid;
begin
 select w.* into c from public.carritos_web w join public.tiendas t on t.id=w.tienda_id and t.negocio_id=w.negocio_id and t.activa
 where w.id=p_cart and w.tienda_id=p_store for update of w;
 if not found or c.estado='COMPLETADO' or jsonb_array_length(public.ra_live_cart_current_items(c.tienda_id,c.sesion_id,c.productos))=0
 or exists(select 1 from public.ra_web_orders where tienda_id=p_store and (payload->>'sesion_id'=c.sesion_id or request_key='cart:'||c.id::text))
 or exists(select 1 from public.ra_carrito_make_envios where carrito_id=p_cart) then raise exception 'CART_CLOSED';end if;
 insert into public.ra_live_cart_access as a(cart_id,share_token) values(p_cart,gen_random_uuid())
 on conflict(cart_id) do update set share_token=coalesce(a.share_token,excluded.share_token)
 where a.lab_order_id is null returning share_token into token;
 if token is null then raise exception 'CART_CLOSED';end if;
 return token;
end $function$;

CREATE OR REPLACE FUNCTION public.ra_live_cart_convert(p_cart uuid, p_store uuid, p_expected timestamp with time zone, p_line text, p_staff uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare c public.carritos_web%rowtype; cfg public.ra_web_order_control%rowtype; phone text; contact uuid; chat uuid;
 doc public.ra_chat_pedidos%rowtype; line jsonb; pid bigint; vid bigint; qty integer; price numeric;
 product public.productos%rowtype; variant public.producto_variantes%rowtype; master uuid; variation uuid;
 ref text; title text; photo text; payment text; customer jsonb; city public.ciudades_envio%rowtype; ledger_order uuid; original_items jsonb;
begin
 select * into c from public.carritos_web where id=p_cart and tienda_id=p_store for update;
 if not found then raise exception 'CART_NOT_FOUND';end if;
 select cfg1.* into cfg from public.ra_web_order_control cfg1 join public.tiendas t on t.id=cfg1.tienda_id and t.activa
 join public.ra_phone_lines pl on pl.phone_number_id=cfg1.phone_number_id and pl.active
 join public.ra_locations loc on loc.id=pl.location_id and loc.active and loc.catalogo_negocio_id=c.negocio_id
 where cfg1.id='principal' and cfg1.tienda_id=c.tienda_id and cfg1.negocio_id=c.negocio_id and cfg1.phone_number_id=p_line;
 if not found or cfg.mode<>'direct' then raise exception 'CART_STORE_UNAVAILABLE';end if;
 select o.* into doc from public.ra_live_cart_access a join public.ra_chat_pedidos o on o.id=a.lab_order_id where a.cart_id=c.id;
 if doc.id is null then
  select o.* into doc from public.ra_web_orders w join public.ra_chat_pedidos o on o.id=w.lab_order_id
   where w.tienda_id=c.tienda_id and (w.request_key='cart:'||c.id::text or w.payload->>'sesion_id'=c.sesion_id) limit 1;
 end if;
 if doc.id is null then
  if c.estado='COMPLETADO' or exists(select 1 from public.ra_carrito_make_envios where carrito_id=c.id) then raise exception 'CART_CLOSED';end if;
  if c.ultima_actividad is distinct from p_expected then raise exception 'CART_STALE';end if;
  phone:=public.ra_contact_commercial_phone(null,c.telefono_cliente);
  if phone is null or phone !~ '^573[0-9]{9}$' then raise exception 'CART_PHONE_REQUIRED';end if;
  original_items:=c.productos;
  c.productos:=public.ra_live_cart_current_items(c.tienda_id,c.sesion_id,c.productos);
  if jsonb_typeof(c.productos) is distinct from 'array' or jsonb_array_length(c.productos) not between 1 and 500 then raise exception 'CART_ITEMS_INVALID';end if;
  contact:=public.ra_order_contact_for_phone(cfg.phone_number_id,phone,nullif(trim(c.nombre_cliente),''),'WEB');
  select * into city from public.ciudades_envio where ciudad_departamento=c.ciudad and activa limit 1;
  customer:=jsonb_build_object('nombre',nullif(trim(c.nombre_cliente),''),'cedula',c.cedula_cliente,'correo',c.correo_cliente,'direccion',c.direccion_cliente);
  if customer->>'nombre' is not null then perform public.ra_apply_web_customer_profile(contact,customer,city.ciudad_departamento,city.ciudad_id,true);end if;
  insert into public.whatsapp_conversations(contacto_id,phone_number_id,telefono_empresa)
   select contact,cfg.phone_number_id,regexp_replace(pl.display_phone,'[^0-9]','','g') from public.ra_phone_lines pl where pl.phone_number_id=cfg.phone_number_id
   on conflict(contacto_id,phone_number_id) do update set actualizado_en=clock_timestamp() returning id into chat;
  payment:=case upper(trim(c.forma_pago)) when 'TRANSFERENCIA' then 'CONTADO_CON_ENVIO' when 'CONTADO CON ENVIO' then 'CONTADO_CON_ENVIO'
   when 'CONTRA_ENTREGA' then 'PAGO_EN_CASA' when 'PAGO EN CASA' then 'PAGO_EN_CASA' when 'CONTADO' then 'CONTADO'
   when 'RECOGEN EN LOCAL' then 'RECOGE_EN_LOCAL' else 'SIN_DEFINIR' end;
  insert into public.ra_chat_pedidos(conversacion_id,contacto_id,phone_number_id,creado_por_staff_id,nombre_cliente,forma_pago,observaciones)
  values(chat,contact,cfg.phone_number_id,p_staff,nullif(left(trim(c.nombre_cliente),150),''),payment,'Pedido creado por el equipo desde el carrito de la tienda.') returning * into doc;
  if exists(select 1 from jsonb_array_elements(c.productos) i
    join public.productos p on p.solo_ra and p.id=case when coalesce(i->>'producto_id',i->>'id_producto',i->>'id') ~ '^[0-9]{1,18}$'
       then coalesce(i->>'producto_id',i->>'id_producto',i->>'id')::bigint end) then
   insert into public.pedidos(negocio_id) values(c.negocio_id) returning id into ledger_order;
   perform public.ra_solo_ra_confirmar(ledger_order,c.tienda_id,c.sesion_id,c.productos,doc.id);
  end if;
  for line in select value from jsonb_array_elements(c.productos) loop
   pid:=coalesce(line->>'producto_id',line->>'id_producto',line->>'id')::bigint;vid:=nullif(line->>'variante_id','')::bigint;
   qty:=(line->>'cantidad')::integer;price:=coalesce(line->>'precio',line->>'precio_unitario')::numeric;
   if qty is null or qty not between 1 and 9999 or price is null or price not between 0 and 99999999 then raise exception 'CART_ITEMS_INVALID';end if;
   select * into product from public.productos where id=pid and negocio_id=c.negocio_id;
   if not found then raise exception 'CART_PRODUCT_CHANGED';end if;
   select * into variant from public.producto_variantes where id=vid and producto_id=pid and negocio_id=c.negocio_id;
   if vid is not null and variant.id is null then raise exception 'CART_PRODUCT_CHANGED';end if;
   ref:=coalesce(nullif(variant.referencia,''),nullif(product.referencia,''),nullif(line->>'referencia',''));
   title:=left(coalesce(nullif(product.nombre,''),line->>'nombre',ref)||coalesce(' · '||nullif(variant.nombre_variante,''),''),400);
   photo:=coalesce(nullif(variant.foto_url,''),nullif(product.foto_url,''),nullif(product.infoimagen,''));
   select m.id into master from public.ra_productos_principal m where m.negocio_id=c.negocio_id and m.fuente_catalogo_id=pid;
   select v.id into variation from public.ra_producto_variantes_principal v where v.producto_ra_id=master and v.fuente_variante_id=vid;
   if vid is not null and variation is null then master:=null;end if;
   if master is null then
    select v.producto_ra_id,v.id into master,variation from public.ra_producto_variantes_principal v where v.negocio_id=c.negocio_id and upper(v.referencia)=upper(ref);
    if not found and vid is null then select m.id into master from public.ra_productos_principal m where m.negocio_id=c.negocio_id and upper(m.referencia)=upper(ref);end if;
   end if;
   if ref is null or (master is null and ref !~ '^[A-Z0-9-]{2,30}$') then raise exception 'CART_PRODUCT_CHANGED';end if;
   insert into public.ra_chat_pedido_items(pedido_id,producto_ra_id,variante_ra_id,referencia,nombre,foto_url,cantidad,precio_unitario,precio_catalogo)
   values(doc.id,master,variation,ref,title,photo,qty,price,price);
  end loop;
 end if;
 insert into public.ra_live_cart_access(cart_id,lab_order_id) values(c.id,doc.id) on conflict(cart_id) do update set lab_order_id=excluded.lab_order_id;
 if c.estado<>'COMPLETADO' then
  if original_items is not null and c.productos is distinct from original_items then
   select coalesce(sum((i->>'cantidad')::int),0),
          coalesce(sum((i->>'cantidad')::int*coalesce(i->>'precio',i->>'precio_unitario')::numeric),0)
   into c.cantidad_productos,c.subtotal from jsonb_array_elements(c.productos) i;
  end if;
  update public.carritos_web set estado='COMPLETADO',ultima_actividad=now(),completado_en=now(),
    productos=c.productos,cantidad_productos=c.cantidad_productos,subtotal=c.subtotal where id=c.id;
 end if;
 return jsonb_build_object('numero',coalesce(doc.numero_web,'PED'||doc.numero_externo::text),'conversation',doc.conversacion_id,'order',doc.id);
end $function$;
