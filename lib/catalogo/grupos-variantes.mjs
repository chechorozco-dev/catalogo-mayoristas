// Presentation only. Never send a group UUID or synthetic variant ID to checkout.
export function agruparProductosWeb(productos, grupos) {
  if (!Array.isArray(grupos) || !grupos.length) return productos;
  const byId = new Map(productos.map(p => [String(p.id), p]));
  const taken = new Set();
  const display = new Map();
  for (const group of grupos) {
    if (!group || !Array.isArray(group.members) || !group.name) continue;
    const matches = group.members.map(m => ({m,p:byId.get(String(m.webProductId))}))
      .filter(({p})=>p);
    // Invalid or stale metadata must never swallow an existing legacy variant.
    if (!matches.length || matches.some(({p,m})=>p.tiene_variantes || taken.has(String(p.id)) || !m.label || (m.reference != null && String(m.reference).trim().toUpperCase() !== String(p.referencia || "").trim().toUpperCase()))
      || new Set(matches.map(({p})=>String(p.id))).size!==matches.length) continue;
    const available = matches.filter(({p}) => p.cantidad_disponible == null || Number(p.cantidad_disponible)>0);
    for (const {p} of matches) taken.add(String(p.id));
    if (!available.length) continue;
    const cover = available.find(({p})=>String(p.id)===String(group.coverWebProductId)) || available[0];
    const card = {
      ...cover.p,
      nombre:group.name,
      referencia:cover.p.referencia,
      precio:Math.min(...available.map(({p})=>Number(p.precio))),
      // No shared availability: the selected original product is the source of truth.
      grupo_comercial: true,
      grupo_id:group.id,
      grupo_tipo:group.optionType,
      tiene_variantes:true,
      variantes:available.map(({m,p})=>({
        id:p.id, nombre_variante:m.label, referencia:p.referencia,
        foto_url:p.foto_url, foto_url_2:p.foto_url_2, precio:p.precio,
        producto_original:p
      }))
    };
    // Keep ordering of the original catalog, placing the group at its first member.
    display.set(String(matches[0].p.id),card);
    // First member in group order may not be first in catalog order. Use earliest catalog position.
    const first = productos.find(p=>matches.some(m=>m.p===p));
    if(first && String(first.id)!==String(matches[0].p.id)){
      display.delete(String(matches[0].p.id));display.set(String(first.id),card);
    }
  }
  return productos.flatMap(p=>display.has(String(p.id))?[display.get(String(p.id))]:taken.has(String(p.id))?[]:[p]);
}

export function seleccionarProductoAgrupado(producto, opcionId){
  if(!producto?.grupo_comercial)return null;
  const option=producto.variantes?.find(v=>String(v.id)===String(opcionId));
  // Return the actual SKU, with its original product ID, price, Solo RA and stock.
  // No variante_id: the existing product has always been a standalone SKU.
  return option?.producto_original || null;
}

// Send only metadata for products already visible in this storefront.
export function limitarGruposAProductos(grupos, productos) {
  const visible = new Set(productos.map(p => String(p.id)));
  return grupos.flatMap(group => {
    const members = group.members.filter(m => visible.has(String(m.webProductId)));
    if (!members.length) return [];
    const coverWebProductId = members.some(m => String(m.webProductId) === String(group.coverWebProductId))
      ? group.coverWebProductId : members[0].webProductId;
    return [{...group, members, coverWebProductId}];
  });
}

// An open modal must use the latest permitted SKUs, prices and availability.
export function actualizarProductoAgrupado(producto, productos, grupos) {
  if (!producto?.grupo_comercial) return producto;
  const group = grupos.find(g => String(g.id) === String(producto.grupo_id));
  if (!group) return null;
  return agruparProductosWeb(productos, [group]).find(p => p.grupo_comercial && String(p.grupo_id) === String(group.id)) || null;
}
