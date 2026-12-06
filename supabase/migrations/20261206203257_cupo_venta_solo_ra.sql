-- A Solo RA listing may offer fewer pieces than the store physically has.
-- Keep this published quantity independent of the Lab physical-stock mirror.
alter table public.productos
  add column cupo_web_solo_ra integer check (cupo_web_solo_ra between 0 and 1000000),
  add column ventas_inicio_cupo_web bigint not null default 0 check (ventas_inicio_cupo_web>=0);

-- A confirmed sale and a product update both lock the same product row.
-- Ignore repeated quantities, activation changes and changes to photos/prices.
create function public.ra_solo_ra_inicio_cupo_web()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op='UPDATE' then
    if old.cupo_web_solo_ra is not distinct from new.cupo_web_solo_ra then
      new.ventas_inicio_cupo_web:=old.ventas_inicio_cupo_web;
      return new;
    end if;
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
revoke all on function public.ra_solo_ra_inicio_cupo_web() from public, anon, authenticated;
create trigger ra_solo_ra_inicio_cupo_web
before insert or update of cupo_web_solo_ra,ventas_inicio_cupo_web on public.productos
for each row execute function public.ra_solo_ra_inicio_cupo_web();

create or replace function public.ra_solo_ra_existencias(p_producto_id bigint)
returns integer language sql stable security invoker set search_path = '' as $$
  with producto as (
    select p.id, p.cant, p.cupo_web_solo_ra, p.ventas_inicio_cupo_web, p.negocio_id, m.id as maestro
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
  select least(
    greatest(0, coalesce((select fisico-apartado from saldo),(select cant from producto),0)
      - coalesce((select sum(cantidad) from pendientes),0)
      - coalesce((select sum(cantidad) from sin_descontar),0)),
    -- In PostgreSQL LEAST ignores a null argument: an unpublished quota
    -- therefore preserves the existing stock policy for older references.
    (select greatest(0, p.cupo_web_solo_ra + p.ventas_inicio_cupo_web - coalesce((select sum(cantidad) from ventas),0))
     from producto p where p.cupo_web_solo_ra is not null)
  )::integer;
$$;
