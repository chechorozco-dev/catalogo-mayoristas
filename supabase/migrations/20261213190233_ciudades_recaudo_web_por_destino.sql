-- Solo el lote habilitado desde las cotizaciones nuevas opta por la restricción.
-- Las ciudades anteriores mantienen la regla de pago que ya tenían.
set local lock_timeout='3s';
alter table public.ciudades_envio add column validar_recaudo_web boolean;
comment on column public.ciudades_envio.validar_recaudo_web is 'Si es true, limitar la contraentrega de la web a destinos con pago en casa confirmado.';
