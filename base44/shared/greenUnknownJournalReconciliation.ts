// Settles sends whose HTTP outcome was lost, from Green's own records.
// Found in the journal: mark accepted. Proven absent from both the journal and
// Green's send queue: return the SAME job to the queue. Anything in between
// stays UNKNOWN and is escalated to the owner; it is never sent again.
import {syncWhatsAppStatus} from './whatsappQueueWorker.ts';
import {NOT_SENT_CODE,PROVEN_UNSENT_MAX_ATTEMPTS} from './whatsappRetryProof.ts';

const MAX_AGE_MS=6*60*60_000;
// Old enough for the first look to be decisive.
const MIN_AGE_MS=5*60_000;
const RECHECK_MS=9*60_000;
const MAX_CHECKS=8;
const JOURNAL_MINUTES=1440;
const JOURNAL_MS=JOURNAL_MINUTES*60_000;
// Green publishes journal entries up to two minutes late.
const JOURNAL_LAG_MS=180_000;
// Same host as the sender and the quote lookup. Reads through the instance
// host from GREEN_API_URL failed on every attempt, so nothing was settled.
const GREEN_API_BASE='https://api.green-api.com';
// Earlier unresolved messages were already handled by hand (owner, 2026-12-27)
// and must never be sent by this mechanism.
const RESEND_SINCE=Date.parse('2026-12-27T15:00:00Z');

function epoch(value:any):number {
  const parsed=Date.parse(String(value||''));
  return Number.isFinite(parsed)?parsed:0;
}
// A worker that died mid-send leaves only the time it claimed the job.
const attemptAt=(job:any)=>epoch(job?.transport_started_at)||epoch(job?.send_started_at);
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
// The entry time is Green's LAST action on the message (delivered, read), so
// it may be much later than our attempt; uniqueness and receipt ownership,
// checked by the caller, keep the attribution exact.
export function classifyGreenUnknownHistory(job:any,history:any[]):{kind:string;messageId:string} {
  const unresolved={kind:'inconclusive',messageId:''};
  if(!Array.isArray(history)||!history.length||job?.message_type!=='text')return unresolved;
  const sentAt=attemptAt(job);
  if(!sentAt||!String(job.message_text||'')||!String(job.chat_id||''))return unresolved;
  const start=Math.floor(sentAt/1000);
  const matching=history.filter((item:any)=>{
    const at=Number(item?.timestamp);
    return item?.type==='outgoing'&&item?.sendByApi===true&&
      item?.chatId===job.chat_id&&
      Number.isFinite(at)&&at>=start-10&&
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
  // Text-only matching can recognize acceptance, never authorize a retry:
  // another API caller may send the identical text, and Green does not
  // provide an attempt-level reference when our HTTP response was lost.
  // Signed replay is likewise only allowed after exact frozen button identity.
  // A negative journal status is useful only with an original authenticated
  // provider receipt, which an UNKNOWN HTTP attempt lacks.
  if(hit.statusMessage==='failed')return unresolved;
  if(['sent','delivered','read'].includes(hit.statusMessage))
    return {kind:'accepted',messageId:String(hit.idMessage)};
  return unresolved;
}

async function greenRead(method:string,query=''):Promise<any[]> {
  const instance=Deno.env.get('GREEN_API_INSTANCE_ID')||'';
  const token=Deno.env.get('GREEN_API_TOKEN')||'';
  if(!/^[0-9]{5,20}$/.test(instance)||!token)throw Error('credentials_missing');
  let response:any;
  try{
    response=await fetch(GREEN_API_BASE+'/waInstance'+instance+'/'+method+'/'+token+query,{
      method:'GET',signal:AbortSignal.timeout(15_000)
    });
  }catch(error){throw Error(error instanceof Error&&error.name==='TimeoutError'?'timeout':'connection_failed');}
  if(!response.ok)throw Error('http_'+response.status);
  const data=await response.json().catch(()=>null);
  if(!Array.isArray(data))throw Error('invalid_response');
  return data;
}
const greenHistory=()=>greenRead('lastOutgoingMessages','?minutes='+JOURNAL_MINUTES);
const greenQueue=()=>greenRead('showMessagesQueue');

// Absence counts as proof only when the journal is shown to be working (it
// lists a message we know was accepted recently), holds no unexplained API
// message to this chat since the attempt, and Green's queue has none either.
export async function provenAbsent(db:any,job:any,journal:any[],readQueue:()=>Promise<any[]>,now:number):Promise<boolean> {
  const sentAt=attemptAt(job);
  // Once the owner was asked to look into it they may have resent it by hand.
  if(job.review_alert_sent_at||job.review_alert_claim_until)return false;
  if(!sentAt||now-sentAt<MIN_AGE_MS||epoch(job.created_date)<RESEND_SINCE||
    Number(job.attempt_count||0)>=PROVEN_UNSENT_MAX_ATTEMPTS)return false;
  const [control]=await db.filter({status:'accepted',provider:'green',
    completed_at:{$gte:new Date(now-JOURNAL_MS+600_000).toISOString(),
      $lte:new Date(now-JOURNAL_LAG_MS).toISOString()}},'-completed_at',1);
  if(!control?.provider_message_id||
    !journal.some(item=>item?.idMessage===control.provider_message_id))return false;
  const start=Math.floor(sentAt/1000)-10;
  const suspects=[...new Set(journal.filter(item=>item?.type==='outgoing'&&
    item?.chatId===job.chat_id&&item?.sendByApi!==false&&
    !(Number(item?.timestamp)<start)).map(item=>String(item?.idMessage||'')))];
  if(suspects.length>50)return false;
  if(suspects.length){
    const owned=await db.filter({provider_message_id:{$in:suspects}},'-created_date',100);
    const ids=new Set(owned.map((row:any)=>row.provider_message_id));
    if(suspects.some(id=>!ids.has(id)))return false;
  }
  const queue=await readQueue();
  // An entry without a recipient could be ours.
  return !queue.some(item=>{
    const chat=item?.body?.chatId||item?.chatId;
    return !chat||chat===job.chat_id;
  });
}

async function settleOne(client:any,db:any,candidate:any,readers:any,now:number):Promise<string> {
  const previous=candidate.unknown_reconcile_last_checked_at||'';
  const lastStatusAt=new Date(now).toISOString();
  const locked=await db.updateMany({
    id:candidate.id,status:'unknown',
    // Missing and explicit-empty fields both occur on legacy entity rows.
    unknown_reconcile_last_checked_at:previous||{$in:[null,'']}
  },{$set:{unknown_reconcile_last_checked_at:lastStatusAt},
     $inc:{unknown_reconcile_checks:1}});
  if(locked?.updated!==1)return 'claimed_elsewhere';
  let journal:any[];
  try{journal=await readers.journal(candidate);}
  catch(error){
    // Fixed internal codes only; no provider payload, URL or token.
    console.warn('[WhatsAppReconcile] Green history check unavailable:',
      error instanceof Error?error.message:'unknown');
    return 'provider_unavailable';
  }
  const verdict=classifyGreenUnknownHistory(candidate,journal);
  // Never attribute a journal receipt already associated with another job.
  if(verdict.messageId){
    const owners=await db.filter({provider_message_id:verdict.messageId},'-created_date',2);
    if(owners.some((row:any)=>row.id!==candidate.id))return 'receipt_already_owned';
    const peers=await db.filter({chat_id:candidate.chat_id,message_text:candidate.message_text,
      created_date:{$gte:new Date(epoch(candidate.created_date)-6*60*60_000).toISOString()}},
      '-created_date',40);
    if(peers.length>=40||peers.some((row:any)=>row.id!==candidate.id&&
      Math.abs(attemptAt(row)-attemptAt(candidate))<=120_000))
      return 'ambiguous_peer';
  }
  const guard={id:candidate.id,status:'unknown',unknown_reconcile_last_checked_at:lastStatusAt};
  if(verdict.kind==='accepted'){
    const patch:any={
      status:'accepted',last_status_at:lastStatusAt,
      provider_message_id:verdict.messageId,error_code:0,
      last_error:'Green journal confirms original provider acceptance',
      completed_at:lastStatusAt
    };
    const changed=await db.updateMany(guard,{$set:patch});
    if(changed?.updated!==1)return 'status_changed';
    await syncWhatsAppStatus(client,{...candidate,...patch},'accepted',verdict.messageId);
    return 'accepted';
  }
  let absent=false;
  try{absent=await provenAbsent(db,candidate,journal,readers.queue,now);}
  catch(error){
    console.warn('[WhatsAppReconcile] absence check unavailable:',
      error instanceof Error?error.name:'unknown');
  }
  if(!absent)return 'not_proven';
  // The worker re-checks relevance, expiry and signed buttons before sending.
  const requeued=await db.updateMany({...guard,review_alert_sent_at:{$in:[null,'']},
    review_alert_claim_until:{$in:[null,'']}},{$set:{
    status:'retry_wait',available_at:lastStatusAt,error_code:NOT_SENT_CODE,
    last_error:'Green has no record of this message; returned to the queue',
    provider_message_id:'',completed_at:'',last_status_at:lastStatusAt,
    unknown_reconcile_last_checked_at:'',unknown_reconcile_checks:0
  }});
  if(requeued?.updated!==1)return 'status_changed';
  await syncWhatsAppStatus(client,candidate,'retry_wait','');
  console.warn('[WhatsAppReconcile] message proven unsent; returned to the queue');
  return 'requeued';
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
    'supplier_id','assignment_revision','in_app_notification_id','client_message_delivery_id',
    'card_setup_request_id','expires_at','provider_message_id','archived','review_alert_sent_at','review_alert_claim_until','interactive_button_bindings_json','interactive_v2_button_bindings_json'
  ]);
  const candidates=rows.filter((job:any)=>{
    const created=epoch(job.created_date);
    const count=Number(job.unknown_reconcile_checks||0);
    return created>=launchAt&&attemptAt(job)>0&&now-attemptAt(job)>=MIN_AGE_MS&&
      now-attemptAt(job)<=MAX_AGE_MS&&count<MAX_CHECKS&&
      job.provider==='green'&&
      job.archived!==true&&!job.provider_message_id&&
      /^(?:[1-9][0-9]{7,14}@c\.us|[0-9A-Za-z_-]+@g\.us)$/.test(job.chat_id||'')&&
      (!job.sender_account_id||job.sender_account_id===Deno.env.get('GREEN_API_INSTANCE_ID'))&&
      (!job.expires_at||epoch(job.expires_at)>now)&&
      now-epoch(job.unknown_reconcile_last_checked_at)>=RECHECK_MS;
  }).slice(0,8);
  if(!candidates.length)return {checked:0,reason:'no_eligible_new_unknown'};
  // Green allows one journal and one queue read per second; one of each serves
  // the whole run.
  let journal:Promise<any[]>|null=null,queue:Promise<any[]>|null=null;
  const readers={
    journal:(job:any)=>journal??=Promise.resolve().then(()=>options.getHistory?options.getHistory(job):greenHistory()),
    queue:()=>queue??=Promise.resolve().then(()=>options.getQueue?options.getQueue():greenQueue())
  };
  const reasons:string[]=[];
  for(const candidate of candidates)
    reasons.push(await settleOne(client,db,candidate,readers,now));
  return {checked:reasons.filter(reason=>reason!=='claimed_elsewhere').length,
    reason:reasons[0],requeued:reasons.filter(reason=>reason==='requeued').length};
}
