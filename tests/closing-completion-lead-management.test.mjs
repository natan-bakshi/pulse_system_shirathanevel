import test from 'node:test';
import assert from 'node:assert/strict';
import {initialLeadFields,closedLeadFields,parseLeadConfig,israelDate} from '../base44/shared/leadManagement.js';
import {leadMutationFields} from '../base44/shared/leadManagementServer.ts';
import {eligiblePayment,openEvent,missingSteps,completionCopy,sweepIncompleteClosings,inspectClosingCompletionJob} from '../base44/shared/closingCompletion.ts';
import {checkAgreementAccess,renewalMessage,replacementMessage} from '../base44/shared/agreementLink.ts';
import {digest} from '../base44/shared/agreementRules.ts';
import {assertHolyDaySendAllowed,nextAllowedOutboundTime} from '../base44/shared/quietHours.ts';

const time=Date.parse('2026-12-22T11:00:00Z'),created='2026-12-22T10:00:00Z',start='2026-12-22T09:00:00Z';
const p={id:'p1',event_id:'e1',created_date:created,updated_date:created,amount:100,payment_status:'completed',currency:'ILS'};
const a={id:'a1',event_id:'e1',active:true,revision:1,busy_operation:'',updated_date:created,recipient_name:'דן',recipient_phone:'0501234567',require_token:true,require_deposit:true,snapshot:{deposit:100,currency:'ILS',event_name:'אירוע חברה',message_language:'he'},notifications:{language:'he'}};
function match(row,query){
 return Object.entries(query).every(([k,v])=>{
  if(k==='$or')return v.some(x=>match(row,x));
  if(v&&typeof v==='object'){
   return Object.entries(v).every(([op,x])=>op==='$ne'?row[k]!==x:op==='$lte'?row[k]<=x:op==='$gte'?row[k]>=x:op==='$gt'?row[k]>x:op==='$in'?x.includes(row[k]??null):false);
  }
  return (row[k]??null)===v;
 });
}
function fixture(){
 const e={id:'e1',status:'quote',event_date:'2099-01-01',event_name:'אירוע חברה',updated_date:created,closing_agreement_id:'a1'};
 const event={...e},payment={...p},agreement=structuredClone(a),payments=[payment],jobs=[],notices=[],cards=[],customers=[];
 const settings=[{setting_key:'closing_completion_alerts_start',setting_value:start},{setting_key:'stored_cards_env',setting_value:'production'},{setting_key:'stored_cards_enabled',setting_value:'true'},{setting_key:'billing_enabled',setting_value:'true'}];
 const table=rows=>({
  filter:async(q={},sort='id',limit=500,skip=0)=>rows.filter(r=>match(r,q)).slice(skip,skip+limit).map(r=>structuredClone(r)),
  create:async(r)=>{const x={...r,id:'row-'+rows.length};rows.push(x);return structuredClone(x);},
  update:async(id,patch)=>{const r=rows.find(r=>r.id===id);Object.assign(r,patch);return structuredClone(r);},
  updateMany:async(q,op)=>{const matched=rows.filter(r=>match(r,q));for(const r of matched)Object.assign(r,op.$set);return {updated:matched.length};}
 });
 const db={Event:table([event]),Payment:table(payments),EventAgreement:table([agreement]),BillingCustomer:table(customers),StoredCard:table(cards),User:table([{id:'admin1',role:'admin'}]),AppSettings:table(settings),InAppNotification:table(notices),WhatsAppOutbox:table(jobs)};
 const client={asServiceRole:{entities:db}};
 const enqueue=async(_,data)=>{
  if(jobs.some(j=>j.idempotency_key===data.context.idempotencyKey))return;
  jobs.push({id:'job-'+jobs.length,status:'queued',source_type:data.context.sourceType,source_id:data.context.sourceId,idempotency_key:data.context.idempotencyKey,chat_id:data.chatId,message_text:data.messageText});
 };
 return {event,payment,agreement,payments,jobs,notices,cards,customers,settings,client,sweep:(now=time)=>sweepIncompleteClosings(client,enqueue,now),inspect:(i=0,now=time)=>inspectClosingCompletionJob(client,jobs[i],now)};
}
test('confirmed ledger only: manual, provider approved, no pending/failed or unverified or QA',()=>{
 assert.ok(eligiblePayment(p));assert.ok(eligiblePayment({...p,clearing_method:'hosted_page',invoice4u_clearing_status:'approved'}));
 for(const patch of [{payment_status:'pending'},{payment_status:'failed'},{is_payment_link:true},{agreement_id:'a1'},{amount:0},{charge_type:'exceptional'},{invoice_environment:'qa'}])assert.equal(eligiblePayment({...p,...patch}),false);
});
test('new paid unsigned agreement sends once, with two missing steps and no real provider call',async()=>{
 const f=fixture();await f.sweep();await f.sweep();assert.equal(f.notices.length,1);assert.equal(f.jobs.length,1);
 assert.match(f.jobs[0].message_text,/לחתום על ההסכם ולהשאיר כרטיס אשראי לביטחון/);
 assert.equal(await f.inspect(),true);assert.equal(f.payment.closing_followup_seen,true);
 const token=f.agreement.completion_link_token;
 assert.equal(await checkAgreementAccess(f.agreement,{token},false,digest),null);
 assert.equal(await checkAgreementAccess(f.agreement,{token},true,digest),renewalMessage);
 assert.equal(await checkAgreementAccess({...f.agreement,active:false,superseded_by_id:'a2'},{token},false,digest),replacementMessage);
});
test('signed customer receives just the card completion link',async()=>{
 const f=fixture();f.agreement.signed_at=created;await f.sweep();
 assert.equal(f.jobs.length,1);assert.match(f.jobs[0].message_text, /&step=card#token=/);
 assert.doesNotMatch(f.jobs[0].message_text,/לחתום על ההסכם|יתרת המקדמה/);
});
test('no agreement alerts manager and waits until a legitimate agreement exists',async()=>{
 const f=fixture();f.event.closing_agreement_id='';await f.sweep();assert.equal(f.notices.length,1);assert.equal(f.jobs.length,0);
 f.event.closing_agreement_id='a1';await f.sweep(time+3600000);assert.equal(f.jobs.length,1);assert.equal(f.notices.length,1);
});
test('historical payments, completed events, waiver and initial grace do not send',async()=>{
 for(const patch of [{created_date:'2026-12-01T10:00:00Z',updated_date:created},{updated_date:new Date(time-1000).toISOString()},{payment_status:'pending'}]){
  const f=fixture();Object.assign(f.payment,patch);await f.sweep();assert.equal(f.jobs.length,0);assert.equal(f.notices.length,0);
 }
 for(const patch of [{status:'confirmed'},{status:'cancelled'},{closing_payment_only_approved:true,closing_payment_only_approved_by:'admin1'},{stored_card_qa_only:true}]){
  const f=fixture();Object.assign(f.event,patch);await f.sweep();assert.equal(f.jobs.length,0);assert.equal(f.notices.length,0);
 }
 const f=fixture();f.payment.created_date='2026-12-01T10:00:00Z';f.payment.closing_followup_recorded_at=created;await f.sweep();assert.equal(f.jobs.length,1);
});
test('a queued message becomes irrelevant if signature or card is completed, payment is reversed or agreement replaced',async()=>{
 for(const change of [f=>f.agreement.signed_at=created,f=>f.payment.payment_status='cancelled',f=>f.event.status='confirmed',f=>f.event.closing_agreement_id='a2',f=>f.agreement.completion_link_hash='']){
  const f=fixture();await f.sweep();change(f);assert.equal(await f.inspect(),false);
 }
 const f=fixture();await f.sweep();f.agreement.signed_at=created;f.jobs[0].status='cancelled';await f.sweep(time+6*60000);
 assert.equal(f.jobs.length,2);assert.match(f.jobs[1].message_text,/step=card/);
});
test('card waiver plus signature fulfilled, refund, and already accepted notices do not send again',async()=>{
 const f=fixture();f.agreement.signed_at=created;f.agreement.require_token=false;await f.sweep();assert.equal(f.jobs.length,0);assert.equal(f.notices.length,1);
 const r=fixture();r.payments.push({...p,id:'refund',amount:-100});await r.sweep();assert.equal(r.jobs.length,0);
 const g=fixture();await g.sweep();g.jobs[0].status='accepted';await g.sweep(time+6*60000);await g.sweep(time+25*3600000);assert.equal(g.jobs.length,1);
});
test('outbox waits through Shabbat and holiday, then fresh state cancels obsolete request',async()=>{
 const f=fixture();await f.sweep();
 for(const start of ['2026-12-19T08:00Z','2026-05-22T10:00Z','2026-09-11T15:10Z']){
  const at=new Date(start),release=nextAllowedOutboundTime(null,at);assert.throws(()=>assertHolyDaySendAllowed(at));assert.ok(release>at);assert.doesNotThrow(()=>assertHolyDaySendAllowed(release));
 }
 f.event.status='confirmed';assert.equal(await f.inspect(),false);
});
test('lead defaults, manual and automatic attribution and disabled state',async()=>{
 const off=parseLeadConfig([]),on={enabled:true,defaultOwner:'creator',defaultHandler:'owner'};
 assert.deepEqual(initialLeadFields(off,'u1',['u1'],'quote'),{});
 assert.deepEqual(initialLeadFields(on,'u1',['u1'],'quote'),{lead_owner_id:'u1',lead_handler_id:'u1'});
 assert.deepEqual(initialLeadFields({...on,defaultOwner:'u2',defaultHandler:'creator'},'u1',['u1','u2'],'confirmed','2026-12-24'),{lead_owner_id:'u2',lead_handler_id:'u1',lead_closed_by_id:'u1',lead_closed_date:'2026-12-24'});
 assert.deepEqual(closedLeadFields(on,'confirmed','in_progress','u2'),{});
 assert.deepEqual(closedLeadFields(on,'quote','confirmed','u2','2026-12-24'),{lead_closed_by_id:'u2',lead_closed_date:'2026-12-24'});
 const db={AppSettings:{filter:async()=>[{setting_key:'lead_management_v1',setting_value:JSON.stringify(on)}]}};
 assert.deepEqual(await leadMutationFields(db,{status:'quote'},'confirmed','u1'),{lead_closed_by_id:'u1',lead_closed_date:israelDate()});
 assert.deepEqual(await leadMutationFields(db,{status:'quote'},'confirmed','u1',{}),{});
});
test('replacement payment is not lost when the original payment was reversed',async()=>{
 const f=fixture();await f.sweep();f.jobs[0].status='cancelled';f.payment.payment_status='cancelled';
 const next={...p,id:'p2'};f.payments.push(next);
 await f.sweep(time+6*60000);assert.equal(f.event.closing_followup_payment_id,'');
 await f.sweep(time+12*60000);assert.equal(f.event.closing_followup_payment_id,'p2');assert.equal(f.jobs.length,2);
});
test('incomplete scope uses only necessary steps and English remains natural',()=>{
 const agreement={...a,signed_at:created,notifications:{language:'en'},snapshot:{...a.snapshot,event_name:'Company celebration'}};
 const steps=missingSteps(agreement,false,100);
 assert.equal(steps.mode,'card');assert.match(completionCopy(agreement,steps,'https://example.test'),/save a card securely as security/);
 assert.doesNotMatch(completionCopy(agreement,steps,'https://example.test'),/sign the agreement|remaining deposit/);
});
