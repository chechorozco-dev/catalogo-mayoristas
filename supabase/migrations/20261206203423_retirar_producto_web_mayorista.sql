-- A webhook retirement must preserve the SKU used by holds and confirmed sales.
create function public.ra_web_retirar_producto_principal(p_negocio uuid,p_producto_id bigint)
returns setof public.productos language plpgsql security invoker set search_path = '' as $$
declare producto public.productos%rowtype;
begin
  select p.* into producto from public.productos p
    join public.tiendas t on t.negocio_id=p.negocio_id and t.slug='mayoristas-ra' and t.tipo_tienda='RA'
    where p.negocio_id=p_negocio and p.id=p_producto_id for update of p;
  if not found then return; end if;
  if producto.solo_ra or producto.cupo_web_solo_ra is not null
    or exists(select 1 from public.ra_consumos_solo_ra c where c.producto_id=p_producto_id)
    or exists(select 1 from public.ra_reservas_solo_ra r where r.producto_id=p_producto_id and r.expira_en>clock_timestamp())
  then
    return query update public.productos set activo=false where negocio_id=p_negocio and id=p_producto_id returning *;
  else
    return query delete from public.productos where negocio_id=p_negocio and id=p_producto_id returning *;
  end if;
end $$;
revoke all on function public.ra_web_retirar_producto_principal(uuid,bigint) from public,anon,authenticated;
grant execute on function public.ra_web_retirar_producto_principal(uuid,bigint) to service_role;

-- The existing sync marks every catalog row as present, including inactive ones.
-- Staff search also reads en_catalogo_web. Preserve the retirement across subsequent metadata syncs.
create function public.ra_web_reflejar_retiro_limitado()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if exists(select 1 from public.productos p join public.tiendas t on t.negocio_id=p.negocio_id
     and t.slug='mayoristas-ra' and t.tipo_tienda='RA'
     where p.id=new.fuente_catalogo_id and p.negocio_id=new.negocio_id and not p.activo
       and (p.solo_ra or p.cupo_web_solo_ra is not null
         or exists(select 1 from public.ra_consumos_solo_ra c where c.producto_id=p.id)
         or exists(select 1 from public.ra_reservas_solo_ra r where r.producto_id=p.id and r.expira_en>clock_timestamp())))
  then
    new.en_catalogo_web:=false;
    new.eliminado_del_catalogo_en:=coalesce(old.eliminado_del_catalogo_en,now());
  end if;
  return new;
end $$;
revoke all on function public.ra_web_reflejar_retiro_limitado() from public,anon,authenticated;
create trigger ra_web_reflejar_retiro_limitado
before insert or update of en_catalogo_web,activo_web on public.ra_productos_principal
for each row when (new.en_catalogo_web and new.activo_web is false and new.fuente_catalogo_id is not null)
execute function public.ra_web_reflejar_retiro_limitado();
