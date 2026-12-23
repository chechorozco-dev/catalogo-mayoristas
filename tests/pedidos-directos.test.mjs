import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s==='next/server')return {url:'data:text/javascript,export function after(callback){}',shortCircuit:true};return n(s,c);}});
const {POST}=await import('../app/api/confirmar-pedido/route.js');
import {checkoutKey,clearCheckoutKey} from '../lib/catalogo/checkout-key.mjs';
import {directRequestKey} from '../lib/integraciones/pedidosDirectos.mjs';
const shop={id:'2a6d7ead-6f80-4671-962a-8e8dbfa24dd4',slug:'mayoristas-ra',negocio_id:'business',tipo_tienda:'RA',activa:true};
const order=()=>({tienda_id:shop.id,sesion_id:'session-example',confirmacion_id:'checkout-example-123',cliente:{nombre:'Prueba',cedula:'0123456789',whatsapp:'3201112233',direccion:'Calle 1',ciudad_id:'CITY'},pago:{forma_pago:'TRANSFERENCIA'},valores:{total_pedido:30000},productos:[{producto_id:1,referencia:'RA1',nombre:'Producto',cantidad:2,precio_unitario:10000}]});
test('checkout directo guarda una vez y un reintento no llama Make ni genera otro número',async()=>{
 const previous=globalThis.fetch,oldUrl=process.env.NEXT_PUBLIC_SUPABASE_URL,oldKey=process.env.SUPABASE_SECRET_KEY;
 let created=0,legacy=0;const keys=new Map(),rpc=[];
 process.env.NEXT_PUBLIC_SUPABASE_URL='https://example.supabase.co';process.env.SUPABASE_SECRET_KEY='test';
 globalThis.fetch=async(url,init={})=>{
  const u=String(url);
  if(u.includes('/tiendas?'))return Response.json([shop]);
  if(u.includes('/ra_web_order_control?'))return Response.json([{mode:'direct',tienda_id:shop.id,negocio_id:shop.negocio_id}]);
  if(u.includes('/productos?'))return Response.json(created?[]:[{id:1,referencia:'RA7126',infoimagen:'picture',solo_ra:true,activo:true}],{headers:{'content-range':created?'*/0':'0-0/1'}});
  if(u.includes('/tienda_productos?'))return Response.json([]);
  if(u.includes('/ra_web_orders?')){const saved=keys.get(new URL(u).searchParams.get('request_key').slice(3));return Response.json(saved?[{...saved,payload:{numero_pedido:saved.numero_pedido}}]:[]);}
  if(u.includes('/rpc/ra_web_order_enqueue')){
   const b=JSON.parse(init.body);rpc.push(b);
   if(!keys.has(b.p_request_key)){keys.set(b.p_request_key,{id:'source-id',numero_pedido:'REM100',lab_order_id:'lab-id'});created++;}
   return Response.json(keys.get(b.p_request_key));
  }
  if(u.includes('/ra_webpush_events'))return new Response('',{status:201});
  legacy++;throw Error('Unexpected legacy call '+u);
 };
 try{
  for(let n=0;n<2;n++){const r=await POST({json:async()=>order()});assert.equal(r.status,200);assert.equal((await r.json()).numero_pedido,'REM100');}
  assert.equal(created,1);assert.equal(rpc.length,1);assert.equal(legacy,0);assert.equal(rpc[0].p_tienda_id,shop.id);assert.equal(rpc[0].p_payload.productos[0].infoimagen,'picture');
  assert.equal(rpc[0].p_payload.productos[0].referencia,'RA7126');
  assert.equal(rpc[0].p_payload.cliente.cedula,'0123456789');
 }finally{globalThis.fetch=previous;if(oldUrl===undefined)delete process.env.NEXT_PUBLIC_SUPABASE_URL;else process.env.NEXT_PUBLIC_SUPABASE_URL=oldUrl;if(oldKey===undefined)delete process.env.SUPABASE_SECRET_KEY;else process.env.SUPABASE_SECRET_KEY=oldKey;}
});
test('checkout keys survive a failed request and change after acknowledged purchase or cart edits',async()=>{
 const values=new Map(),storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 const p=order();const first=await checkoutKey(p,storage);assert.equal(await checkoutKey(p,storage),first);
 assert.notEqual(await checkoutKey({...p,productos:[{cantidad:3}]},storage),first);
 clearCheckoutKey(p,storage);assert.notEqual(await checkoutKey(p,storage),first);
 assert.equal(directRequestKey(p),directRequestKey(p));
 assert.notEqual(directRequestKey(p),directRequestKey({...p,sesion_id:'another-session'}));
});
test('la clave del envío no altera la identidad de una compra al reintentar',async()=>{
 const values=new Map(),storage={getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};
 const p=order();delete p.confirmacion_id;
 const first=await checkoutKey(p,storage);
 p.confirmacion_id=first;
 assert.equal(await checkoutKey(p,storage),first);
 const {confirmacion_id,...reconstruido}=p;
 assert.equal(await checkoutKey(reconstruido,storage),first);
});

test('una reserva que vence durante el checkout se retira antes de notificar o confirmar', async t => {
  const retirados = [{ producto_id: 1, variante_id: 27 }];
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const originalKey = process.env.SUPABASE_SECRET_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid';
  process.env.SUPABASE_SECRET_KEY = 'prueba';
  t.after(() => {
    if (originalUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl;
    if (originalKey === undefined) delete process.env.SUPABASE_SECRET_KEY;
    else process.env.SUPABASE_SECRET_KEY = originalKey;
  });
  const escrituras = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const ruta = new URL(url).pathname.split('/').pop();
    if (init.method === 'POST') {
      escrituras.push(ruta);
      assert.equal(ruta, 'ra_web_order_enqueue_cart');
      const [item] = JSON.parse(init.body).p_payload.productos;
      assert.equal(item.referencia, 'RA7126-ORO');
      return Response.json({ message: 'CART_RESERVATION_EXPIRED', details: JSON.stringify(retirados) },
        { status: 400 });
    }
    const filas = {
      tiendas: [shop],
      ra_web_order_control: [{ mode: 'direct', tienda_id: shop.id, negocio_id: shop.negocio_id }],
      ra_web_orders: [],
      tienda_productos: [],
      productos: [{ id: 1, activo: true, tiene_variantes: true, referencia: 'RA7126', solo_ra: true }],
      producto_variantes: [{ id: 27, producto_id: 1, activo: true, referencia: 'RA7126-ORO' }],
    }[ruta];
    assert.ok(filas);
    return Response.json(filas, {headers:{'content-range':filas.length?'0-0/1':'*/0'}});
  });
  const pedido = order();
  pedido.productos[0].variante_id = 27;
  const respuesta = await POST({ json: async () => pedido });
  assert.equal(respuesta.status, 409);
  assert.deepEqual(await respuesta.json(), { ok: false, codigo: 'CARRITO_ACTUALIZADO', retirados });
  assert.deepEqual(escrituras, ['ra_web_order_enqueue_cart']);
});

test("si se deshabilitó el destino después de seleccionarlo se pide revisar el flete", async t => {
  t.mock.property(process, "env", { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://catalogo.test", SUPABASE_SECRET_KEY: "prueba" });
  const filas = {
    tiendas: [shop],
    ra_web_order_control: [{ mode: "direct", tienda_id: shop.id, negocio_id: shop.negocio_id }],
    ra_web_orders: [], tienda_productos: [], productos: [{ id: 1, activo: true, referencia: "RA1" }],
  };
  const escrituras = [];
  t.mock.method(globalThis, "fetch", async (url, opciones) => {
    const ruta = new URL(url).pathname.split("/").pop();
    if (opciones.method === "POST") {
      escrituras.push(ruta);
      return Response.json({ message: "INVALID_SHIPPING_CITY" }, { status: 400 });
    }
    return Response.json(filas[ruta], { headers: { "content-range": filas[ruta].length ? "0-0/1" : "*/0" } });
  });
  const respuesta = await POST({ json: async () => order() });
  assert.equal(respuesta.status, 400);
  assert.match((await respuesta.json()).error, /flete por WhatsApp/);
  assert.deepEqual(escrituras, ["ra_web_order_enqueue_cart"]);
});

test("el pedido directo conserva la entrega elegida para esa compra", async t => {
  t.mock.property(process, "env", { ...process.env, NEXT_PUBLIC_SUPABASE_URL: "https://catalogo.test", SUPABASE_SECRET_KEY: "prueba" });
  const filas = {
    tiendas: [shop], ra_web_order_control: [{ mode: "direct", tienda_id: shop.id, negocio_id: shop.negocio_id }],
    ra_web_orders: [], tienda_productos: [], productos: [{ id: 1, activo: true, referencia: "RA1" }],
  };
  const guardados = [];
  t.mock.method(globalThis, "fetch", async (url, opciones) => {
    const ruta = new URL(url).pathname.split("/").pop();
    if (ruta === "ra_web_order_enqueue_cart") {
      guardados.push(JSON.parse(opciones.body).p_payload.cliente);
      return Response.json({ id: "pedido", numero_pedido: "TEST01" });
    }
    if (ruta === "ra_webpush_events") return new Response(null, { status: 201 });
    return Response.json(filas[ruta], { headers: { "content-range": filas[ruta].length ? "0-0/1" : "*/0" } });
  });
  async function confirmar(datos) {
    const p = order();
    p.cliente = { ...p.cliente, oficina_entrega: { name: "Oficina vieja" }, oficina_preferida: "Anterior", ...datos };
    return POST({ json: async () => p });
  }
  for (const tipo_entrega of ["DOMICILIO", undefined, "OFICINA"]) {
    const respuesta = await confirmar({ tipo_entrega, direccion: " Calle nueva 15 " });
    assert.equal(respuesta.status, 200);
    const cliente = guardados.at(-1);
    assert.equal(cliente.tipo_entrega, tipo_entrega ?? "DOMICILIO");
    assert.equal(cliente.direccion, tipo_entrega === "OFICINA" ? "" : "Calle nueva 15");
    assert.equal(cliente.ciudad_id, "CITY");
    assert.equal(cliente.oficina_entrega, undefined);
    assert.equal(cliente.oficina_preferida, undefined);
  }
  for (const datos of [
    { tipo_entrega: "DOMICILIO", direccion: " " },
    { tipo_entrega: "OFICINA", ciudad_id: "" },
    { tipo_entrega: "DESCONOCIDA" },
  ]) assert.equal((await confirmar(datos)).status, 400);
  assert.equal(guardados.length, 3);
});
