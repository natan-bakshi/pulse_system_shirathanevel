import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import esbuild from 'esbuild';

// Many suppliers and many cancellations at the same moment, through the REAL
// handlers and the REAL central queue (lock, keys, records). Only the database
// is in memory, with a delay on every call so that requests really interleave.
// No provider exists here: nothing can be sent.
const LATENCY=Number(process.env.BURST_LATENCY_MS||3);
async function bundle(entry){
 const stubs={'notificationCore.ts':'export const createNotificationCore=async()=>({ok:true});',
  'agreementLifecycle.ts':'export const afterAgreementChange=async()=>{};',
  'storedCards.ts':'export const afterCardRelevantChange=async()=>{};',
  'leadManagementServer.ts':'export const leadMutationFields=async()=>({});'};
 const out=await esbuild.build({entryPoints:[entry],bundle:true,write:false,format:'cjs',target:'es2022',plugins:[{name:'stubs',setup(b){
  b.onResolve({filter:/^npm:/},()=>({path:'sdk',namespace:'stub'}));
  b.onResolve({filter:/\.ts$/},a=>stubs[path.basename(a.path)]?{path:path.basename(a.path),namespace:'stub'}:undefined);
  b.onLoad({filter:/.*/,namespace:'stub'},a=>({contents:stubs[a.path]||'export const createClientFromRequest=()=>globalThis.__client;'}));
 }}]});
 return out.outputFiles[0].text;
}
const handlerCode=await bundle('base44/functions/handleEntityEvents/entry.ts');
const statusCode=await bundle('base44/functions/checkEventStatus/entry.ts');
const matches=(row,query)=>Object.entries(query).every(([k,v])=>v&&typeof v==='object'?v.$in.includes(row[k]):row[k]===v);
const pause=()=>new Promise(r=>setTimeout(r,LATENCY*(.5+Math.random())));

function world(suppliers,events=1){
 const past='2026-01-01T00:00:00.000000';
 const data={Event:Array.from({length:events},(_,i)=>({id:'event'+i,event_date:'2099-01-01',status:'confirmed',updated_date:past})),EventService:[],
  Supplier:Array.from({length:suppliers},(_,i)=>({id:'sup'+i,supplier_name:'Supplier '+i,phone:'05'+String(10000000+i)})),
  Service:[{id:'svc1',service_name:'Band'}],
  NotificationTemplate:[{id:'t1',type:'CANCEL_SUPPLIER',trigger_type:'supplier_assignment_delete',entity_name:'EventService',is_active:true,
   allowed_channels:['whatsapp'],target_audiences:['supplier'],whatsapp_body_template:'היי {{supplier_name}}, השיבוץ בוטל.'}],
  WhatsAppOutbox:[],WhatsAppQueueControl:[{id:'control',control_key:'global',enabled:true,paused:false,enqueue_owner:'',enqueue_until:''}],
  AppSettings:[{id:'a',setting_key:'whatsapp_default_provider',setting_value:'green'}],
  InAppNotification:[],Payment:[],PendingPushNotification:[],User:[{id:'owner',role:'admin'}]};
 const triggers=[];let n=0;
 const run=async(code,body)=>{
  let handler;
  vm.runInNewContext(code,{module:{exports:{}},exports:{},Deno:{serve:f=>handler=f,env:{get:()=>''}},
   Response:{json:(b,o={})=>({body:b,status:o.status||200})},console:{log(){},warn(){},error(){}},crypto,TextEncoder,TextDecoder,Date,Intl,URL,
   URLSearchParams,AbortSignal,setTimeout,clearTimeout,fetch:()=>{throw new Error('No network in tests');},__client:client});
  return JSON.parse(JSON.stringify((await handler({method:'POST',json:async()=>body})).body));
 };
 const entities=Object.fromEntries(Object.entries(data).map(([name,rows])=>[name,{
  get:async id=>{await pause();const r=rows.find(x=>x.id===id);return r?{...r}:null;},
  filter:async(q={},_s,limit=1000,skip=0)=>{await pause();return rows.filter(r=>matches(r,q)).reverse().slice(skip,skip+limit).map(r=>({...r}));},
  create:async d=>{await pause();const r={...d,id:name+(++n),created_date:new Date().toISOString()};rows.push(r);return {...r};},
  updateMany:async(q,ops)=>{await pause();const hit=rows.filter(r=>matches(r,q));hit.forEach(r=>Object.assign(r,ops.$set));return {updated:hit.length};},
  update:async(id,p)=>{
   await pause();const r=rows.find(x=>x.id===id),old={...r};Object.assign(r,p,{updated_date:new Date(Date.now()+(++n)/1000).toISOString()});
   // The platform starts the notification workflow without waiting for others.
   if(name==='EventService'&&(old.supplier_ids!==r.supplier_ids||old.supplier_statuses!==r.supplier_statuses))
    triggers.push(run(handlerCode,{event:{type:'update',entity_name:name,entity_id:id},old_data:old,data:{...r}}));
   return {...r};
  }
 }]));
 // Whoever the alert is addressed to, it reaches this one administrator.
 entities.User.filter=async()=>[{...data.User[0]}];
 const client={auth:{me:async()=>({id:'owner',role:'admin'})},entities,asServiceRole:{entities}};
 const assign=(id,event,ids)=>data.EventService.push({id,event_id:event,service_id:'svc1',supplier_ids:JSON.stringify(ids),
  supplier_statuses:JSON.stringify(Object.fromEntries(ids.map((s,i)=>[s,i%3?'confirmed':'pending']))),supplier_notes:'{}',updated_date:past});
 return {data,entities,assign,cancel:async event=>{
   const ask=await run(statusCode,{eventId:event,requestedStatus:'cancelled'});
   return run(statusCode,{eventId:event,requestedStatus:'cancelled',approvedSupplierIds:ask.suppliers.map(s=>s.id)});
  },settle:async()=>{const seen=[];while(triggers.length)seen.push(...await Promise.all(triggers.splice(0)));return seen;}};
}
const names=n=>Array.from({length:n},(_,i)=>'sup'+i);
const told=w=>w.data.WhatsAppOutbox.map(j=>j.supplier_id+'@'+(j.source_id.startsWith('event')?j.source_id:w.data.EventService.find(r=>r.id===j.source_id)?.event_id)).sort();

test('an event with 40 suppliers over 10 services: one message each, none missing, none repeated',async()=>{
 const w=world(40);
 // Every supplier is assigned to two services of the same event.
 for(let i=0;i<10;i++)w.assign('es'+i,'event0',names(40).filter((_,s)=>s%5===i%5));
 const r=await w.cancel('event0');await w.settle();
 assert.equal(r.success,true);assert.deepEqual(r.supplierNotices,{queued:40,notNotified:[]});
 assert.deepEqual(told(w),names(40).map(s=>s+'@event0').sort());
 assert.equal(w.data.InAppNotification.length,0);
});
test('six events cancelled together with the same 8 suppliers: every supplier hears about every event once',async()=>{
 const w=world(8,6);
 for(let e=0;e<6;e++)w.assign('es'+e,'event'+e,names(8));
 const results=await Promise.all(Array.from({length:6},(_,e)=>w.cancel('event'+e)));await w.settle();
 assert.ok(results.every(r=>r.success));
 assert.deepEqual(told(w),Array.from({length:6},(_,e)=>names(8).map(s=>s+'@event'+e)).flat().sort());
 assert.ok(w.data.Event.every(e=>e.status==='cancelled'));
});
test('a double approval of the same event does not repeat messages',async()=>{
 const w=world(10);w.assign('es0','event0',names(10));
 await Promise.all([w.cancel('event0'),w.cancel('event0').catch(()=>null)]);await w.settle();
 assert.equal(w.data.WhatsAppOutbox.length,10);
});
test('30 assignments on 30 services removed at once: 30 messages, no missing-notice alert',async()=>{
 const w=world(30);
 names(30).forEach((s,i)=>w.assign('es'+i,'event0',[s]));
 await Promise.all(names(30).map((_,i)=>w.entities.EventService.update('es'+i,{supplier_ids:'[]',supplier_statuses:'{}'})));
 const r=await w.settle();
 assert.ok(r.every(x=>x.success));assert.equal(new Set(told(w)).size,30);assert.equal(w.data.WhatsAppOutbox.length,30);
 assert.equal(w.data.InAppNotification.length,0);
});

async function assignmentQueue(client){
 const out=await esbuild.build({entryPoints:['src/lib/assignmentWriteQueue.js'],bundle:true,write:false,format:'cjs',plugins:[{name:'sdk',setup(b){
  b.onResolve({filter:/^@\/api\/base44Client$/},()=>({path:'sdk',namespace:'stub'}));
  b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export const base44=globalThis.__client;'}));
 }}]});
 const module={exports:{}};
 vm.runInNewContext(out.outputFiles[0].text,{module,exports:module.exports,__client:client,Date});
 return module.exports.changeAssignment;
}
const remove=id=>row=>({supplier_ids:JSON.stringify(JSON.parse(row.supplier_ids).filter(x=>x!==id)),
 supplier_statuses:JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(row.supplier_statuses)).filter(([x])=>x!==id)))});
test('20 suppliers of ONE service removed without waiting: all stay removed and each is told once',async()=>{
 const w=world(20);w.assign('es0','event0',names(20));
 const change=await assignmentQueue({entities:w.entities});
 await Promise.all(names(20).map(id=>change('es0',remove(id))));
 const r=await w.settle();
 assert.equal(w.data.EventService[0].supplier_ids,'[]');
 assert.ok(r.every(x=>x.success));assert.deepEqual(told(w),names(20).map(s=>s+'@event0').sort());
});
test('one failed change is reported and does not block the next one on the same service',async()=>{
 const w=world(3);w.assign('es0','event0',names(3));
 const change=await assignmentQueue({entities:w.entities});
 const results=await Promise.allSettled([change('es0',()=>{throw new Error('x');}),change('es0',()=>null),change('es0',remove('sup1'))]);
 assert.deepEqual(results.map(r=>r.status),['rejected','fulfilled','fulfilled']);
 await w.settle();assert.deepEqual(told(w),['sup1@event0']);
});
test('the event page changes assignments only through the queue',()=>{
 const page=fs.readFileSync('src/pages/EventDetails.jsx','utf8');
 for(const [from,to] of [['const updateSupplierStatus','const handleRemoveSupplier'],['const handleRemoveSupplier','const handleUpdateSupplierNote']]){
  const body=page.slice(page.indexOf(from),page.indexOf(to));
  assert.match(body,/changeAssignment\(/);assert.doesNotMatch(body,/EventService\.update\(/);
 }
});
