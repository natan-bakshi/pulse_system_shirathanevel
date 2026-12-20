import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Location, Zmanim, HDate, isAssurBemlacha } from '@hebcal/core';
import { resolveHolyDayDelay, resolveNotificationDelay, nextAllowedOutboundTime, assertHolyDaySendAllowed } from '../base44/shared/quietHours.ts';
import { deferOutboundIfRestricted, drainDeferredOutbound } from '../base44/shared/outboundDelivery.ts';

const at=s=>new Date(s);
const loc=Location.lookup('Jerusalem');
const delay=s=>resolveHolyDayDelay(at(s));
test('Israel calendar and conservative time hold: Friday, Saturday, midweek festivals and weekdays',()=>{
 for(const dt of [
  '2026-12-18T14:00Z','2026-12-19T12:00Z', // winter candle lighting before 16:00 Israel
  '2027-06-12T17:15Z', // summer after the old fixed 20:00 Israel cutoff
  '2026-09-21T10:00Z','2026-04-02T10:00Z','2026-04-08T10:00Z',
  '2026-05-22T10:00Z','2026-10-03T10:00Z'
 ])assert.equal(delay(dt).shouldDelay,true,dt);
 for(const dt of ['2026-12-20T12:00Z','2026-12-18T11:00Z','2026-04-05T10:00Z','2026-03-03T10:00Z','2026-05-24T10:00Z'])
  assert.equal(delay(dt).shouldDelay,false,dt);
});
test('Rosh Hashanah and consecutive Friday holiday/Shabbat release after the final day only',()=>{
 const start=delay('2026-09-11T15:10Z');
 assert.equal(start.shouldDelay,true);
 assert.equal(start.scheduledFor.toISOString().slice(0,10),'2026-09-13');
 assert.equal(delay('2026-09-12T20:00Z').scheduledFor.toISOString(),start.scheduledFor.toISOString());
 assert.equal(delay('2026-09-13T16:00Z').scheduledFor.toISOString(),start.scheduledFor.toISOString());
 assert.equal(resolveHolyDayDelay(start.scheduledFor).shouldDelay,false);
 const shavuot=delay('2026-05-22T10:00Z');
 assert.equal(shavuot.scheduledFor.toISOString().slice(0,10),'2026-05-23');
 assert.equal(resolveHolyDayDelay(shavuot.scheduledFor).shouldDelay,false);
});
test('recipient opt-outs and manual checkQuietHours=false cannot bypass the global holy-day rule',()=>{
 const now=at('2026-09-21T08:00Z');
 for(const user of [null,{respect_shabbat:false,quiet_hours_enabled:false},{role:'admin'},{user_type:'client'}]){
  const d=resolveNotificationDelay(user,{checkQuietHours:false},now);
  assert.equal(d.shouldDelay,true);assert.equal(d.reason,'shabbat_or_holiday');
 }
 assert.equal(resolveNotificationDelay({quiet_hours_enabled:false},{checkQuietHours:false},at('2026-12-20T08:00Z')).shouldDelay,false);
 assert.equal(nextAllowedOutboundTime('2026-12-19T08:00Z',at('2026-12-17T08:00Z')).toISOString(),delay('2026-12-19T08:00Z').scheduledFor.toISOString());
 assert.throws(()=>assertHolyDaySendAllowed(now),e=>e.outboundDeferredUntil===delay(now).scheduledFor.toISOString()&&e.deliveryUncertain===false);
});
test('calendar and cutoffs checked against installed Hebcal for every day across 2025–2031',()=>{
 let holy=0;
 for(let ms=Date.UTC(2025,0,1,12);ms<Date.UTC(2032,0,1,12);ms+=86400000){
  const d=new Date(ms);
  const benchmark=isAssurBemlacha(d,loc,false);
  assert.equal(resolveHolyDayDelay(d).shouldDelay,benchmark,d.toISOString());
  if(!benchmark)continue;
  holy++;
  const prev=new Date(ms-86400000);
  const start=new Zmanim(loc,new HDate(prev),false).sunset().getTime()-40*60000;
  assert.equal(resolveHolyDayDelay(new Date(start)).shouldDelay,true,'candle lighting '+d.toISOString());
  const end=new Zmanim(loc,new HDate(d),false).sunset().getTime()+72*60000;
  assert.equal(resolveHolyDayDelay(new Date(end-1000)).shouldDelay,true,'72-minute guard '+d.toISOString());
 }
 assert.ok(holy>350);
});
function fixture(){
 const rows=[],sent=[];
 const matches=(r,q)=>Object.entries(q).every(([k,v])=>v&&typeof v==='object'?r[k]<=v.$lte:r[k]===v);
 const api={
  create:async data=>{const row={id:'job-'+rows.length,...data};rows.push(row);return row;},
  filter:async q=>rows.filter(r=>matches(r,q)).map(r=>({...r})),
  updateMany:async(q,op)=>{const found=rows.filter(r=>matches(r,q));found.forEach(r=>Object.assign(r,op.$set));return {updated:found.length};}
 };
 return {rows,sent,client:{asServiceRole:{entities:{DeferredOutboundMessage:api},integrations:{Core:{SendEmail:async p=>{sent.push(p);return {success:true};}}},functions:{invoke:async(n,p)=>{sent.push({n,p});return {data:{success:true,push:{successCount:1}}};}}}}};
}
test('durable email and Firebase deferral does not contact provider and drains exactly once after holiday',async()=>{
 const f=fixture(), blocked=at('2026-09-12T09:00Z');
 const a=await deferOutboundIfRestricted(f.client,'email',{to:'qa@example.test',subject:'test',body:'test'},{},blocked);
 const b=await deferOutboundIfRestricted(f.client,'firebase',{userIds:['synthetic'],title:'test',body:'test'},{},blocked);
 assert.equal(a.scheduled,true);assert.equal(b.scheduled_for,a.scheduled_for);assert.equal(f.sent.length,0);
 assert.equal((await drainDeferredOutbound(f.client,()=>blocked)).processed,0);
 assert.equal(f.rows.every(r=>r.status==='pending'),true);
 const release=at(a.scheduled_for);
 await Promise.all([drainDeferredOutbound(f.client,()=>release),drainDeferredOutbound(f.client,()=>release)]);
 assert.equal(f.sent.length,2);assert.equal(f.rows.every(r=>r.status==='accepted'),true);
 assert.equal(f.sent.find(x=>x.n)?.p.sendWhatsApp,false);
 await drainDeferredOutbound(f.client,()=>release);assert.equal(f.sent.length,2);
});
test('true security/payment link expiration remains enforced, never replay unknown outcome',async()=>{
 const f=fixture(), blocked=at('2026-09-12T09:00Z');
 const a=await deferOutboundIfRestricted(f.client,'email',{to:'qa@example.test',subject:'expired link'}, {expiresAt:'2026-09-12T12:00Z'},blocked);
 const b=await deferOutboundIfRestricted(f.client,'email',{to:'qa@example.test',subject:'uncertain'}, {},blocked);
 f.client.asServiceRole.integrations.Core.SendEmail=async()=>{f.sent.push('attempt');throw Error('lost response');};
 const release=at(a.scheduled_for);
 await drainDeferredOutbound(f.client,()=>release);
 assert.equal(f.rows[0].status,'expired');assert.equal(f.rows[1].status,'unknown');assert.equal(f.sent.length,1);
 await drainDeferredOutbound(f.client,()=>release);assert.equal(f.sent.length,1);
});
test('all application-level provider entrypoints are centralized and daily producer does not drop Sabbath reminders',()=>{
 const files=fs.readdirSync('base44/functions',{withFileTypes:true}).filter(x=>x.isDirectory()).map(x=>'base44/functions/'+x.name+'/entry.ts');
 for(const file of files){
  if(!fs.existsSync(file))continue;
  const s=fs.readFileSync(file,'utf8');
  assert.doesNotMatch(s,/\.integrations\.Core\.SendEmail\(|https:\/\/onesignal\.com\/api\/v1\/notifications/,file);
 }
 const daily=fs.readFileSync('base44/functions/dailyScheduledNotifications/entry.ts','utf8');
 assert.doesNotMatch(daily,/if\s*\(isShabbat\(\)\)/);
 const wa=fs.readFileSync('base44/shared/whatsappOutbox.ts','utf8');
 assert.match(wa,/available_at: nextAllowedOutboundTime/);
 const worker=fs.readFileSync('base44/shared/whatsappQueueWorker.ts','utf8');
 assert.match(worker,/holy_day_defer/);assert.match(worker,/outboundDeferredUntil/);
});

test('OneSignal transport is queued with complete data and releases exactly once, never claims sent while delayed',async t=>{
 const {sendOneSignalOrDefer}=await import('../base44/shared/outboundDelivery.ts');
 t.mock.timers.enable({apis:['Date'],now:at('2026-09-12T09:00Z')});
 const f=fixture(), prior=globalThis.fetch;let calls=0;const mirrors=[];
 f.client.asServiceRole.entities.InAppNotification={update:async(id,patch)=>mirrors.push({id,patch})};
 globalThis.fetch=async(_url,opts)=>{calls++;assert.deepEqual(JSON.parse(opts.body).include_subscription_ids,['synthetic-subscription']);return Response.json({id:'synthetic-onesignal',recipients:1});};
 globalThis.Deno={env:{get:()=> 'synthetic-credential'}};
 try{
  const res=await sendOneSignalOrDefer(f.client,{app_id:'synthetic-app',include_subscription_ids:['synthetic-subscription'],contents:{he:'test'}},['notification-synthetic']);
  const body=await res.json();assert.equal(body.scheduled,true);assert.equal(body.id,undefined);assert.equal(calls,0);
  assert.equal(f.rows[0].payload_json.includes('synthetic-credential'),false);
  await drainDeferredOutbound(f.client,()=>at(body.scheduled_for));
  assert.equal(calls,1);assert.equal(f.rows[0].status,'accepted');assert.equal(f.rows[0].payload_json,'{}');
  assert.deepEqual(mirrors,[{id:'notification-synthetic',patch:{push_sent:true}}]);
  await drainDeferredOutbound(f.client,()=>at(body.scheduled_for));assert.equal(calls,1);
 }finally{globalThis.fetch=prior;delete globalThis.Deno;}
});
