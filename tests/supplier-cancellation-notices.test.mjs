import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import esbuild from 'esbuild';

// Real handlers and real shared rules, with an in-memory database. Only the SDK,
// the message queue entry and Push are replaced. Nothing is ever sent.
async function bundle(entry){
 const stubs={'whatsappSend.ts':'export const sendWhatsAppToChat=(...a)=>globalThis.__send(...a);export const sendWhatsAppText=sendWhatsAppToChat;export const toChatId=p=>p?"972"+String(p).slice(1)+"@c.us":"";',
  'notificationCore.ts':'export const createNotificationCore=async()=>({ok:true});',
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

const template={id:'t1',type:'CANCEL_SUPPLIER',trigger_type:'supplier_assignment_delete',entity_name:'EventService',is_active:true,
 allowed_channels:['whatsapp'],target_audiences:['supplier'],whatsapp_body_template:'היי {{supplier_name}}, שיבוצך לאירוע בתאריך {{event_date}} בוטל.'};
const matches=(row,query)=>Object.entries(query).every(([k,v])=>v&&typeof v==='object'?v.$in.includes(row[k]):row[k]===v);
function world({role='admin',failFor=''}={}){
 const data={Event:[{id:'ev1',event_date:'2099-01-01',status:'confirmed',updated_date:'2098-01-01T00:00:00.000000'}],EventService:[],
  Supplier:['sup-a','sup-b','sup-c'].map((id,i)=>({id,supplier_name:'Name '+id,phone:'050111111'+i})),
  Service:[{id:'svc1',service_name:'Band'}],NotificationTemplate:[template],WhatsAppOutbox:[],Payment:[],InAppNotification:[],
  User:[{id:'owner',role:'admin',email:'natib8000@gmail.com'}],PendingPushNotification:[]};
 const sent=[],log=[];let clock=Date.parse('2098-06-01T00:00:00Z');
 const stamp=()=>new Date(clock+=1000).toISOString().slice(0,-1)+'000';
 const entities=Object.fromEntries(Object.entries(data).map(([name,rows])=>[name,{
  get:async id=>rows.find(r=>r.id===id)||null,
  filter:async(q={},_s,limit=1000,skip=0)=>rows.filter(r=>matches(r,q)).reverse().slice(skip,skip+limit).map(r=>({...r})),
  list:async()=>rows,
  create:async d=>{const r={id:name+rows.length,created_date:stamp(),...d};rows.push(r);return r;},
  update:async(id,p)=>{log.push(name+':'+(p.status||'clear'));return Object.assign(rows.find(r=>r.id===id),p,{updated_date:stamp()});},
  updateMany:async()=>({updated:1})
 }]));
 const client={auth:{me:async()=>({id:'owner',role})},entities,asServiceRole:{entities}};
 const state={failFor};
 const send=async(chat,text,_c,ctx)=>{
  if(ctx.supplierId===state.failFor)throw new Error('queue down');
  if(!data.WhatsAppOutbox.some(j=>j.idempotency_key===ctx.idempotencyKey)){
   sent.push({chat,text,...ctx});log.push('send:'+ctx.supplierId);
   await entities.WhatsAppOutbox.create({source_type:ctx.sourceType,source_id:ctx.sourceId,event_service_id:ctx.eventServiceId,
    supplier_id:ctx.supplierId,idempotency_key:ctx.idempotencyKey,status:'queued'});
  }
  return {success:true,queued:true,status:'queued',jobId:'job'};
 };
 const run=async(code,body)=>{
  let handler;
  const context={module:{exports:{}},exports:{},Deno:{serve:f=>handler=f,env:{get:()=>''}},Response:{json:(b,o={})=>({body:b,status:o.status||200})},
   console:{log(){},warn(){},error(){}},crypto,TextEncoder,Date,Intl,URL,URLSearchParams,setTimeout,clearTimeout,__client:client,__send:send};
  vm.runInNewContext(code,context);
  return JSON.parse(JSON.stringify(await handler({method:'POST',json:async()=>body})));
 };
 const row=(id,statuses,extra={})=>{const r={id,event_id:'ev1',service_id:'svc1',supplier_ids:JSON.stringify(Object.keys(statuses)),
  supplier_statuses:JSON.stringify(statuses),supplier_notes:'{}',updated_date:'2098-01-01T00:00:00.000000',...extra};data.EventService.push(r);return r;};
 const change=(oldRow,patch)=>run(handlerCode,{event:{type:'update',entity_name:'EventService',entity_id:oldRow.id},
  old_data:oldRow,data:{...oldRow,...patch,updated_date:'2098-09-09T00:00:00.000000'}});
 return {data,sent,log,state,row,change,cancel:body=>run(statusCode,{eventId:'ev1',requestedStatus:'cancelled',...body}),mutate:body=>run(statusCode,body)};
}
const ids=x=>x.sent.map(s=>s.supplierId).sort();
const none={supplier_ids:'[]',supplier_statuses:'{}'};

test('removing confirmed and pending suppliers notifies each one; a declined supplier is left alone',async()=>{
 const w=world();
 const r=await w.change(w.row('es1',{'sup-a':'confirmed','sup-b':'pending','sup-c':'rejected'}),none);
 assert.equal(r.body.success,true);assert.deepEqual(ids(w),['sup-a','sup-b']);
});
test('one failed supplier does not stop the others and the manager is alerted',async()=>{
 const w=world({failFor:'sup-a'});
 const r=await w.change(w.row('es1',{'sup-a':'confirmed','sup-b':'confirmed'}),none);
 assert.equal(r.body.success,false);assert.deepEqual(ids(w),['sup-b']);
 assert.equal(w.data.InAppNotification[0].related_supplier_id,'sup-a');
});
test('a supplier without a phone raises an alert instead of a silent skip',async()=>{
 const w=world();w.data.Supplier[0].phone='';
 await w.change(w.row('es1',{'sup-a':'confirmed'}),none);
 assert.equal(w.sent.length,0);assert.equal(w.data.InAppNotification.length,1);
});
test('a manager rejecting a confirmed supplier notifies; pending rejection and supplier decline do not',async()=>{
 for(const [before,declined,expected] of [['confirmed',null,1],['pending',null,0],
  ['confirmed',JSON.stringify([{supplier_id:'sup-a',declined_by_supplier:true}]),0]]){
  const w=world();
  await w.change(w.row('es1',{'sup-a':before}),{supplier_statuses:'{"sup-a":"rejected"}',declined_suppliers:declined});
  assert.equal(w.sent.length,expected,before);
 }
});
test('making a service external notifies its suppliers; external services stay silent',async()=>{
 const w=world();
 await w.change(w.row('es1',{'sup-a':'confirmed'}),{...none,is_external:true});
 assert.deepEqual(ids(w),['sup-a']);
 await w.change(w.row('es2',{'sup-b':'confirmed'},{is_external:true}),{...none,is_external:true});
 assert.equal(w.sent.length,1);
});
test('unconfirmed suppliers of a past event are not messaged',async()=>{
 const w=world();w.data.Event[0].event_date='2020-01-01';
 await w.change(w.row('es1',{'sup-a':'pending'}),none);
 assert.equal(w.sent.length,0);
});
test('cancelling an event changes nothing until the exact supplier list is approved',async()=>{
 const w=world();w.row('es1',{'sup-a':'confirmed','sup-b':'pending','sup-c':'rejected'});
 for(const approvedSupplierIds of [undefined,['sup-a']]){
  const r=await w.cancel({approvedSupplierIds});
  assert.equal(r.body.code,'SUPPLIER_CANCELLATION_APPROVAL_REQUIRED');
  assert.deepEqual(r.body.suppliers.map(s=>[s.id,s.approved]),[['sup-a',true],['sup-b',false]]);
 }
 assert.deepEqual(w.log,[]);
});
test('approval queues every notice, then clears, then cancels, and the row trigger sends no duplicate',async()=>{
 const w=world();const before={...w.row('es1',{'sup-a':'confirmed','sup-b':'pending'})};
 const r=await w.cancel({approvedSupplierIds:['sup-b','sup-a']});
 assert.deepEqual(r.body.supplierNotices,{queued:2,notNotified:[]});
 assert.deepEqual(w.log,['send:sup-a','send:sup-b','EventService:clear','Event:cancelled']);
 assert.match(w.sent[0].text,/Name sup-a.*01\/01\/2099/);
 await w.change(before,none);
 assert.equal(w.sent.length,2);
});
test('a queue failure leaves the event and assignments intact; retry sends only what is missing',async()=>{
 const w=world({failFor:'sup-b'});w.row('es1',{'sup-a':'confirmed','sup-b':'confirmed'});
 const approvedSupplierIds=['sup-a','sup-b'];
 const r=await w.cancel({approvedSupplierIds});
 assert.equal(r.body.code,'SUPPLIER_CANCELLATION_NOT_QUEUED');assert.deepEqual(w.log,['send:sup-a']);
 w.state.failFor='';
 assert.equal((await w.cancel({approvedSupplierIds})).body.success,true);
 assert.deepEqual(ids(w),['sup-a','sup-b']);
});
test('an unreachable supplier is named to the manager without blocking the cancellation',async()=>{
 const w=world();w.data.Supplier[0].phone='';w.row('es1',{'sup-a':'confirmed'});
 const r=await w.cancel({approvedSupplierIds:['sup-a']});
 assert.deepEqual(r.body.supplierNotices,{queued:0,notNotified:['Name sup-a']});assert.equal(w.data.Event[0].status,'cancelled');
});
test('reassigning and cancelling again sends a new message',async()=>{
 const w=world();const row=w.row('es1',{'sup-a':'confirmed'});
 await w.cancel({approvedSupplierIds:['sup-a']});
 w.data.Event[0].status='confirmed';
 Object.assign(row,{supplier_ids:'["sup-a"]',supplier_statuses:'{"sup-a":"confirmed"}',updated_date:'2098-12-01T00:00:00.000000'});
 await w.cancel({approvedSupplierIds:['sup-a']});
 assert.equal(w.sent.length,2);
});
test('agent mutation needs the same approval; no suppliers cancels directly; non-admin is refused',async()=>{
 const w=world();const row=w.row('es1',{'sup-a':'confirmed'});
 const mutation={entity:'Event',operation:'update',id:'ev1',data:{status:'cancelled'}};
 assert.equal((await w.mutate({mutation})).body.code,'SUPPLIER_CANCELLATION_APPROVAL_REQUIRED');
 assert.equal(w.data.Event[0].status,'confirmed');
 Object.assign(row,none);
 assert.equal((await w.cancel({})).body.success,true);assert.equal(w.sent.length,0);
 assert.equal((await world({role:'user'}).cancel({})).status,403);
});
test('every service deletion releases its suppliers first and both cancel screens share one approval',()=>{
 const details=fs.readFileSync('src/pages/EventDetails.jsx','utf8'),form=fs.readFileSync('src/components/events/EventForm.jsx','utf8');
 assert.equal(details.match(/EventService\.delete\(/g).length,1); // whole-event deletion only
 assert.doesNotMatch(form,/EventService\.delete\(/);
 for(const source of [details,form])assert.match(source,/useEventCancellation\(\)/);
});
