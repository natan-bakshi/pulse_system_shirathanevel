import test from 'node:test';
import assert from 'node:assert/strict';
import {quoteWords,dueTime,renderQuote} from '../base44/shared/quoteFollowupCopy.js';
import {sendQuote,sweepQuotes,inspectQuoteJob,quoteClick} from '../base44/shared/quoteFollowup.ts';
for(const [type,title,child,phrase] of [
 ['bat_mitzvah','אירוע','נועה','לבת המצווה של נועה'],
 ['bar_mitzvah','אירוע','איתן','לבר המצווה של איתן'],
 ['bar_mitzvah','','','לבר המצווה בתאריך'],
 ['wedding','','','לחתונה'],
 ['other','אירוע חברה קיץ','נועה','לאירוע החברה'],
 ['other','ערב הוקרה','','לאירוע ״ערב הוקרה״'],
 ['other','','','לאירוע שלכם']
]){
 test('copy: '+phrase,()=>{
  const e={event_type:type,event_name:title,child_name:child,event_date:'2030-12-02'};
  const w=quoteWords(e,{},'he');
  const msg=renderQuote('ask',w,'he');
  assert.ok(msg.includes(phrase));
  assert.doesNotMatch(msg,/undefined|null|\{\{|\p{Extended_Pictographic}/u);
  if(type==='other')assert.doesNotMatch(w.wish,/נחת|מזל טוב/);
  assert.doesNotMatch(renderQuote('thanks',w,'he'),/בוטל/);
  assert.doesNotMatch(renderQuote('ask',quoteWords(e,{},'en'),'en'),/[א-ת]/);
 });
}
test('Israel calendar days across DST',()=>assert.equal(dueTime('2026-03-25T23:00:00Z',5,'11:00'),'2026-03-31T11:00'));
function fixture(){
 const e={id:'event1',status:'quote',event_date:'2099-01-01',event_type:'bat_mitzvah',updated_date:1,
  parents:[{name:'Noa',phone:'0501234567'}],quote_history:[{file_uri:'private://test',created_at:'2026-10-01'}]};
 const jobs=[],payments=[],agreements=[],alerts=[];
 const match=(o,q)=>Object.entries(q).every(([k,v])=>(o[k]??null)===v);
 const db={
  AppSettings:{filter:async()=>[{setting_value:JSON.stringify({enabled:true,days:5,time:'11:00',office:'0507654321'})}]},
  Event:{get:async()=>structuredClone(e),filter:async()=>e.quote_followup_due?[structuredClone(e)]:[],
   updateMany:async(q,op)=>{if(!match(e,q))return {updated:0};Object.assign(e,op.$set);e.updated_date++;return {updated:1};}},
  EventAgreement:{filter:async()=>agreements},Payment:{filter:async()=>payments},
  User:{filter:async()=>[{id:'office'}]},
  InAppNotification:{create:async n=>alerts.push(n),filter:async q=>alerts.filter(j=>match(j,q))},
  WhatsAppOutbox:{filter:async q=>jobs.filter(j=>match(j,q))}
 };
 const client={asServiceRole:{entities:db}};
 const enqueue=async(c,d)=>{
  if(jobs.some(j=>j.idempotency_key===d.context.idempotencyKey))return;
  jobs.push({idempotency_key:d.context.idempotencyKey,source_type:d.context.sourceType,source_id:d.context.sourceId,
   chat_id:d.chatId,file_uri:d.fileUri,status:'accepted',provider:'green',requested_provider:'green',provider_message_id:'msg-'+jobs.length});
 };
 const body={created:'2026-10-01',chat:'972501234567@c.us'};
 const send=()=>sendQuote(client,enqueue,structuredClone(e),body,'123456');
 const sweep=()=>sweepQuotes(client,enqueue);
 const inspect=i=>inspectQuoteJob(client,jobs[i],'123456');
 async function ready(){
  assert.ok(await send());
  assert.equal(await send(),false);
  await sweep();assert.equal(jobs.length,1);
  Object.assign(jobs[0],{provider_delivery_status:'delivered',provider_delivery_updated_at:'2026-01-01T12:00:00Z'});
  await sweep();await sweep();await sweep();assert.equal(jobs.length,2);
 }
 const click=(i,a,extra={})=>quoteClick(client,{senderChatId:body.chat,senderAccountId:'123456',originalProviderMessageId:'msg-'+i,
  buttonId:'qf_'+JSON.parse(e.quote_followup).nonce+'_'+a,providerEventId:'incoming-'+a,...extra});
 return {client,ready,click,e,jobs,payments,agreements,sweep,inspect,alerts};
}
test('only one confirmed delivery follow-up, immediate cancel, undo once and refer to office',async()=>{
 const f=fixture();await f.ready();
 assert.equal((await f.inspect(1)).payload.buttons.length,3);
 assert.equal(await f.click(1,'no',{senderChatId:'wrong'}),false);
 assert.equal(await f.click(1,'no',{senderAccountId:'wrong'}),false);
 assert.equal(await f.click(0,'no'),false);
 assert.equal(await f.click(1,'no'),true);assert.equal(f.e.status,'cancelled');
 assert.equal(await f.click(1,'yes'),false);
 await f.sweep();
 assert.equal((await f.inspect(2)).payload.buttons.length,1);
 assert.equal(await f.click(2,'undo'),true);
 assert.equal(f.e.status,'quote');
 assert.equal(await f.click(2,'undo'),false);
 await f.sweep();assert.equal(f.alerts.length,2);assert.equal(f.jobs.length,4);
});
for(const [name,mutate] of Object.entries({
 paid:f=>f.payments.push({payment_status:'completed',amount:1}),pending:f=>f.payments.push({payment_status:'pending'}),
 signed:f=>f.agreements.push({signed_at:'today'}),deposit:f=>f.agreements.push({deposit_received:1}),
 newer:f=>f.e.quote_history.push({created_at:'2026-11-02',file_uri:'other'}),closed:f=>f.e.status='confirmed',
 old:f=>f.e.event_date='2020-12-21',contact:f=>f.e.parents=[]})){
 test('block before dispatch and again on click: '+name,async()=>{
  const f=fixture();await f.ready();mutate(f);assert.equal(await f.inspect(1),null);
  assert.equal(await f.click(1,'no'),false);
 });
}
test('only one concurrent response wins',async()=>{
 const f=fixture();await f.ready();
 assert.equal((await Promise.all([f.click(1,'yes'),f.click(1,'no')])).filter(Boolean).length,1);
});
test('edits after cancellation prevent undo',async()=>{
 const f=fixture();await f.ready();await f.click(1,'no');await f.sweep();f.e.notes='office edit';
 assert.equal(await f.click(2,'undo'),false);assert.equal(f.e.status,'cancelled');
});
test('payment during conditional cancellation restores quote and flags office',async()=>{
 const f=fixture();await f.ready();
 const api=f.client.asServiceRole.entities.Event,update=api.updateMany;
 api.updateMany=async(filter,patch)=>{
  if(patch.$set.status==='cancelled')f.payments.push({payment_status:'completed',amount:1});
  return update(filter,patch);
 };
 assert.equal(await f.click(1,'no'),false);
 assert.equal(f.e.status,'quote');
 await f.sweep();
 assert.equal(f.jobs.length,2);
 assert.equal(f.alerts.length,1);
});
import {nextAllowedOutboundTime,assertHolyDaySendAllowed} from '../base44/shared/quietHours.ts';
for(const [start,end] of [['2026-12-19T08:00Z','2026-12-19'],['2026-05-22T10:00Z','2026-05-23'],['2026-09-11T15:10Z','2026-09-13']]){
 test('deferred quote rechecks eligibility after holy days '+start,async()=>{
  const f=fixture();await f.ready();
  const at=new Date(start),release=nextAllowedOutboundTime(null,at);
  assert.throws(()=>assertHolyDaySendAllowed(at));
  assert.equal(release.toISOString().slice(0,10),end);
  assert.doesNotThrow(()=>assertHolyDaySendAllowed(release));
  assert.ok(await f.inspect(1));
  f.payments.push({payment_status:'completed',amount:1});
  assert.equal(await f.inspect(1),null);
 });
}
