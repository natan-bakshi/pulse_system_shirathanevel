import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import esbuild from 'esbuild';
import {withRateLimitRetry,rateLimitDelayMs} from '../base44/shared/rateLimitRetry.ts';
import {sendWhatsAppText,sendWhatsAppTransport} from '../base44/shared/whatsappSend.ts';
import {classifyWhatsAppError,drainWhatsAppOutbox} from '../base44/shared/whatsappQueueWorker.ts';
import {reconcileUnknownGreenSends} from '../base44/shared/greenUnknownJournalReconciliation.ts';

// Synthetic entities and providers only; nothing here reaches WhatsApp.
const originalDeno=globalThis.Deno,originalFetch=globalThis.fetch;
globalThis.Deno={env:{get:key=>({GREEN_API_INSTANCE_ID:'1234567890',GREEN_API_TOKEN:'synthetic',
 GREEN_API_URL:'https://7201.api.green-api.com'})[key]||''}};
test.after(()=>{
 if(originalDeno===undefined)delete globalThis.Deno;else globalThis.Deno=originalDeno;
 globalThis.fetch=originalFetch;
});

const LIMIT_TEXT='Rate limit exceeded: entity_list allows 140 requests per 60s for each caller of this app. Retry after 8s.';
const limited=()=>Object.assign(new Error(LIMIT_TEXT),{name:'Base44Error',status:429});
const matches=(row,query)=>Object.entries(query).every(([key,want])=>{
 if(want&&typeof want==='object'){
  if('$in' in want)return want.$in.some(v=>v===null?row[key]==null:row[key]===v);
  if('$lte' in want&&!(String(row[key]||'')<=want.$lte))return false;
  if('$gte' in want&&!(String(row[key]||'')>=want.$gte))return false;
  return true;
 }
 return want===null?row[key]==null:row[key]===want;
});
function fixture(allowance=Infinity){
 const jobs=[],stats={lists:0,refused:0,waits:0};let counter=0,used=0;
 const control={id:'control',control_key:'global',enabled:true,paused:false,lease_owner:'',lease_until:'',
  enqueue_owner:'',enqueue_until:'',last_dispatched_at:'',green_interval_ms:0,wasender_interval_ms:0,max_messages_per_run:30};
 const spend=()=>{if(used>=allowance){stats.refused++;throw limited();}used++;stats.lists++;};
 const entity=rows=>({
  get:async id=>{const row=rows.find(r=>r.id===id);return row?{...row}:null;},
  update:async(id,patch)=>Object.assign(rows.find(r=>r.id===id),patch),
  updateMany:async(query,patch)=>{
   const hit=rows.filter(r=>matches(r,query));
   hit.forEach(r=>{Object.assign(r,patch.$set);for(const [k,v] of Object.entries(patch.$inc||{}))r[k]=(r[k]||0)+v;});
   return {updated:hit.length};
  },
  filter:async(query,sort='created_date',limit=100)=>{
   spend();
   const desc=sort.startsWith('-'),key=sort.replace(/^-/,'');
   return rows.filter(r=>matches(r,query)).sort((a,b)=>
    String(a[key]||'').localeCompare(String(b[key]||''))*(desc?-1:1)).slice(0,limit).map(r=>({...r}));
  },
  create:async record=>{const row={...record,id:'job-'+(++counter),created_date:new Date(Date.now()+counter).toISOString()};rows.push(row);return {...row};}
 });
 const entities={WhatsAppQueueControl:entity([control]),WhatsAppOutbox:entity(jobs),
  AppSettings:{filter:async()=>{spend();return [{setting_key:'whatsapp_default_provider',setting_value:'green'}];}}};
 // Waiting opens a fresh platform window, without real time passing.
 const invocation=()=>withRateLimitRetry({asServiceRole:{entities}},{sleep:async()=>{stats.waits++;used=0;}});
 return {jobs,control,entities,stats,invocation};
}

test('a refused call waits for the time the platform asks and then succeeds, writes included',async()=>{
 let calls=0;const waits=[];
 const client=withRateLimitRetry({asServiceRole:{entities:{X:{create:async v=>{if(++calls<3)throw limited();return v;}}}}},
  {sleep:async ms=>waits.push(ms)});
 assert.deepEqual(await client.asServiceRole.entities.X.create({a:1}),{a:1});
 assert.equal(waits.length,2);
 assert.ok(waits.every(ms=>ms>=8000&&ms<=9000));
 assert.ok(rateLimitDelayMs({message:'Rate limit exceeded'},1)>=2000);
});
test('an ambiguous write is never repeated; a read is',async()=>{
 let writes=0,reads=0;
 const down=()=>Object.assign(new Error('upstream'),{name:'Base44Error',status:503});
 const client=withRateLimitRetry({asServiceRole:{entities:{X:{
  create:async()=>{writes++;throw down();},get:async()=>{if(++reads<2)throw down();return 'ok';}}}}},{sleep:async()=>{}});
 await assert.rejects(client.asServiceRole.entities.X.create({}));
 assert.equal(writes,1);
 assert.equal(await client.asServiceRole.entities.X.get('a'),'ok');
});
test('waiting is bounded and the wrapper keeps client identity',async()=>{
 const raw={asServiceRole:{entities:{X:{get:async()=>{throw limited();}}}}};
 let waited=0;const client=withRateLimitRetry(raw,{sleep:async ms=>{waited+=ms;}});
 await assert.rejects(client.asServiceRole.entities.X.get('a'),/Rate limit/);
 assert.ok(waited<=65_000);
 assert.equal(withRateLimitRetry(raw),client);
 assert.equal(withRateLimitRetry(client),client);
});

test('a burst far above the database allowance delivers every message exactly once',async()=>{
 const x=fixture(12);const sent=[];
 for(let i=0;i<25;i++)await sendWhatsAppText('0501234567','reminder '+i,x.invocation(),{
  sourceType:'scheduled_fanout',sourceId:'burst',idempotencyKey:'burst-recipient-'+i});
 const result=await drainWhatsAppOutbox(x.invocation(),{wakeReason:'outbox_create',
  transport:async job=>{sent.push(job.message_text);return {messageId:'green-'+sent.length};}});
 assert.ok(x.stats.refused>0,'The allowance must really have been exceeded');
 assert.equal(result.accepted,25);
 assert.equal(new Set(sent).size,25);
 assert.equal(sent.length,25);
 assert.ok(x.jobs.every(j=>j.status==='accepted'));
});
test('sixteen messages in one minute stay within the allowance, wakes included',async()=>{
 const x=fixture();
 for(let i=0;i<16;i++){
  await sendWhatsAppText('0501234567','m '+i,x.invocation(),{sourceType:'scheduled_fanout',idempotencyKey:'cheap-recipient-'+i});
 }
 await drainWhatsAppOutbox(x.invocation(),{wakeReason:'outbox_create',transport:async()=>({messageId:'g'+Math.random()})});
 // While one worker holds the lease the other wakes read the control row only.
 x.control.lease_owner='other';x.control.lease_until=new Date(Date.now()+60_000).toISOString();
 const before=x.stats.lists;
 assert.equal((await drainWhatsAppOutbox(x.invocation(),{wakeReason:'outbox_create'})).reason,'busy');
 assert.equal(x.stats.lists-before,1);
 assert.ok(before+16<=100,'used '+(before+16));
});

test('the worker searches the queue about once per message',async()=>{
 const x=fixture();
 for(let i=0;i<10;i++)await sendWhatsAppText('0501234567','m '+i,x.invocation(),{sourceType:'scheduled_fanout',idempotencyKey:'search-recipient-'+i});
 const search=x.entities.WhatsAppOutbox.filter;let searches=0;
 x.entities.WhatsAppOutbox.filter=(...args)=>{searches++;return search(...args);};
 const result=await drainWhatsAppOutbox(x.invocation(),{wakeReason:'outbox_create',transport:async()=>({messageId:'g'+Math.random()})});
 assert.equal(result.accepted,10);
 assert.ok(searches<=12,'searched '+searches+' times');
});
test('a message cancelled during the pacing wait is not sent',async()=>{
 const x=fixture();x.control.green_interval_ms=1000;
 for(let i=0;i<2;i++)await sendWhatsAppText('0501234567','m '+i,x.invocation(),{sourceType:'scheduled_fanout',idempotencyKey:'cancel-recipient-'+i});
 const sent=[];
 await drainWhatsAppOutbox(x.invocation(),{wakeReason:'outbox_create',transport:async job=>{
  sent.push(job.message_text);setTimeout(()=>{x.jobs[1].status='cancelled';},300);return {messageId:'g'+sent.length};}});
 assert.deepEqual(sent,['m 0']);
 assert.equal(x.jobs[1].status,'cancelled');
});

test('failing to reserve a send slot returns the message to the queue, not to unknown',async()=>{
 const x=fixture();
 await sendWhatsAppText('0501234567','hello',x.invocation(),{sourceType:'scheduled_fanout',idempotencyKey:'slot-failure-1'});
 const original=x.entities.WhatsAppQueueControl.updateMany;let broken=true,sends=0;
 x.entities.WhatsAppQueueControl.updateMany=async(query,patch)=>{
  if(broken&&patch.$set.last_green_dispatched_at)throw Object.assign(new Error('down'),{name:'Base44Error',status:500});
  return original(query,patch);
 };
 const transport=async()=>({messageId:'green-'+(++sends)});
 await drainWhatsAppOutbox(x.invocation(),{wakeReason:'outbox_create',transport});
 assert.equal(sends,0);
 assert.equal(x.jobs[0].status,'queued');
 assert.equal(x.control.lease_owner,'');
 broken=false;
 await drainWhatsAppOutbox(x.invocation(),{wakeReason:'watchdog',transport});
 assert.equal(sends,1);
 assert.equal(x.jobs[0].status,'accepted');
});

test('an error before the provider request is retried; a lost provider answer is not',async()=>{
 const job={chat_id:'972501234567@c.us',message_type:'document',file_uri:'private/x',status:'sending'};
 const broken={asServiceRole:{integrations:{Core:{CreateFileSignedUrl:async()=>{throw new Error('storage');}}}}};
 const before=await sendWhatsAppTransport(job,'green',broken).catch(e=>e);
 assert.equal(classifyWhatsAppError(before,1).status,'retry_wait');
 assert.equal(classifyWhatsAppError(before,6).status,'failed');
 const text={...job,message_type:'text',message_text:'hi'};
 globalThis.fetch=async()=>{throw Object.assign(new Error('t'),{name:'TimeoutError'});};
 const lost=await sendWhatsAppTransport(text,'green',broken).catch(e=>e);
 assert.equal(classifyWhatsAppError(lost,1).status,'unknown');
 const answer=status=>async()=>({ok:false,status,headers:{get:()=>''},json:async()=>({})});
 globalThis.fetch=answer(525);
 assert.equal(classifyWhatsAppError(await sendWhatsAppTransport(text,'green',broken).catch(e=>e),1).status,'retry_wait');
 globalThis.fetch=answer(500);
 assert.equal(classifyWhatsAppError(await sendWhatsAppTransport(text,'green',broken).catch(e=>e),1).status,'unknown');
 globalThis.fetch=answer(400);
 assert.equal(classifyWhatsAppError(await sendWhatsAppTransport(text,'green',broken).catch(e=>e),1).status,'failed');
});

const T=Date.parse('2027-01-10T08:00:00Z'),NOW=T+10*60_000;
const iso=ms=>new Date(ms).toISOString();
const recovery={green_unknown_recovery_enabled:true,green_unknown_recovery_started_at:'2026-12-13T19:12:00.000Z'};
function lostSend(extra={}){
 const x=fixture();
 x.jobs.push({id:'lost',status:'unknown',provider:'green',message_type:'text',chat_id:'972501234567@c.us',
  message_text:'reminder',created_date:iso(T-1000),send_started_at:iso(T),transport_started_at:iso(T),
  attempt_count:1,provider_message_id:'',...extra},
 {id:'control-job',status:'accepted',provider:'green',chat_id:'972507654321@c.us',message_text:'other',
  created_date:iso(T-60_000),completed_at:iso(T+20_000),provider_message_id:'CONTROL1234567890ABC'});
 return x;
}
const control={type:'outgoing',sendByApi:true,typeMessage:'textMessage',textMessage:'other',chatId:'972507654321@c.us',
 idMessage:'CONTROL1234567890ABC',timestamp:T/1000+20,statusMessage:'read'};
const settle=(x,journal,queue=[],now=NOW)=>reconcileUnknownGreenSends(x.invocation(),recovery,
 {now,getHistory:async()=>journal,getQueue:async()=>queue});

test('a message Green has no trace of returns to the queue as the same job',async()=>{
 const x=lostSend();
 assert.equal((await settle(x,[control])).requeued,1);
 assert.equal(x.jobs[0].status,'retry_wait');
 assert.equal(x.jobs.length,2);
 const crashed=lostSend({transport_started_at:'',message_type:'document',message_text:''});
 assert.equal((await settle(crashed,[control])).requeued,1);
});
test('any doubt keeps the message unknown and unsent',async()=>{
 const other={...control,chatId:'972501234567@c.us',idMessage:'UNEXPLAINED123456789',textMessage:'different',timestamp:T/1000+5};
 const cases=[
  ['empty journal',lostSend(),[],[]],
  ['journal without a known message',lostSend(),[{...control,idMessage:'SOMETHINGELSE1234567'}],[]],
  ['unexplained message to the same chat',lostSend(),[control,other],[]],
  ['still waiting in the Green queue',lostSend(),[control],[{type:'sendMessage',body:{chatId:'972501234567@c.us'}}]],
  ['unreadable Green queue entry',lostSend(),[control],[{type:'other'}]],
  ['owner already alerted',lostSend({review_alert_sent_at:iso(T)}),[control],[]],
  ['attempts exhausted',lostSend({attempt_count:6}),[control],[]]
 ];
 for(const [name,x,journal,queue] of cases){
  assert.equal((await settle(x,journal,queue)).requeued,0,name);
  assert.equal(x.jobs[0].status,'unknown',name);
 }
 const young=lostSend();
 assert.equal((await settle(young,[control],[],T+4*60_000)).checked,0);
});
test('messages handled by hand on 27 December 2026 can never be sent by recovery',async()=>{
 const day=Date.parse('2026-12-27T08:41:40Z');
 const x=lostSend({created_date:iso(day),send_started_at:iso(day),transport_started_at:''});
 x.jobs[1].completed_at=iso(day+30_000);
 const result=await settle(x,[{...control,timestamp:day/1000}],[],day+7*60*60_000/2);
 assert.equal(result.checked,1);
 assert.equal(x.jobs[0].status,'unknown');
});
test('a message Green shows as read long after the attempt is recognised as delivered',async()=>{
 const x=lostSend();
 const hit={...control,chatId:'972501234567@c.us',textMessage:'reminder',idMessage:'DELIVERED1234567890A',timestamp:T/1000+400};
 assert.equal((await settle(x,[control,hit])).reason,'accepted');
 assert.equal(x.jobs[0].provider_message_id,'DELIVERED1234567890A');
});
test('several lost messages share one journal read, through the host that sends',async()=>{
 const x=lostSend();x.jobs.push({...x.jobs[0],id:'lost-2',chat_id:'972502222222@c.us'});
 const urls=[];
 globalThis.fetch=async url=>{urls.push(String(url));return {ok:true,json:async()=>String(url).includes('lastOutgoing')?[control]:[]};};
 const result=await reconcileUnknownGreenSends(x.invocation(),recovery,{now:NOW});
 assert.equal(result.requeued,2);
 assert.equal(urls.length,2);
 assert.ok(urls.every(url=>url.startsWith('https://api.green-api.com/waInstance')));
});

async function runScheduled(getEventService){
 const js=esbuild.transformSync(fs.readFileSync('base44/functions/processScheduledPushNotifications/entry.ts','utf8'),
  {loader:'ts',format:'cjs',target:'es2022'}).code;
 const pending={id:'p1',condition_type:'supplier_still_pending',related_event_service_id:'svc',related_supplier_id:'a',is_sent:false,data:'{}'};
 const client={auth:{me:async()=>({role:'admin'})},asServiceRole:{entities:{User:{list:async()=>[]},
  EventService:{get:getEventService},
  PendingPushNotification:{update:async(id,patch)=>Object.assign(pending,patch),deleteMany:async()=>({})}}}};
 let handler;const module={exports:{}};
 vm.runInNewContext(js,{module,exports:module.exports,Deno:{env:{get:()=>null},serve:fn=>{handler=fn;}},
  Response:{json:data=>data},console:{log(){},warn(){},error(){}},
  require:path=>{
   if(path.startsWith('npm:@base44/sdk'))return {createClientFromRequest:()=>client};
   if(path.endsWith('/rateLimitRetry.ts'))return {withRateLimitRetry:value=>value};
   if(path.endsWith('eventReadiness.ts'))return {readAll:async()=>[pending]};
   if(path.endsWith('outboundDelivery.ts'))return {drainDeferredOutbound:async()=>{}};
   if(path.endsWith('quietHours.ts'))return {isShabbat:()=>false};
   return {};
  }});
 await handler({});
 return pending.is_sent;
}
test('a failed condition check keeps the reminder waiting; a deleted record closes it',async()=>{
 assert.equal(await runScheduled(async()=>{throw limited();}),false);
 assert.equal(await runScheduled(async()=>{throw Object.assign(new Error('gone'),{status:404});}),true);
});
