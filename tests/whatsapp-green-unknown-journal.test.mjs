import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyGreenUnknownHistory,reconcileUnknownGreenSends} from '../base44/shared/greenUnknownJournalReconciliation.ts';
const t=Date.parse('2026-12-13T12:00:00Z');
const job={message_type:'text',chat_id:'972501234567@c.us',message_text:'test message',transport_started_at:new Date(t).toISOString()};
const hit={type:'outgoing',typeMessage:'textMessage',sendByApi:true,chatId:job.chat_id,textMessage:job.message_text,timestamp:t/1000,idMessage:'1234567890abcdef1234',statusMessage:'sent'};
const older={timestamp:t/1000-60};
const classify=(rows,j=job)=>classifyGreenUnknownHistory(j,rows).kind;
test('positive provider receipt is recognized',()=>assert.equal(classify([hit]),'accepted'));
test('missing history is never a failure',()=>assert.equal(classify([]),'inconclusive'));
test('duplicate matching receipts are ambiguous',()=>assert.equal(classify([hit,{...hit,idMessage:'abcdef12345678901234'}]),'inconclusive'));
test('pending receipt does not trigger retry',()=>assert.equal(classify([{...hit,statusMessage:'pending'}]),'inconclusive'));
test('explicit failure with surrounding history is eligible',()=>assert.equal(classify([{...hit,statusMessage:'failed'},older]),'failed'));
test('truncated history does not trigger retry',()=>assert.equal(classify([{...hit,statusMessage:'failed'}]),'inconclusive'));
test('signed buttons never replay from text-only correlation',()=>assert.equal(classify([{...hit,statusMessage:'failed'},older],{...job,interactive_button_bindings_json:'signed'}),'inconclusive'));
test('wrong recipient cannot match',()=>assert.equal(classify([{...hit,chatId:'other'}]),'inconclusive'));
test('missing transport start cannot match',()=>assert.equal(classify([hit],{...job,transport_started_at:''}),'inconclusive'));
test('disabled recovery makes no database or provider calls',async()=>assert.equal((await reconcileUnknownGreenSends(null,{})).checked,0));

const signedJob={...job,id:'signed-job',source_type:'assignment_new',
 event_service_id:'service-a',supplier_id:'supplier-a',sender_account_id:'1234567890',
 assignment_revision:'r4',message_text:'Signed assignment',
 interactive_button_bindings_json:JSON.stringify({
  version:1,jobId:'signed-job',chatId:job.chat_id,provider:'green',
  senderAccountId:'1234567890',eventServiceId:'service-a',
  supplierId:'supplier-a',revision:'r4',snapshotMac:'a'.repeat(64),
  buttons:[
   {buttonId:'wa1_'+ 'a'.repeat(22),label:'Approve'},
   {buttonId:'wa1_'+ 'b'.repeat(22),label:'Reject'}
  ]
 })
};
const signedHistory={...hit,typeMessage:'interactiveButtons',textMessage:undefined,
 interactiveButtons:{contentText:signedJob.message_text,buttons:[
  {type:'reply',buttonId:'wa1_'+ 'a'.repeat(22),buttonText:'Approve'},
  {type:'reply',buttonId:'wa1_'+ 'b'.repeat(22),buttonText:'Reject'},
  {type:'url',buttonId:'contact_office',buttonText:'Contact',url:'https://example.org'}
 ]}};
test('signed buttons are positively identified by both frozen IDs and labels',()=>{
 assert.equal(classify([signedHistory],signedJob),'accepted');
});
test('signed payload mismatches fail closed, even when message text agrees',()=>{
 const changed={...signedHistory,interactiveButtons:{
  ...signedHistory.interactiveButtons,
  buttons:[{...signedHistory.interactiveButtons.buttons[0],buttonId:'wa1_'+ 'c'.repeat(22)},
           ...signedHistory.interactiveButtons.buttons.slice(1)]}};
 assert.equal(classify([changed],signedJob),'inconclusive');
 assert.equal(classify([signedHistory],{...signedJob,assignment_revision:'r5'}),'inconclusive');
 assert.equal(classify([signedHistory],{...signedJob,sender_account_id:'5555555555'}),'inconclusive');
 assert.equal(classify([signedHistory],{...signedJob,chat_id:'972599999999@c.us'}),'inconclusive');
});
test('signed failed status with full history is explicit failure, never inferred from absence',()=>{
 assert.equal(classify([{...signedHistory,statusMessage:'failed'},older],signedJob),'failed');
 assert.equal(classify([older],signedJob),'inconclusive');
});
function reconciliationFixture(overrides={}){
 const now=t+10*60_000;
 const state={id:'outbox-one',status:'unknown',provider:'green',
  requested_provider:'green',message_type:'text',chat_id:job.chat_id,
  message_text:job.message_text,created_date:new Date(t-60_000).toISOString(),
  transport_started_at:new Date(t).toISOString(),
  attempt_count:1,max_attempts:3,provider_message_id:'',
  unknown_reconcile_last_checked_at:'',unknown_reconcile_checks:0,...overrides};
 const calls={filter:0,updates:0,history:0};
 const database={
  filter:async(query)=>{
   calls.filter++;
   if(query.status==='unknown')return state.status==='unknown'?[{...state}]:[];
   if(query.provider_message_id)return [];
   if(query.chat_id)return [{...state}];
   throw Error('Unexpected query');
  },
  updateMany:async(query,update)=>{
   calls.updates++;
   const check=query.unknown_reconcile_last_checked_at;
   const match=(typeof check==='string' ? state.unknown_reconcile_last_checked_at===check:
     check?.$in?.includes(state.unknown_reconcile_last_checked_at));
   if(query.id!==state.id||query.status!==state.status||!match)return {updated:0};
   Object.assign(state,update.$set);
   for(const [key,val] of Object.entries(update.$inc||{}))
     state[key]=(Number(state[key])||0)+Number(val);
   return {updated:1};
  }
 };
 return {state,calls,client:{asServiceRole:{entities:{WhatsAppOutbox:database}}},
  control:{green_unknown_recovery_enabled:true,green_unknown_recovery_started_at:new Date(t-120_000).toISOString()},
  now};
}
test('provider sent receipt resolves original unknown without another outgoing send',async()=>{
 const f=reconciliationFixture();
 const result=await reconcileUnknownGreenSends(f.client,f.control,{now:f.now,
  getHistory:async()=>{f.calls.history++;return [hit,older];}});
 assert.equal(result.reason,'accepted');
 assert.equal(f.state.status,'accepted');
 assert.equal(f.state.provider_message_id,hit.idMessage);
 assert.equal(f.calls.history,1);
 assert.equal(f.calls.updates,2);
});
test('explicit failed receipt keeps same job and schedules safe retry',async()=>{
 const f=reconciliationFixture();
 const result=await reconcileUnknownGreenSends(f.client,f.control,{now:f.now,
  getHistory:async()=>[{...hit,statusMessage:'failed'},older]});
 assert.equal(result.reason,'retry_wait');
 assert.equal(f.state.id,'outbox-one');
 assert.equal(f.state.green_journal_failed_message_id,hit.idMessage);
 assert.equal(f.state.error_code,502);
 assert.equal(f.calls.updates,2);
});
test('missing provider evidence never changes unknown status',async()=>{
 const f=reconciliationFixture();
 const result=await reconcileUnknownGreenSends(f.client,f.control,{now:f.now,
  getHistory:async()=>[]});
 assert.equal(result.reason,'not_proven');
 assert.equal(f.state.status,'unknown');
 assert.equal(f.state.unknown_reconcile_checks,1);
});
test('provider unavailable never changes unknown status or retries',async()=>{
 const f=reconciliationFixture();
 const result=await reconcileUnknownGreenSends(f.client,f.control,{now:f.now,
  getHistory:async()=>{throw Error('provider temporarily unavailable');}});
 assert.equal(result.reason,'provider_unavailable');
 assert.equal(f.state.status,'unknown');
});
test('old unknown jobs are excluded from rollout even if still unresolved',async()=>{
 const f=reconciliationFixture();
 f.control.green_unknown_recovery_started_at=new Date(t+5000).toISOString();
 const result=await reconcileUnknownGreenSends(f.client,f.control,{now:f.now,
  getHistory:async()=>{throw Error('should not query');}});
 assert.equal(result.checked,0);
 assert.equal(f.calls.updates,0);
});
test('journal polling is rate limited and never monopolizes watchdog',async()=>{
 const f=reconciliationFixture({unknown_reconcile_last_checked_at:new Date(t+5*60_000).toISOString()});
 const result=await reconcileUnknownGreenSends(f.client,f.control,{now:f.now,
  getHistory:async()=>{throw Error('should not query');}});
 assert.equal(result.checked,0);
});
test('exhausted provider attempts produce failed receipt and no retry',async()=>{
 const f=reconciliationFixture({attempt_count:3,max_attempts:3});
 const result=await reconcileUnknownGreenSends(f.client,f.control,{now:f.now,
  getHistory:async()=>[{...hit,statusMessage:'failed'},older]});
 assert.equal(result.reason,'failed');
 assert.equal(f.state.status,'failed');
});
