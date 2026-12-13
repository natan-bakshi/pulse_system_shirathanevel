// Green API status receipts are NOT outbound send commands.
// A provider-accepted Outbox job stays "accepted" even after a later
// WhatsApp failure: provider delivery state is tracked separately.
const POSITIVE={sent:1,delivered:2,read:3};
const FAILURE=new Set(['failed','noAccount','notInGroup','suspended','yellowCard']);
const ID=/^[A-Za-z0-9_-]{16,180}$/;
const CHAT=/^[1-9][0-9]{6,25}@(c\.us|g\.us|lid)$/;

export function parseGreenDeliveryEvent(raw,expectedInstance,now=Date.now()) {
  if(!raw||raw.typeWebhook!=='outgoingMessageStatus'||
    raw.instanceData?.typeInstance!=='whatsapp'||
    String(raw.instanceData?.idInstance)!==String(expectedInstance||'')||
    !/^[0-9]{5,20}$/.test(String(expectedInstance||''))||
    raw.sendByApi!==true||
    !ID.test(String(raw.idMessage||''))||
    !CHAT.test(String(raw.chatId||'')))return null;
  const status=String(raw.status||'');
  if(!POSITIVE[status]&&!FAILURE.has(status))return null;
  const timestamp=Number(raw.timestamp);
  if(!Number.isSafeInteger(timestamp)||timestamp<1577836800||
     timestamp*1000>now+10*60_000)return null;
  return {idMessage:String(raw.idMessage),chatId:String(raw.chatId),
    status,observedAt:new Date(timestamp*1000).toISOString()};
}

export function shouldApplyGreenDelivery(current,next) {
  if(!current||!next)return false;
  const previous=String(current.provider_delivery_status||'');
  const incoming=String(next.status||'');
  const oldAt=Date.parse(String(current.provider_delivery_updated_at||''));
  const newAt=Date.parse(String(next.observedAt||''));
  if(!Number.isFinite(newAt))return false;
  if(previous===incoming)return false;
  // Read/delivered evidence must not be demoted by delayed status webhooks.
  if(previous==='read'||(previous==='delivered'&&
      (incoming==='sent'||FAILURE.has(incoming))))return false;
  if(POSITIVE[previous] && POSITIVE[incoming] &&
    POSITIVE[incoming]<POSITIVE[previous])return false;
  if(Number.isFinite(oldAt)&&oldAt>newAt)return false;
  // After a provider negative, a positive "sent" alone is not proof of recovery.
  if(FAILURE.has(previous)&&incoming==='sent')return false;
  return true;
}
export async function storeGreenDeliveryEvent(client,receipt,options={}) {
  const db=client?.asServiceRole?.entities?.WhatsAppOutbox;
  if(!db||!receipt)return {stored:false,reason:'invalid'};
  // Query by immutable provider ID, not message text or user-supplied source.
  const found=await db.filter({provider_message_id:receipt.idMessage},
    '-created_date',3,0,
    ['id','provider','requested_provider','provider_message_id','chat_id',
      'status','provider_delivery_status','provider_delivery_updated_at']);
  if(found.length!==1)return {stored:false,reason:'unmatched_or_ambiguous'};
  let job=found[0];
  if(job.provider!=='green'||job.status!=='accepted'||
    job.chat_id!==receipt.chatId)return {stored:false,reason:'origin_mismatch'};
  for(let attempt=0;attempt<2;attempt++){
    if(!shouldApplyGreenDelivery(job,receipt))
      return {stored:false,reason:'already_current'};
    const oldStatus=String(job.provider_delivery_status||'');
    const oldAt=String(job.provider_delivery_updated_at||'');
    const change=await db.updateMany({
      id:job.id,status:'accepted',provider:'green',
      provider_message_id:receipt.idMessage,chat_id:receipt.chatId,
      provider_delivery_status:oldStatus||{$in:[null,'']},
      provider_delivery_updated_at:oldAt||{$in:[null,'']}
    },{$set:{
      provider_delivery_status:receipt.status,
      provider_delivery_updated_at:receipt.observedAt,
      provider_delivery_source:options.source==='journal'?'green_journal':'green_webhook'
    }});
    if(change?.updated===1)return {stored:true,reason:'updated'};
    // Concurrent receipt: recheck and do not overwrite a newer state.
    job=await db.get(job.id);
    if(job.provider_message_id!==receipt.idMessage||
       job.status!=='accepted'||job.chat_id!==receipt.chatId)
      return {stored:false,reason:'changed'};
  }
  return {stored:false,reason:'concurrent'};
}
export async function recordGreenDeliveryWebhook(client,raw,instance,now=Date.now()){
  const receipt=parseGreenDeliveryEvent(raw,instance,now);
  if(!receipt)return {stored:false,reason:'invalid'};
  return storeGreenDeliveryEvent(client,receipt);
}
