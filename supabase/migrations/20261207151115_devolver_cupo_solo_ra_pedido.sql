-- Preserve every checkout receipt, including those whose units were returned.
alter table public.ra_consumos_solo_ra
  add column devuelto_en timestamptz,
  add column cuenta_en_cupo boolean not null default true;

update public.ra_consumos_solo_ra c set lab_pedido_id=w.lab_order_id
from public.ra_web_orders w where w.id=c.pedido_id and c.lab_pedido_id is null;
-- Historical web checkouts can predate the direct Lab pointer.
update public.ra_consumos_solo_ra c set lab_pedido_id=p.id
from public.ra_chat_pedidos p where c.lab_pedido_id is null and c.pedido_id=p.web_pedido_id;
update public.ra_consumos_solo_ra c set lab_pedido_id=(h.despues->>'apartado_id')::uuid
from public.ra_chat_pedido_cambios h where c.lab_pedido_id=h.pedido_id and h.accion='CONVERTIR_A_APARTADO';
update public.ra_consumos_solo_ra c set devuelto_en=coalesce(p.eliminado_en,p.actualizado_en)
from public.ra_chat_pedidos p where c.lab_pedido_id=p.id and p.etapa_operativa='ORIGEN'
  and p.estado in ('CANCELADO','ELIMINADO') and not p.sync_remote_locked and p.sync_state<>'archived'
  and upper(trim(coalesce(p.appsheet_data->>'ESTADO',''))) not in ('DESPACHADO','CERRADO','ARCHIVADO');
create index ra_consumos_solo_ra_pedido_lab on public.ra_consumos_solo_ra(lab_pedido_id);

-- Recover which sales preceded the current published quantity on older listings.
with ventas as (
  select c.pedido_id,c.producto_id,
    sum(c.cantidad) over(partition by c.producto_id order by c.consumido_en,c.pedido_id
                         rows unbounded preceding) as acumulado
  from public.ra_consumos_solo_ra c
)
update public.ra_consumos_solo_ra c set cuenta_en_cupo=false
from ventas v join public.productos p on p.id=v.producto_id
where c.pedido_id=v.pedido_id and c.producto_id=v.producto_id and v.acumulado<=p.ventas_inicio_cupo_web;

create or replace function public.ra_solo_ra_inicio_cupo_web()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' then
    if old.cupo_web_solo_ra is not distinct from new.cupo_web_solo_ra then
      new.ventas_inicio_cupo_web:=old.ventas_inicio_cupo_web;
      return new;
    end if;
    -- A later AppSheet count supersedes the previous publication quota.
    update public.ra_consumos_solo_ra set cuenta_en_cupo=false where producto_id=new.id and cuenta_en_cupo;
  end if;
  if new.cupo_web_solo_ra is null then
    new.ventas_inicio_cupo_web:=0;
  else
    select coalesce(sum(c.cantidad),0) into new.ventas_inicio_cupo_web
    from public.ra_consumos_solo_ra c where c.producto_id=new.id;
  end if;
  return new;
end;
$$;

create function public.ra_solo_ra_devolver_pedido()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  update public.ra_consumos_solo_ra c set devuelto_en=clock_timestamp()
  where c.devuelto_en is null and (c.lab_pedido_id=new.id or
    (c.lab_pedido_id is null and c.pedido_id=new.web_pedido_id));
  return new;
end;
$$;
revoke all on function public.ra_solo_ra_devolver_pedido() from public,anon,authenticated;
create trigger ra_solo_ra_devolver_pedido after update of estado on public.ra_chat_pedidos
for each row when (
  old.estado in ('BORRADOR','CONFIRMADO') and new.estado in ('CANCELADO','ELIMINADO')
  and old.etapa_operativa='ORIGEN' and not old.sync_remote_locked and old.sync_state<>'archived'
  and upper(trim(coalesce(old.appsheet_data->>'ESTADO',''))) not in ('DESPACHADO','CERRADO','ARCHIVADO')
) execute function public.ra_solo_ra_devolver_pedido();

-- A conversion cancels the source document and creates its replacement in one transaction.
create function public.ra_solo_ra_trasladar_consumo()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
  update public.ra_consumos_solo_ra c set lab_pedido_id=(new.despues->>'apartado_id')::uuid,devuelto_en=null
  from public.ra_chat_pedidos p where p.id=new.pedido_id
    and (c.lab_pedido_id=p.id or (c.lab_pedido_id is null and c.pedido_id=p.web_pedido_id));
  return new;
end;
$$;
revoke all on function public.ra_solo_ra_trasladar_consumo() from public,anon,authenticated;
create trigger ra_solo_ra_trasladar_consumo after insert on public.ra_chat_pedido_cambios
for each row when (new.accion='CONVERTIR_A_APARTADO') execute function public.ra_solo_ra_trasladar_consumo();

create or replace function public.ra_solo_ra_existencias(p_producto_id bigint)
returns integer language sql stable security invoker set search_path = '' as $$
  with producto as (
    select p.id, p.cant, p.cupo_web_solo_ra, p.negocio_id, m.id as maestro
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
    select c.cantidad, c.cuenta_en_cupo, coalesce(c.lab_pedido_id, w.lab_order_id) as documento
    from public.ra_consumos_solo_ra c left join public.ra_web_orders w on w.id=c.pedido_id
    where c.producto_id=p_producto_id and c.devuelto_en is null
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
  select least(
    greatest(0, coalesce((select fisico-apartado from saldo),(select cant from producto),0)
      - coalesce((select sum(cantidad) from pendientes),0)
      - coalesce((select sum(cantidad) from sin_descontar),0)),
    -- In PostgreSQL LEAST ignores a null argument: an unpublished quota
    -- therefore preserves the existing stock policy for older references.
    (select greatest(0, p.cupo_web_solo_ra - coalesce((select sum(cantidad) from ventas where cuenta_en_cupo),0))
     from producto p where p.cupo_web_solo_ra is not null)
  )::integer;
$$;
