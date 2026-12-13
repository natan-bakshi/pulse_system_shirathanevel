// Conservative Green-API journal reconciliation for NEW ambiguous sends only.
// One read per existing watchdog run. Never infer non-delivery from absence
// in the journal: Green may publish history up to two minutes late.
import {greenApiOrigin} from './greenWebhookSettingsAudit.ts';
import {syncWhatsAppStatus} from './whatsappQueueWorker.ts';

const MAX_AGE_MS=6*60*60_000;
const MIN_AGE_MS=150_000;
const RECHECK_MS=9*60_000;
const MAX_CHECKS=8;
const JOURNAL_COUNT=60;

function epoch(value:any):number {
  const parsed=Date.parse(String(value||''));
  return Number.isFinite(parsed)?parsed:0;
}
function entryText(message:any):string {
  if(message?.typeMessage==='interactiveButtons')
    return typeof message?.interactiveButtons?.contentText==='string'
      ?message.interactiveButtons.contentText:'';
  if(message?.typeMessage==='extendedTextMessage')
    return typeof message?.extendedTextMessage?.text==='string'
      ?message.extendedTextMessage.text:'';
  if(message?.typeMessage==='textMessage')
    return typeof message?.textMessage==='string'?message.textMessage:'';
  return '';
}
// A signed assignment is identified by the TWO immutable HMAC-origin
// button IDs (plus Green's optional office URL button), not by text alone.
// The worker will recheck the HMAC, source revision and recipient BEFORE
// reusing any signed payload after a confirmed provider failure.
function signedInteractiveMatches(job:any,message:any):boolean {
  if(!job?.interactive_button_bindings_json||job?.interactive_v2_button_bindings_json||
    message?.typeMessage!=='interactiveButtons')return false;
  let snapshot:any;
  try{snapshot=JSON.parse(job.interactive_button_bindings_json);}catch{return false;}
  if(snapshot?.version!==1||snapshot.jobId!==job.id||
    snapshot.chatId!==job.chat_id||snapshot.provider!=='green'||
    snapshot.senderAccountId!==job.sender_account_id||
    snapshot.eventServiceId!==job.event_service_id||
    snapshot.supplierId!==job.supplier_id||
    snapshot.revision!==job.assignment_revision||
    typeof snapshot.snapshotMac!=='string'||snapshot.snapshotMac.length<32||
    !Array.isArray(snapshot.buttons)||snapshot.buttons.length!==2)
    return false;
  const buttons=message.interactiveButtons?.buttons;
  if(!Array.isArray(buttons)||buttons.length<2||buttons.length>3)return false;
  const ids=buttons.map((b:any)=>b?.buttonId);
  if(ids.some((id:any)=>typeof id!=='string')||new Set(ids).size!==ids.length)return false;
  if(!snapshot.buttons.every((b:any)=>typeof b.buttonId==='string'&&
    /^wa1_[A-Za-z0-9_-]{22}$/.test(b.buttonId)&&
    typeof b.label==='string'&&
    buttons.filter((actual:any)=>actual.type==='reply'&&
      actual.buttonId===b.buttonId&&actual.buttonText===b.label).length===1))
    return false;
  if(buttons.length===3&&!buttons.some((b:any)=>
    b.type==='url'&&b.buttonId==='contact_office'))return false;
  return true;
}
// The entire surrounding time window must be present for an automatic retry.
// A provider "failed" journal entry is affirmative evidence of a failed
// transport, but a missing entry, HTTP 429 or incomplete history is NOT.
export function classifyGreenUnknownHistory(job:any,history:any[]):{kind:string;messageId:string} {
  const unresolved={kind:'inconclusive',messageId:''};
  if(!Array.isArray(history)||!history.length||job?.message_type!=='text')return unresolved;
  const sentAt=epoch(job.transport_started_at);
  if(!sentAt||!String(job.message_text||'')||!String(job.chat_id||''))return unresolved;
  const start=Math.floor(sentAt/1000);
  const matching=history.filter((item:any)=>{
    const at=Number(item?.timestamp);
    return item?.type==='outgoing'&&item?.sendByApi===true&&
      item?.chatId===job.chat_id&&
      Number.isFinite(at)&&at>=start-10&&at<=start+90&&
      entryText(item)===job.message_text&&
      /^[A-Za-z0-9_-]{16,180}$/.test(String(item?.idMessage||''));
  });
  // Two indistinguishable messages in the same time window cannot be
  // safely attributed to one Outbox attempt.
  if(matching.length!==1)return unresolved;
  const hit=matching[0];
  const signed=Boolean(job.interactive_button_bindings_json||
    job.interactive_v2_button_bindings_json);
  if(signed?!signedInteractiveMatches(job,hit):
    !['textMessage','extendedTextMessage'].includes(hit.typeMessage))
    return unresolved;
  if(['sent','delivered','read'].includes(hit.statusMessage))
    return {kind:'accepted',messageId:String(hit.idMessage)};
  if(hit.statusMessage!=='failed')return unresolved;
  // The 60 most recent records must reach BEFORE this attempted send.
  // Otherwise another successful message might have fallen off the page.
  const timestamps=history.map((m:any)=>Number(m?.timestamp))
    .filter((v:number)=>Number.isFinite(v));
  if(!timestamps.length||Math.min(...timestamps)>start-10)return unresolved;
  return {kind:'failed',messageId:String(hit.idMessage)};
}

async function greenHistory(job:any):Promise<any[]> {
  const instance=Deno.env.get('GREEN_API_INSTANCE_ID')||'';
  const token=Deno.env.get('GREEN_API_TOKEN')||'';
  if(!/^[0-9]{5,20}$/.test(instance)||!token)throw Error('green_credentials_missing');
  const response=await fetch(greenApiOrigin(Deno.env.get('GREEN_API_URL'))+'/waInstance'+instance+
    '/getChatHistory/'+token,{
      method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({chatId:job.chat_id,count:JOURNAL_COUNT}),
      signal:AbortSignal.timeout(7000)
    });
  if(!response.ok)throw Error(response.status===429?'green_rate_limited':'green_journal_unavailable');
  const data=await response.json();
  if(!Array.isArray(data))throw Error('green_journal_invalid');
  return data;
}

export async function reconcileUnknownGreenSends(client:any,control:any,options:any={}) {
  const now=Number.isFinite(options.now)?options.now:Date.now();
  const launchAt=epoch(control?.green_unknown_recovery_started_at);
  if(control?.green_unknown_recovery_enabled!==true||!launchAt)
    return {checked:0,reason:'disabled'};
  const db=client.asServiceRole.entities.WhatsAppOutbox;
  const rows=await db.filter({status:'unknown'},'-created_date',40,0,[
    'id','status','provider','requested_provider','chat_id','message_type',
    'message_text','created_date','transport_started_at','send_started_at',
    'attempt_count','max_attempts','unknown_reconcile_last_checked_at',
    'unknown_reconcile_checks','sender_account_id','source_type','event_service_id',
    'supplier_id','in_app_notification_id','client_message_delivery_id',
    'card_setup_request_id','expires_at','provider_message_id','archived','interactive_button_bindings_json','interactive_v2_button_bindings_json'
  ]);
  const candidate=rows.find((job:any)=>{
    const created=epoch(job.created_date);
    const count=Number(job.unknown_reconcile_checks||0);
    return created>=launchAt&&epoch(job.transport_started_at)>0&&now-epoch(job.transport_started_at)>=MIN_AGE_MS&&
      now-created<=MAX_AGE_MS&&count<MAX_CHECKS&&
      job.provider==='green'&&
      job.archived!==true&&!job.provider_message_id&&job.message_type==='text'&&
      /^[1-9][0-9]{7,14}@c\.us$/.test(job.chat_id||'')&&
      String(job.message_text||'').length>0&&
      (!job.sender_account_id||job.sender_account_id===Deno.env.get('GREEN_API_INSTANCE_ID'))&&
      (!job.expires_at||epoch(job.expires_at)>now)&&
      now-epoch(job.unknown_reconcile_last_checked_at)>=RECHECK_MS;
  });
  if(!candidate)return {checked:0,reason:'no_eligible_new_unknown'};
  const previous=candidate.unknown_reconcile_last_checked_at||'';
  const locked=await db.updateMany({
    id:candidate.id,status:'unknown',
    unknown_reconcile_last_checked_at:previous||{$in:[null,'']}
  },{$set:{unknown_reconcile_last_checked_at:new Date(now).toISOString()},
     $inc:{unknown_reconcile_checks:1}});
  if(locked?.updated!==1)return {checked:0,reason:'claimed_elsewhere'};
  let journal:any[];
  try {
    journal=options.getHistory?await options.getHistory(candidate):await greenHistory(candidate);
  }catch(error){
    console.warn('[WhatsAppReconcile] Green history check unavailable:',
      'provider_read_failed');
    return {checked:1,reason:'provider_unavailable'};
  }
  const verdict=classifyGreenUnknownHistory(candidate,journal);
  // Never attribute a journal receipt already associated with another job.
  if(verdict.messageId){
    const owners=await db.filter({provider_message_id:verdict.messageId},'-created_date',2);
    if(owners.some((row:any)=>row.id!==candidate.id))
      return {checked:1,reason:'receipt_already_owned'};
    const peers=await db.filter({chat_id:candidate.chat_id,message_text:candidate.message_text,
      created_date:{$gte:new Date(epoch(candidate.created_date)-6*60*60_000).toISOString()}},
      '-created_date',40);
    if(peers.length>=40||peers.some((row:any)=>row.id!==candidate.id&&
      Math.abs(epoch(row.transport_started_at||row.send_started_at)-epoch(candidate.transport_started_at||candidate.send_started_at))<=120_000))
      return {checked:1,reason:'ambiguous_peer'};
  }
  if(verdict.kind==='inconclusive')return {checked:1,reason:'not_proven'};
  const lastStatusAt=new Date(now).toISOString();
  const maximum=Math.max(1,Math.min(3,Number(candidate.max_attempts||3)));
  const terminal=verdict.kind==='failed'&&Number(candidate.attempt_count||0)>=maximum;
  const status=verdict.kind==='accepted'?'accepted':terminal?'failed':'retry_wait';
  const patch:any={
    status,last_status_at:lastStatusAt,
    ...(status==='accepted'?{
      provider_message_id:verdict.messageId,error_code:0,
      last_error:'Green journal confirms original provider acceptance',
      completed_at:lastStatusAt
    }:status==='retry_wait'?{
      // SAME Outbox ID and SAME frozen message/buttons. Existing worker
      // checks business relevance and preserves pacing and attempt limits.
      available_at:lastStatusAt,
      green_journal_failed_message_id:verdict.messageId,
      last_error:'Green journal explicitly reports failed; queued safe retry',
      error_code:502
    }:{
      last_error:'Green journal explicitly failed; retry limit reached',
      error_code:502,completed_at:lastStatusAt
    })
  };
  const changed=await db.updateMany({
    id:candidate.id,status:'unknown',
    unknown_reconcile_last_checked_at:lastStatusAt
  },{$set:patch});
  if(changed?.updated!==1)return {checked:1,reason:'status_changed'};
  if(status!=='retry_wait'){
    await syncWhatsAppStatus(client,{...candidate,...patch},status,
      status==='accepted'?verdict.messageId:'');
  }
  return {checked:1,reason:status,queuedRetry:status==='retry_wait'};
}
