import test from 'node:test';
import assert from 'node:assert/strict';
import {nextReminderAttempt} from '../base44/shared/reminderCadence.ts';
import {parseGreenDeliveryEvent,storeGreenDeliveryEvent,shouldApplyGreenDelivery} from '../base44/shared/greenDeliveryTracking.ts';
const now=Date.parse('2026-12-14T12:00:00Z');
const raw={typeWebhook:'outgoingMessageStatus',instanceData:{typeInstance:'whatsapp',idInstance:1234567890},sendByApi:true,idMessage:'1234567890abcdef1234',chatId:'972500000000@c.us',status:'delivered',timestamp:now/1000};
test('latest reminder controls cadence regardless of row order',()=>{
 const rows=[{created_date:new Date(now-86400000*3).toISOString(),reminder_count:0},{created_date:new Date(now-3600000).toISOString(),reminder_count:2}];
 assert.equal(nextReminderAttempt(rows,()=>true,{now}).due,false);
 assert.equal(nextReminderAttempt(rows,()=>true,{now:now+86400000}).version,3);
 assert.equal(nextReminderAttempt(rows,()=>true,{now:now+86400000,maxReminders:2}).due,false);
 assert.equal(nextReminderAttempt(rows,()=>true,{now:now+86400000,intervalValue:0}).due,false);
});
test('delivery validates instance and API origin',()=>{
 assert.equal(parseGreenDeliveryEvent(raw,'1234567890',now).status,'delivered');
 assert.equal(parseGreenDeliveryEvent(raw,'9999999999',now),null);
 assert.equal(parseGreenDeliveryEvent({...raw,sendByApi:false},'1234567890',now),null);
});
test('read cannot regress to failed',()=>{
 assert.equal(shouldApplyGreenDelivery({provider_delivery_status:'read'},{status:'failed',observedAt:new Date(now).toISOString()}),false);
});
test('delivery only writes matching accepted job and never requeues',async()=>{
 const receipt=parseGreenDeliveryEvent(raw,'1234567890',now);
 const job={id:'job',provider:'green',status:'accepted',chat_id:raw.chatId,provider_message_id:raw.idMessage};
 let patch;
 const client={asServiceRole:{entities:{WhatsAppOutbox:{filter:async()=>[job],updateMany:async(q,p)=>{patch=p.$set;return {updated:1}}}}}};
 assert.equal((await storeGreenDeliveryEvent(client,receipt)).stored,true);
 assert.equal(patch.provider_delivery_status,'delivered');
 assert.equal(patch.status,undefined);
 job.chat_id='other';
 assert.equal((await storeGreenDeliveryEvent(client,receipt)).stored,false);
});
