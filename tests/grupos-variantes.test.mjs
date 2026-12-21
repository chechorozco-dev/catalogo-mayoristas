import test from "node:test";
import assert from "node:assert/strict";
import {agruparProductosWeb,seleccionarProductoAgrupado,limitarGruposAProductos,actualizarProductoAgrupado} from "../lib/catalogo/grupos-variantes.mjs";

const p=(id,price,stock,more={})=>({id,referencia:"RA"+id,nombre:"Ref "+id,precio:price,cantidad_disponible:stock,tiene_variantes:false,solo_ra:false,...more});
const group={id:"g1",name:"Camándula",optionType:"Color",coverWebProductId:2,members:[{webProductId:1,label:"Dorado"},{webProductId:2,label:"Plateado"},{webProductId:3,label:"Bicolor"}]};
test("one card, original identities, individual prices and stock",()=>{
 const a=p(1,2000,5),b=p(2,3000,8,{solo_ra:true}),c=p(3,4000,3),d=p(4,1000,2);
 const list=agruparProductosWeb([a,b,c,d],[group]);
 assert.equal(list.length,2);assert.equal(list[0].nombre,"Camándula");assert.equal(list[0].id,2);assert.equal(list[0].precio,2000);
 assert.deepEqual(list[0].variantes.map(v=>v.id),[1,2,3]);
 assert.equal(seleccionarProductoAgrupado(list[0],2),b);
 assert.equal(seleccionarProductoAgrupado(list[0],1),a);
 assert.equal(seleccionarProductoAgrupado(list[0],1).variante_id,undefined);
 assert.equal(list[1],d);
});
test("never reintroduce filtered or unavailable products",()=>{
 const a=p(1,2000,0),b=p(2,3000,8),d=p(4,1000,2);
 const list=agruparProductosWeb([a,b,d],[group]);
 assert.deepEqual(list[0].variantes.map(v=>v.id),[2]);
 assert.equal(seleccionarProductoAgrupado(list[0],3),null);
 assert.equal(seleccionarProductoAgrupado(list[0],null),null);
 assert.deepEqual(agruparProductosWeb([a,d],[group]),[d]);
});
test("legacy variants remain untouched even with stale metadata",()=>{
 const a=p(1,2000,5,{tiene_variantes:true}),b=p(2,3000,8);
 assert.deepEqual(agruparProductosWeb([a,b],[group]),[a,b]);
});
test("disabled flag or absent groups preserves list",()=>{
 const list=[p(1,2000,5),p(2,3000,8)];
 assert.equal(agruparProductosWeb(list,[]),list);
 assert.equal(seleccionarProductoAgrupado(list[0],1),null);
});

test("a reassigned web identifier cannot expose a different reference",()=>{
 const a=p(1,2000,5),b=p(2,3000,8);
 const changed={...group,members:[{webProductId:1,reference:"RA999",label:"Dorado"},{webProductId:2,reference:"RA2",label:"Plateado"}]};
 assert.deepEqual(agruparProductosWeb([a,b],[changed]),[a,b]);
});

test("an open group uses current prices and stock without substituting a removed choice",()=>{
 const original=[p(1,2000,5),p(2,3000,8,{solo_ra:true})];
 const opened=agruparProductosWeb(original,[group])[0];
 const current=[p(1,2500,2),p(2,3000,0,{solo_ra:true})];
 const updated=actualizarProductoAgrupado(opened,current,[group]);
 assert.equal(seleccionarProductoAgrupado(updated,1),current[0]);
 assert.equal(seleccionarProductoAgrupado(updated,2),null);
 assert.equal(actualizarProductoAgrupado(opened,[],[group]),null);
 assert.equal(actualizarProductoAgrupado(opened,current,[]),null);
 assert.equal(seleccionarProductoAgrupado(opened,1),original[0]);
});

test("public metadata contains only already-visible references and a visible cover",()=>{
 const hiddenCover={...group,coverWebProductId:3};
 const filtered=limitarGruposAProductos([hiddenCover],[p(1,2000,5),p(2,3000,8)]);
 assert.deepEqual(filtered[0].members.map(m=>m.webProductId),[1,2]);
 assert.equal(filtered[0].coverWebProductId,1);
 assert.equal(group.members.length,3);
 assert.deepEqual(limitarGruposAProductos([group],[]),[]);
 const onlyOne=limitarGruposAProductos([group],[p(2,3000,8)]);
 assert.deepEqual(onlyOne[0].members.map(m=>m.webProductId),[2]);
});
