import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {createSignedWhatsAppAction} from '../base44/shared/whatsappSignedAction.ts';
import {processVerifiedWhatsAppAssignmentResponse} from '../base44/shared/whatsappInboundCoordinator.ts';
import {registerVerifiedInboundReceipt} from '../base44/shared/whatsappInboundInbox.ts';

const signingSecret='internal-inbound-test-signing-key-very-long-123';
const webhookSecret='green-webhook-secret-for-unit-tests-very-long';
const instance='9903183013';
const fresh=()=>Date.now();
async function signedEvent(action='assignment_approve',providerEventId='incoming-green-123',revision='r2'){
 const now=fresh();
 const actionToken=await createSignedWhatsAppAction({
  binding:{companyId:'shirat_hanevel',eventServiceId:'service-abc',
   supplierId:'supplier-abc',revision,outboxJobId:'outbox-abc',
   provider:'green',senderAccountId:instance,action,
   expiresAt:new Date(now+60*60*1000).toISOString()},
  secret:signingSecret,nonce:'nonce-123456789abcdef',issuedAt:now
 },webcrypto.subtle);
 return {provider:'green',headers:{Authorization:'Bearer '+webhookSecret},
  webhookSecret,actionToken,actionSigningSecret:signingSecret,
  senderAccountId:instance,expectedSenderAccountId:instance,
  senderChatId:'972501234567@c.us',providerEventId,
  originalProviderMessageId:'3EB0STANZAMESSAGEID',now:now+1000,subtle:webcrypto.subtle};
}
function fixture(){
 const now=new Date().toISOString();
 const records=[],adminAlerts=[],stats={reads:0,creates:0,supplierWrites:0,recalc:0};
 const job={id:'outbox-abc',source_type:'assignment_new',status:'accepted',
  provider:'green',provider_message_id:'3EB0STANZAMESSAGEID',
  sender_account_id:instance,assignment_revision:'r2',
  event_service_id:'service-abc',supplier_id:'supplier-abc',
  chat_id:'972501234567@c.us'};
 const supplier={id:'supplier-abc',phone:'0501234567',is_active:true};
 const service={id:'service-abc',event_id:'event-abc',is_external:false,
  supplier_ids:'["supplier-abc"]',supplier_statuses:'{"supplier-abc":"pending"}',
  declined_suppliers:'[]',assignment_intent_mode:'durable_v1',
  assignment_notification_intents:JSON.stringify([{
   key:'assignment:service-abc:supplier-abc:r2:SUPPLIER_NEW_ASSIGNMENT',
   supplier_id:'supplier-abc',revision:2,state:'accepted'
  }])};
 const control={id:'queue-control',control_key:'global',
  inbound_guard_key:'',inbound_create_owner:'',inbound_create_until:'',
  lease_owner:'existing-whatsapp-worker',enqueue_owner:'',
  enabled:true,paused:false};
 let supplierFail='none',recalcFail=false,receiptFail=false,raceChange=null;
 const eq=(row,q)=>Object.entries(q||{}).every(([k,v])=>(row[k]??null)===(v??null));
 const db={
  WhatsAppOutbox:{get:async()=>{stats.reads++;return {...job};}},
  Supplier:{get:async()=>{stats.reads++;return {...supplier};}},
  EventService:{
   get:async()=>{
    stats.reads++;
    if(raceChange){const fn=raceChange;raceChange=null;fn(service);}
    return structuredClone(service);
   },
   updateMany:async(query,change)=>{
    if(!eq(service,query))return {updated:0};
    if(supplierFail==='before')throw Error('simulated prewrite failure');
    Object.assign(service,change.$set);stats.supplierWrites++;
    if(supplierFail==='after')throw Error('response lost after committed supplier CAS');
    return {updated:1};
   }
  },
  WhatsAppQueueControl:{
   filter:async(q)=>eq(control,q)?[control]:[],
   updateMany:async(q,change)=>{
    if(!eq(control,q))return {updated:0};
    Object.assign(control,change.$set);return {updated:1};
   }
  },
  WhatsAppInboundReceipt:{
   filter:async(q)=>records.filter(row=>eq(row,q)),
   get:async(id)=>records.find(row=>row.id===id)||null,
   create:async(fields)=>{const result={...fields,id:'receipt-'+(records.length+1)};records.push(result);stats.creates++;return {...result};},
   updateMany:async(q,change)=>{
    if(receiptFail&&change.$set.completed_at)throw Error('receipt finalization timeout');
    const matches=records.filter(row=>eq(row,q));
    for(const row of matches)Object.assign(row,change.$set);
    return {updated:matches.length};
   }
  }
 };
 const client={asServiceRole:{entities:db}};
 return {client,stats,job,supplier,service,control,records,adminAlerts,
  notifySupplierRejection:async(_client,identity,options)=>{
   adminAlerts.push({identity,options});
   return {enabled:true,targeted:2,inAppCreated:2,whatsappQueued:2,failures:0};
  },
  race:fn=>raceChange=fn,
  failure:mode=>supplierFail=mode,
  recalcError:flag=>recalcFail=flag,
  receiptError:flag=>receiptFail=flag,
  recalculateEventStatus:async(eventId)=>{
   stats.recalc++;assert.equal(eventId,'event-abc');
   if(recalcFail)throw Error('event status recalculation timed out');
  }
 };
}
function call(f,providerEvent,patch={}){
 return processVerifiedWhatsAppAssignmentResponse({
  providerEvent,client:f.client,trustedRolloutEnabled:true,
  providerCapabilityVerified:true,claimOwner:'test-worker-owner-123',
  recalculateEventStatus:f.recalculateEventStatus,
  notifySupplierRejection:f.notifySupplierRejection,...patch
 });
}
test('unapproved rollout/capability fails with ZERO entity reads or writes',async()=>{
 const event=await signedEvent();
 for(const patch of [{trustedRolloutEnabled:false},{providerCapabilityVerified:false}]){
  const f=fixture(),result=await call(f,event,patch);
  assert.equal(result.status,'refused');
  assert.equal(result.reason,'rollout_disabled');
  assert.equal(f.stats.reads,0);
  assert.equal(f.stats.supplierWrites,0);
  assert.equal(f.stats.creates,0);
 }
});
test('invalid authentication or mismatched provider account cannot register or mutate',async()=>{
 const event=await signedEvent();
 for(const patch of [
  {headers:{Authorization:'Bearer invalid'}},
  {senderAccountId:'different-account'},
  {actionSigningSecret:'wrong-signing-secret-but-at-least-32bytes'},
  {providerEventId:''}
 ]){
  const f=fixture(),result=await call(f,{...event,...patch});
  assert.equal(result.status,'refused');
  assert.equal(f.stats.reads,0);
  assert.equal(f.stats.creates,0);
  assert.equal(f.stats.supplierWrites,0);
 }
});
test('verified approve applies ONE status CAS then recalculates and closes receipt; retry does not mutate',async()=>{
 const f=fixture(),event=await signedEvent();
 const first=await call(f,event);
 assert.equal(first.status,'applied');
 assert.equal(first.reason,'applied');
 assert.equal(first.providerCalls,0);
 assert.equal(first.supplierWritesAuthorized,true);
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.stats.recalc,1);
 assert.equal(f.records[0].state,'applied');
 assert.equal(JSON.parse(f.service.supplier_statuses)['supplier-abc'],'confirmed');
 const second=await call(f,event);
 assert.equal(second.status,'duplicate','durably finalized original must safely recognize Green redelivery');
 assert.equal(second.reason,'provider_event_already_finalized');
 assert.equal(second.terminalReceiptVerified,true);
 assert.equal(second.receiptState,'applied');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.stats.creates,1);
 assert.equal(f.control.lease_owner,'existing-whatsapp-worker');
});
test('duplicate provider webhook while receipt is still pending or processing is held, NEVER ACK-confirmed',async()=>{
 for(const state of ['pending','processing','needs_review']){
  const f=fixture(),event=await signedEvent();
  const received={
   provider:'green',senderAccountId:instance,providerEventId:event.providerEventId,
   providerMessageId:event.originalProviderMessageId,companyId:'shirat_hanevel',
   eventServiceId:'service-abc',supplierId:'supplier-abc',revision:'r2',
   outboxJobId:'outbox-abc',action:'assignment_approve'
  };
  await registerVerifiedInboundReceipt(f.client,received);
  f.records[0].state=state;
  const reply=await call(f,event);
  assert.equal(reply.status,'held',state);
  assert.equal(reply.reason,'existing_receipt_not_finalized',state);
  assert.equal(reply.terminalReceiptVerified,undefined);
  assert.equal(f.stats.supplierWrites,0,state);
  assert.equal(f.stats.creates,1,state);
  assert.equal(f.stats.recalc,0,state);
  assert.equal(f.records[0].state,state);
 }
});
test('verified duplicate remains recognizable after reassigning supplier to a newer revision, without replay',async()=>{
 const f=fixture(),event=await signedEvent();
 assert.equal((await call(f,event)).status,'applied');
 f.service.assignment_notification_intents=JSON.stringify([
  ...JSON.parse(f.service.assignment_notification_intents),{
   key:'assignment:service-abc:supplier-abc:r3:SUPPLIER_NEW_ASSIGNMENT',
   supplier_id:'supplier-abc',revision:3,state:'accepted'
  }
 ]);
 f.service.supplier_statuses='{"supplier-abc":"pending"}';
 const duplicate=await call(f,event);
 assert.equal(duplicate.status,'duplicate');
 assert.equal(duplicate.terminalReceiptVerified,true);
 assert.equal(duplicate.receiptState,'applied');
 assert.equal(f.stats.creates,1);
 assert.equal(f.stats.supplierWrites,1);
});
test('a verified OLD revision pressed after reassignment receives terminal rejection without altering new pending assignment',async()=>{
 const f=fixture();
 f.service.assignment_notification_intents=JSON.stringify([
  ...JSON.parse(f.service.assignment_notification_intents),{
   key:'assignment:service-abc:supplier-abc:r3:SUPPLIER_NEW_ASSIGNMENT',
   supplier_id:'supplier-abc',revision:3,state:'accepted'
  }
 ]);
 const old=await signedEvent('assignment_reject','old-revision-click');
 const response=await call(f,old);
 assert.equal(response.status,'rejected');
 assert.equal(response.reason,'business_conflict');
 assert.equal(response.supplierWritesAuthorized,false);
 assert.equal(f.stats.supplierWrites,0);
 assert.equal(f.records.length,1);
 assert.equal(f.records[0].state,'rejected');
 assert.equal(f.records[0].result_code,'business_conflict');
 assert.equal(JSON.parse(f.service.supplier_statuses)['supplier-abc'],'pending');
 const replay=await call(f,old);
 assert.equal(replay.status,'duplicate');
 assert.equal(replay.receiptState,'rejected');
 assert.equal(f.stats.supplierWrites,0);
 assert.equal(f.records.length,1);
});
test('reused provider event ID with different signed action is a conflict, not an ACK or transition',async()=>{
 const f=fixture(),one=await signedEvent('assignment_approve','same-provider-event');
 await registerVerifiedInboundReceipt(f.client,{
  provider:'green',senderAccountId:instance,providerEventId:one.providerEventId,
  providerMessageId:one.originalProviderMessageId,companyId:'shirat_hanevel',
  eventServiceId:'service-abc',supplierId:'supplier-abc',revision:'r2',
  outboxJobId:'outbox-abc',action:'assignment_approve'
 });
 const different=await signedEvent('assignment_reject','same-provider-event');
 const response=await call(f,different);
 assert.equal(response.status,'refused');
 assert.equal(response.reason,'receipt_registration_unverified');
 assert.equal(f.stats.creates,1);
 assert.equal(f.stats.supplierWrites,0);
});
test('receipt lookup outage after accepted supplier change does NOT turn replay into success',async()=>{
 const f=fixture(),event=await signedEvent();
 assert.equal((await call(f,event)).status,'applied');
 const before=f.stats.supplierWrites;
 f.client.asServiceRole.entities.WhatsAppInboundReceipt.filter=async()=>{
  throw Error('temporary read failure');
 };
 const again=await call(f,event);
 assert.equal(again.status,'held');
 assert.equal(again.reason,'existing_receipt_lookup_unverified');
 assert.equal(f.stats.supplierWrites,before);
});
test('a different signed Green event on an already approved revision gets its OWN rejected receipt, never another supplier CAS',async()=>{
 const f=fixture(),event=await signedEvent('assignment_approve','original-receipt');
 assert.equal((await call(f,event)).status,'applied');
 const different=await signedEvent('assignment_approve','another-provider-event');
 const response=await call(f,different);
 assert.equal(response.status,'rejected');
 assert.equal(response.reason,'business_conflict');
 assert.equal(response.supplierWritesAuthorized,false);
 assert.equal(f.stats.creates,2,'a distinct authenticated provider event gets its own receipt');
 assert.equal(f.records[0].state,'applied');
 assert.equal(f.records[1].state,'rejected');
 assert.equal(f.records[1].result_code,'business_conflict');
 assert.equal(f.stats.supplierWrites,1);
 const replay=await call(f,different);
 assert.equal(replay.status,'duplicate');
 assert.equal(replay.receiptState,'rejected');
 assert.equal(replay.resultCode,'business_conflict');
 assert.equal(f.stats.creates,2);
 assert.equal(f.stats.supplierWrites,1);
});
test('ambiguous late receipt finalization does NOT ACK or replay supplier mutation',async()=>{
 const f=fixture(),initial=await signedEvent('assignment_approve','first-green-event');
 assert.equal((await call(f,initial)).status,'applied');
 f.receiptError(true);
 const late=await signedEvent('assignment_reject','second-green-event');
 const result=await call(f,late);
 assert.equal(result.status,'needs_review');
 assert.equal(result.reason,'late_receipt_finalization_unverified');
 assert.equal(result.supplierWritesAuthorized,false);
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.records.length,2);
 assert.equal(f.records[1].state,'processing');
 const repeat=await call(f,late);
 assert.equal(repeat.status,'held');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.stats.creates,2);
});
test('competing dashboard rejection causes business-conflict terminal, not a WhatsApp overwrite',async()=>{
 const f=fixture(),event=await signedEvent();
 // Admission's get sees pending; supplier writer's later get sees confirmed.
 let gets=0;
 const originalGet=f.client.asServiceRole.entities.EventService.get;
 f.client.asServiceRole.entities.EventService.get=async()=>{
  gets++;
  if(gets===2)f.service.supplier_statuses='{"supplier-abc":"rejected"}';
  return originalGet();
 };
 const result=await call(f,event);
 assert.equal(result.status,'rejected');
 assert.equal(result.reason,'business_conflict');
 assert.equal(f.stats.supplierWrites,0);
 assert.equal(f.stats.recalc,0);
 assert.equal(f.records[0].state,'rejected');
 assert.equal(JSON.parse(f.service.supplier_statuses)['supplier-abc'],'rejected');
});
test('durable business-conflict receipt is recognized on redelivery even if business status later appears pending',async()=>{
 const f=fixture(),event=await signedEvent();
 let reads=0;
 const get=f.client.asServiceRole.entities.EventService.get;
 f.client.asServiceRole.entities.EventService.get=async()=>{
  reads++;
  if(reads===2)f.service.supplier_statuses='{"supplier-abc":"rejected"}';
  return get();
 };
 const one=await call(f,event);
 assert.equal(one.status,'rejected');
 assert.equal(one.reason,'business_conflict');
 assert.equal(f.records[0].state,'rejected');
 f.service.supplier_statuses='{"supplier-abc":"pending"}';
 const replay=await call(f,event);
 assert.equal(replay.status,'duplicate');
 assert.equal(replay.receiptState,'rejected');
 assert.equal(replay.resultCode,'business_conflict');
 assert.equal(replay.terminalReceiptVerified,true);
 assert.equal(f.stats.supplierWrites,0);
 assert.equal(f.stats.creates,1);
});
test('ambiguous committed supplier CAS gets NEEDS_REVIEW and is NEVER tried twice',async()=>{
 const f=fixture(),event=await signedEvent();
 f.failure('after');
 const result=await call(f,event);
 assert.equal(result.status,'needs_review');
 assert.equal(result.reason,'unknown_after_write');
 assert.equal(f.records[0].state,'needs_review');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.stats.recalc,0);
 const duplicate=await call(f,event);
 assert.equal(duplicate.status,'duplicate');
 assert.equal(duplicate.receiptState,'needs_review');
 assert.equal(duplicate.resultCode,'unknown_after_write');
 assert.equal(duplicate.terminalReceiptVerified,true);
 assert.equal(f.stats.supplierWrites,1);
});
test('failed event readiness after a committed supplier write is treated as unknown, not replay',async()=>{
 const f=fixture(),event=await signedEvent();
 f.recalcError(true);
 const result=await call(f,event);
 assert.equal(result.status,'needs_review');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.stats.recalc,1);
 assert.equal(f.records[0].state,'needs_review');
});
test('receipt finalization timeout leaves processing receipt for review with no supplier replay',async()=>{
 const f=fixture(),event=await signedEvent();
 f.receiptError(true);
 const result=await call(f,event);
 assert.equal(result.status,'needs_review');
 assert.equal(result.reason,'receipt_finalization_unverified');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.records[0].state,'processing');
 const replay=await call(f,event);
 assert.equal(replay.status,'held');
 assert.equal(replay.reason,'existing_receipt_not_finalized');
 assert.equal(f.stats.supplierWrites,1);
});
test('precommit supplier API failures remain conservatively needs_review; no automatic retry',async()=>{
 const f=fixture(),event=await signedEvent();
 f.failure('before');
 const outcome=await call(f,event);
 assert.equal(outcome.status,'needs_review');
 assert.equal(f.stats.supplierWrites,0);
 assert.equal(f.records[0].state,'needs_review');
});

test('real WhatsApp reject: one verified applied receipt alerts office once with same event and supplier',async()=>{
 const f=fixture(),click=await signedEvent('assignment_reject','green-decline-for-office');
 const result=await call(f,click);
 assert.equal(result.status,'applied');
 assert.equal(result.reason,'applied');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.records[0].state,'applied','notification follows durable business receipt');
 assert.equal(JSON.parse(f.service.supplier_statuses)['supplier-abc'],'rejected');
 assert.equal(f.adminAlerts.length,1);
 assert.deepEqual(f.adminAlerts[0].identity,{
  eventId:'event-abc',eventServiceId:'service-abc',supplierId:'supplier-abc'
 });
 assert.equal(f.adminAlerts[0].options.decisionNonce,'green-receipt:receipt-1',
  'office WhatsApp queue key must bind to same durable inbound receipt');
 const second=await call(f,click);
 assert.equal(second.status,'duplicate');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.adminAlerts.length,1,'redelivered Green webhook cannot alert office twice');
});
test('WhatsApp approval never generates an office rejection alert',async()=>{
 const f=fixture(),event=await signedEvent('assignment_approve','green-approval-no-office');
 assert.equal((await call(f,event)).status,'applied');
 assert.equal(f.adminAlerts.length,0);
});
test('late stale reject is not a supplier-originated decline and never alerts office',async()=>{
 const f=fixture();
 f.service.assignment_notification_intents=JSON.stringify([
  ...JSON.parse(f.service.assignment_notification_intents),{
   key:'assignment:service-abc:supplier-abc:r3:SUPPLIER_NEW_ASSIGNMENT',
   supplier_id:'supplier-abc',revision:3,state:'accepted'
  }
 ]);
 const click=await signedEvent('assignment_reject','green-stale-reject-no-office');
 const result=await call(f,click);
 assert.equal(result.status,'rejected');
 assert.equal(result.reason,'business_conflict');
 assert.equal(f.stats.supplierWrites,0);
 assert.equal(f.adminAlerts.length,0);
});
test('ambiguous rejected supplier CAS never alerts office or retries a possibly committed decision',async()=>{
 const f=fixture(),click=await signedEvent('assignment_reject','green-ambiguous-reject');
 f.failure('after');
 const first=await call(f,click);
 assert.equal(first.status,'needs_review');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.adminAlerts.length,0);
 const replay=await call(f,click);
 assert.equal(replay.status,'duplicate');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.adminAlerts.length,0);
});
test('office alert failure cannot reverse verified rejection, prevent supplier feedback or trigger another CAS',async()=>{
 const f=fixture(),click=await signedEvent('assignment_reject','green-reject-office-error');
 let attempts=0;
 const response=await call(f,click,{
  notifySupplierRejection:async()=>{
   attempts++;
   throw Error('Synthetic office notification failure');
  }
 });
 assert.equal(response.status,'applied');
 assert.equal(f.records[0].state,'applied');
 assert.equal(f.records[0].result_code,'applied');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(attempts,1);
 assert.equal((await call(f,click)).status,'duplicate');
 assert.equal(attempts,1,'a failure must not cause a blind retry with new WhatsApp key');
});
test('office notification cannot precede durable receipt finalization',async()=>{
 const f=fixture(),click=await signedEvent('assignment_reject','green-reject-unverified-receipt');
 f.receiptError(true);
 const response=await call(f,click);
 assert.equal(response.status,'needs_review');
 assert.equal(f.stats.supplierWrites,1);
 assert.equal(f.adminAlerts.length,0);
 assert.equal(f.records[0].state,'processing');
});

test('end-to-end synthetic Green button rejection materializes the configured office template for two admins',async()=>{
 const {notifyManagersOfSupplierRejection}=await import('../base44/shared/supplierRejectionAlert.ts');
 const f=fixture(),click=await signedEvent('assignment_reject','green-e2e-office-alert');
 const db=f.client.asServiceRole.entities;
 f.supplier.supplier_name='Test Supplier';
 f.service.service_name='Music';
 db.Event={get:async()=>({
  id:'event-abc',event_name:'Test Bar Mitzvah',
  family_name:'Example',event_date:'2026-11-09'
 })};
 const admins=[
  {id:'admin-001',email:'admin1@example.com',role:'admin',phone:'0501234567',whatsapp_enabled:true},
  {id:'admin-002',email:'admin2@example.com',role:'admin',phone:'0508765432',whatsapp_enabled:true},
  {id:'admin-003',email:'other@example.com',role:'admin',phone:'0509999999',whatsapp_enabled:true}
 ];
 db.User={filter:async()=>admins};
 db.NotificationTemplate={filter:async()=>[{
  id:'template-rejected',type:'ADMIN_ASSIGNMENT_REJECTED',is_active:true,
  trigger_type:'assignment_status_change',entity_name:'EventService',
  target_audiences:['admin'],admin_recipient_ids:['admin-001','admin-002'],
  allowed_channels:['whatsapp'],
  event_filter_condition:JSON.stringify([{field:'assignment_status',operator:'equals',value:'rejected'}]),
  title_template:'דחיית שיבוץ - {{event_name}}',
  body_template:'{{supplier_name}} דחה את שירות {{service_name}} עבור {{family_name}}',
  whatsapp_body_template:'{{supplier_name}} דחה את שירות {{service_name}} עבור {{family_name}} בתאריך {{event_date}}',
  dynamic_url_type:'event_page'
 }]};
 const inApps=[],whatsapps=[];
 const dispatch=async(client,ident,opts)=>notifyManagersOfSupplierRejection(client,ident,{
  ...opts,now:new Date('2026-11-03T10:00:00Z'),
  createInApp:async(_client,payload)=>{
   inApps.push(payload);return {ok:true,body:{notification_id:'inapp-'+inApps.length}};
  },
  sendWhatsApp:async(chat,message,_client,ctx)=>{
   whatsapps.push({chat,message,ctx});
   return {success:true,queued:true,status:'queued',jobId:'job-'+whatsapps.length};
  }
 });
 const initial=await call(f,click,{notifySupplierRejection:dispatch});
 assert.equal(initial.status,'applied');
 assert.equal(inApps.length,2);
 assert.equal(whatsapps.length,2);
 assert.deepEqual(inApps.map(x=>x.target_user_id).sort(),['admin-001','admin-002']);
 assert.ok(inApps.every(x=>x.send_push===false));
 assert.ok(inApps.every(x=>x.related_event_service_id==='service-abc'));
 assert.ok(whatsapps.every(x=>x.message.includes('Test Supplier')));
 assert.ok(whatsapps.every(x=>x.ctx.idempotencyKey.startsWith('supplier-rejection-alert-v1:')));
 assert.equal(new Set(whatsapps.map(x=>x.ctx.idempotencyKey)).size,2);
 const again=await call(f,click,{notifySupplierRejection:dispatch});
 assert.equal(again.status,'duplicate');
 assert.equal(inApps.length,2);
 assert.equal(whatsapps.length,2);
});

for(const action of ['assignment_approve','assignment_reject']){
 test('new arrival request after original approval accepts one pending decision: '+action,async()=>{
  const f=fixture();
  assert.equal((await call(f,await signedEvent())).reason,'applied');
  f.job.source_type='arrival_time_change';
  f.job.idempotency_key='assignment-transition-v1:arrival_notify:'+'a'.repeat(64);
  f.job.assignment_revision='r3';
  f.job.provider_message_id='3EB0NEWARRIVAL';
  f.service.supplier_statuses=JSON.stringify({'supplier-abc':'pending'});
  f.service.supplier_arrival_time='10:45';
  f.service.supplier_reconfirmation_context=JSON.stringify({version:1,kind:'arrival_notify',
   eventServiceId:f.service.id,eventId:f.service.event_id,revision:'r3',supplierIds:[f.supplier.id],
   fingerprint:JSON.stringify(['10:45','2026-12-21',''])});
  f.client.asServiceRole.entities.Event={get:async id=>({id,event_date:'2026-12-21',event_time:'11:00'})};
  const press=async(a,id)=>call(f,{...await signedEvent(a,id,'r3'),originalProviderMessageId:f.job.provider_message_id});
  assert.equal((await press(action,'new-decision')).reason,'applied');
  assert.equal(JSON.parse(f.service.supplier_statuses)[f.supplier.id],action==='assignment_approve'?'confirmed':'rejected');
  for(const a of ['assignment_approve','assignment_reject'])
   assert.equal((await press(a,'repeat-'+a)).reason,'business_conflict');
  assert.equal(f.stats.supplierWrites,2);
  assert.equal(f.stats.recalc,2);
  assert.equal(f.adminAlerts.length,action==='assignment_reject'?1:0);
 });
}
test('dashboard already saved same answer between admission and write',async()=>{
 const f=fixture();
 const service=f.client.asServiceRole.entities.EventService;
 const get=service.get;
 let reads=0;
 service.get=async()=>{
  if(++reads===2)f.service.supplier_statuses=JSON.stringify({'supplier-abc':'confirmed'});
  return get();
 };
 assert.equal((await call(f,await signedEvent())).reason,'business_conflict');
 assert.equal(f.stats.supplierWrites,0);
 assert.equal(f.stats.recalc,0);
});
