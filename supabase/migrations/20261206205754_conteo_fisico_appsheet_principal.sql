alter table public.productos add column conteo_appsheet integer check (conteo_appsheet between 0 and 999999);

-- Only the principal AppSheet webhook supplies this column on explicit counts.
-- Run after the ordinary catalog-to-master and initial stock triggers.
create function public.ra_aplicar_conteo_appsheet_principal() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  local_lab uuid;
  maestro uuid;
  saldo public.ra_inventario_saldos%rowtype;
begin
  if not exists(select 1 from public.tiendas where negocio_id=new.negocio_id and slug='mayoristas-ra' and tipo_tienda='RA') then
    raise exception 'Conteo AppSheet fuera del negocio principal';
  end if;
  if new.tiene_variantes then
    raise exception 'El conteo requiere la cantidad de cada variante';
  end if;
  select id into strict local_lab from public.ra_locations where catalogo_negocio_id=new.negocio_id and active and stock_enabled and inventory_source='LAB';
  select id into strict maestro from public.ra_productos_principal where negocio_id=new.negocio_id and fuente_catalogo_id=new.id;
  select * into saldo from public.ra_inventario_saldos where negocio_id=new.negocio_id and local_id=local_lab and producto_ra_id=maestro and variante_ra_id is null for update nowait;
  if saldo.fisico is distinct from new.conteo_appsheet then
    perform public.ra_inventory_web_stock_change(gen_random_uuid(),new.negocio_id,local_lab,maestro,null,'set',new.conteo_appsheet,saldo.fisico,'Conteo físico recibido de AppSheet en Mayoristas RA',null);
  end if;
  return new;
end $$;
revoke all on function public.ra_aplicar_conteo_appsheet_principal() from public,anon,authenticated;
create trigger zzzz_ra_conteo_appsheet_principal after insert or update of conteo_appsheet on public.productos
for each row when (new.conteo_appsheet is not null) execute function public.ra_aplicar_conteo_appsheet_principal();
