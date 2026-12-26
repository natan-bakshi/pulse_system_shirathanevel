import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {enqueueWhatsApp} from '../base44/shared/whatsappOutbox.ts';
import {enqueueAssignmentTransitionWhatsApp} from '../base44/shared/assignmentTransitionWhatsApp.ts';
import {sendClientMessage} from '../base44/shared/clientBillingMessages.ts';
import {drainWhatsAppOutbox} from '../base44/shared/whatsappQueueWorker.ts';
import {quoteFormatProbe} from '../base44/shared/quoteFormatProbe.ts';
import {sendWhatsAppTransport} from '../base44/shared/whatsappSend.ts';

const account='9903183013',chat='972501234567@c.us',group='120363000000000000@g.us';
const supplier='supplier-123456',serviceId='service-123456',receipt='3EB0AABBCC9988776655';
const origin={id:'outbox-1',source_type:'assignment_new',status:'accepted',provider:'green',
 supplier_id:supplier,event_service_id:serviceId,chat_id:chat,sender_account_id:account,
 provider_message_id:receipt};
const journal={type:'outgoing',sendByApi:true,chatId:chat,idMessage:receipt,statusMessage:'read'};
const reminder={id:'job-1',source_type:'scheduled_fanout',message_type:'text',message_text:'תזכורת',
 chat_id:chat,supplier_id:supplier,quote_event_service_ids:[serviceId],status:'queued'};

// Runs the real transport against a fake Green API, outside holy days.
async function send({job=reminder,rows=[origin],entry=journal,provider='green'}={}){
 const {Deno:oldDeno,fetch:oldFetch,Date:OldDate}=globalThis;
 const calls=[],queries=[];
 try{
  globalThis.Date=class extends OldDate{
   constructor(...a){super(...(a.length?a:['2026-12-22T10:00:00Z']));}
   static now(){return OldDate.parse('2026-12-22T10:00:00Z');}
  };
  globalThis.Deno={env:{get:name=>({GREEN_API_INSTANCE_ID:account,GREEN_API_TOKEN:'mock'})[name]??''}};
  globalThis.fetch=async(url,options)=>{
   const method=String(url).split('/').at(-2);
   calls.push({method,body:JSON.parse(options.body)});
   if(method==='getMessage'){if(entry instanceof Error)throw entry;return Response.json(entry);}
   return Response.json({idMessage:'3EB0SENTNEW123456789'});
  };
  const client={asServiceRole:{entities:{WhatsAppOutbox:{filter:async(q,sort,limit)=>{
   queries.push({q,sort,limit});if(rows instanceof Error)throw rows;return rows;
  }}}}};
  await sendWhatsAppTransport(job,provider,client);
  return {calls,queries,sent:calls.filter(c=>c.method==='sendMessage')};
 }finally{Object.assign(globalThis,{Deno:oldDeno,fetch:oldFetch,Date:OldDate});}
}
test('event reminder and cancellation quote the newest assignment message of the same supplier',async()=>{
 for(const source_type of ['scheduled_fanout','assignment_cancel','assignment','arrival_time_change']){
  const r=await send({job:{...reminder,source_type}});
  assert.deepEqual(r.queries,[{q:{source_type:'assignment_new',supplier_id:supplier,
   event_service_id:{$in:[serviceId]}},sort:'-created_date',limit:1}]);
  assert.deepEqual(r.sent.map(c=>c.body),[{chatId:chat,message:'תזכורת',quotedMessageId:receipt}]);
 }
});
test('a supplier group quotes only the message sent to that same group',async()=>{
 const job={...reminder,chat_id:group};
 const same=await send({job,rows:[{...origin,chat_id:group,sender_account_id:''}],entry:{...journal,chatId:group}});
 assert.equal(same.sent[0].body.quotedMessageId,receipt);
 const other=await send({job});
 assert.deepEqual(other.sent.map(c=>c.body),[{chatId:group,message:'תזכורת'}]);
 assert.equal(other.calls.length,1);
});
test('any doubt sends the same text exactly once without a quote',async()=>{
 const doubts=[
  {rows:[]},{rows:Error('db')},
  ...[{status:'unknown'},{status:'cancelled'},{provider:'wasender'},{sender_account_id:'9903183014'},
   {supplier_id:'supplier-other'},{event_service_id:'service-other'},{chat_id:'972509999999@c.us'},
   {provider_message_id:''}].map(x=>({rows:[{...origin,...x}]})),
  {entry:Error('timeout')},{entry:null},
  ...[{type:'incoming'},{sendByApi:false},{chatId:'972509999999@c.us'},{idMessage:'another-message'},
   {statusMessage:'sent'},{statusMessage:'failed'},{isDeleted:true},{deletedMessageId:'x'}]
   .map(x=>({entry:{...journal,...x}}))
 ];
 for(const doubt of doubts){
  const r=await send(doubt);
  assert.deepEqual(r.sent.map(c=>c.body),[{chatId:chat,message:'תזכורת'}],JSON.stringify(doubt));
 }
});
test('a business key quotes the newest matching message, also for a client without a supplier',async()=>{
 const {quote_event_service_ids:_a,supplier_id:_b,...base}=reminder;
 const keys=['agreement-1:signed_copy','agreement-1:invitation:2'];
 const job={...base,source_type:'agreement',quote_message_keys:keys};
 const row={...origin,source_type:'agreement',supplier_id:'',event_service_id:'',idempotency_key:keys[0]};
 const r=await send({job,rows:[row]});
 assert.deepEqual(r.queries,[{q:{idempotency_key:{$in:keys}},sort:'-created_date',limit:1}]);
 assert.equal(r.sent[0].body.quotedMessageId,receipt);
 for(const bad of [{idempotency_key:'other-agreement:signed_copy'},{chat_id:'972509999999@c.us'},{status:'unknown'}])
  assert.deepEqual((await send({job,rows:[{...row,...bad}]})).sent.map(c=>c.body),[{chatId:chat,message:'תזכורת'}]);
});
test('messages without the stamp make no extra read',async()=>{
 const {quote_event_service_ids:_,...plain}=reminder;
 const r=await send({job:plain});
 assert.equal(r.queries.length,0);
 assert.deepEqual(r.calls.map(c=>c.method),['sendMessage']);
});
async function enqueued(run,provider='green'){
 const created=[];
 const control={id:'c',control_key:'global',enabled:true,enqueue_owner:'',enqueue_until:''};
 const client={asServiceRole:{entities:{
  WhatsAppQueueControl:{filter:async()=>[control],updateMany:async()=>({updated:1})},
  AppSettings:{filter:async()=>[{setting_key:'whatsapp_provider',setting_value:provider}],list:async()=>[]},
  WhatsAppOutbox:{filter:async()=>[],create:async row=>{created.push(row);return {id:'new-job',...row};}}
 }}};
 await run(client);
 return created[0];
}
test('the queue stores only valid ids, only for text',async()=>{
 const base={chatId:chat,messageText:'x',context:{quoteServiceIds:[serviceId,serviceId,'bad id',7]}};
 assert.deepEqual((await enqueued(c=>enqueueWhatsApp(c,{...base,messageType:'text'}))).quote_event_service_ids,[serviceId]);
 assert.equal('quote_event_service_ids' in await enqueued(c=>enqueueWhatsApp(c,{...base,messageType:'document'})),false);
 assert.equal('quote_event_service_ids' in await enqueued(c=>enqueueWhatsApp(c,{...base,messageType:'text',context:{}})),false);
});
test('a payment receipt is stamped with its own payment link message',async()=>{
 const row=await enqueued(c=>sendClientMessage(c,{phone:'0501234567',email:'',subject:'',body:'x',businessName:'',
  idempotencyKey:'payment-receipt:p1',quoteMessageKeys:['payment-link:p1',7]}));
 assert.deepEqual(row.quote_message_keys,['payment-link:p1']);
});
// Runs the real queue worker over one stored event update.
async function drain(service,patch={}){
 const {Deno:oldDeno,fetch:oldFetch,Date:OldDate}=globalThis;
 const calls=[],fixed=OldDate.parse('2026-12-22T10:00:00Z');
 const same=(a,b)=>(a||'')===(b||'');
 const hit=(row,q)=>Object.entries(q).every(([k,v])=>v&&typeof v==='object'
  ?(v.$in?v.$in.includes(row[k]):true):same(row[k],v));
 const job={...reminder,source_type:'event_update',source_id:'event-1',event_service_id:serviceId,
  requested_provider:'green',attempt_count:0,available_at:'2026-12-22T09:00:00Z',
  created_date:'2026-12-22T09:00:00Z',...patch};
 const control={id:'c1',control_key:'global',enabled:true,paused:false,green_interval_ms:3000};
 const store=rows=>({
  get:async id=>structuredClone(rows.find(r=>r.id===id)),
  filter:async q=>structuredClone(rows.filter(r=>hit(r,q))),
  updateMany:async(q,u)=>{const found=rows.filter(r=>hit(r,q));
   for(const r of found)Object.assign(r,u.$set);return {updated:found.length};},
  update:async(id,u)=>Object.assign(rows.find(r=>r.id===id),u)
 });
 try{
  globalThis.Date=class extends OldDate{
   constructor(...a){super(...(a.length?a:[fixed]));}
   static now(){return fixed;}
  };
  globalThis.Deno={env:{get:name=>({GREEN_API_INSTANCE_ID:account,GREEN_API_TOKEN:'mock'})[name]??''}};
  globalThis.fetch=async(url,options)=>{
   const method=String(url).split('/').at(-2);calls.push({method,body:JSON.parse(options.body)});
   return Response.json(method==='getMessage'?journal:{idMessage:'3EB0SENTNEW123456789'});
  };
  const client={asServiceRole:{entities:{WhatsAppOutbox:store([job,origin]),
   WhatsAppQueueControl:store([control]),EventService:store([service])}}};
  await drainWhatsAppOutbox(client,{initialControl:{...control}});
  return {job,calls};
 }finally{Object.assign(globalThis,{Deno:oldDeno,fetch:oldFetch,Date:OldDate});}
}
const assigned={id:serviceId,event_id:'event-1',is_external:false,supplier_ids:JSON.stringify([supplier])};
test('an event update goes out once as text that quotes the assignment, without a button',async()=>{
 const {job,calls}=await drain(assigned);
 assert.deepEqual(calls.map(c=>c.method),['getMessage','sendMessage']);
 assert.equal(calls[1].body.quotedMessageId,receipt);
 assert.equal(job.status,'accepted');
});
test('an event update never reaches a removed supplier, and old unstamped jobs still need their button',async()=>{
 const removed=await drain({...assigned,supplier_ids:'[]'});
 assert.deepEqual([removed.job.status,removed.calls.length],['failed',0]);
 const old=await drain(assigned,{quote_event_service_ids:[]});
 assert.deepEqual([old.job.status,old.calls.length],['failed',0]);
});
test('the temporary format probe reaches only the owner phone and always carries the quote',async()=>{
 const base={client:{asServiceRole:{entities:{User:{filter:async()=>[{role:'admin',phone:'0501234567'}]},
  WhatsAppOutbox:{filter:async()=>[{...origin,idempotency_key:'origin-key-1'}]}}}},
  provider:'green',chatId:chat,text:'x',senderAccountId:account,
  toChatId:()=>chat,getGreenMessage:async()=>journal};
 const job=source_id=>({...reminder,source_id,quote_message_keys:['origin-key-1']});
 for(const [id,method] of [['reply_buttons','sendInteractiveButtonsReply'],['mixed_buttons','sendInteractiveButtons'],['poll','sendPoll']]){
  const r=await quoteFormatProbe({...base,job:job(id)});
  assert.deepEqual([r.method,r.body.quotedMessageId,r.body.chatId],[method,receipt,chat]);
 }
 assert.equal(await quoteFormatProbe({...base,job:job('poll'),toChatId:()=>'972509999999@c.us'}),null);
 assert.equal(await quoteFormatProbe({...base,job:job('poll'),getGreenMessage:async()=>null}),null);
});
test('change notices keep their signed buttons and are not stamped, cancellations are',async()=>{
 const identity={eventId:'event-1',eventServiceId:serviceId,supplierId:supplier,templateId:'template-1'};
 const go=(kind,source)=>enqueued(c=>enqueueAssignmentTransitionWhatsApp(c,'0501234567','x',{...identity,kind},source));
 assert.deepEqual((await go('arrival_cancel','arrival_time_change')).quote_event_service_ids,[serviceId]);
 assert.equal('quote_event_service_ids' in await go('arrival_notify','arrival_time_change'),false);
});
test('every reminder and cancellation producer passes the assignment ids',()=>{
 const read=p=>fs.readFileSync(new URL('../base44/'+p,import.meta.url),'utf8');
 for(const p of ['functions/processScheduledPushNotifications/entry.ts','functions/cancelAssignmentsAfterDateChange/entry.ts',
  'functions/handleEntityEvents/entry.ts','shared/eventCancellation.ts'])assert.match(read(p),/quoteServiceIds/,p);
 for(const p of ['shared/whatsappButtonFeedback.ts','shared/agreementLifecycle.ts','shared/hostedPaymentInvoice.ts',
  'functions/invoice4uClearingCallback/entry.ts'])assert.match(read(p),/quoteMessageKeys/,p);
 assert.match(read('entities/WhatsAppOutbox.jsonc'),/"quote_message_keys"/);
 assert.match(read('entities/WhatsAppOutbox.jsonc'),/"quote_event_service_ids"/);
});
