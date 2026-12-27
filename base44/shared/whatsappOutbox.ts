import { nextAllowedOutboundTime, resolveHolyDayDelay } from './quietHours.ts';
// Durable centralized WhatsApp outbox. Producers never call WhatsApp providers directly.
import { resolveWhatsAppProvider } from './whatsappProviderConfig.ts';
import {isWhatsAppEnqueueConfirmed} from './whatsappReceipt.ts';
import {captureSupplierButtonSnapshot} from './greenSupplierButtonSnapshot.ts';
import {QUOTE_FIELD,QUOTE_KEYS_FIELD,quoteServiceIds,quoteMessageKeys} from './greenAssignmentQuote.ts';
import {isSafeTemplateId} from './greenSupplierTemplateButtonsPolicy.ts';
import {withRateLimitRetry} from './rateLimitRetry.ts';
import {verifyV2ReminderAckProof,V2_REMINDER_ACK_FEEDBACK_TEXT} from './whatsappV2ReminderAckProof.ts';
// Security: only backend clients with service-role entity access may enqueue.
const CONTROL_KEY = 'global';
const lockPause = (ms: number) => new Promise(resolve=>setTimeout(resolve,ms));
async function enqueueStage<T>(stage:string, action:()=>Promise<T>):Promise<T> {
  try{return await action();}
  catch(e){if(e && typeof e==='object')(e as any).queuePhase=stage;throw e;}
}


// A separate short lease for duplicate-key creation. This does not block the
// transport worker: sending and enqueueing use different control fields.
async function withEnqueueLock(client:any,run:(lockedControl:any)=>Promise<any>) {
  const entity=client.asServiceRole.entities.WhatsAppQueueControl;
  const token=typeof crypto!=='undefined' && crypto.randomUUID ? crypto.randomUUID() : 'enqueue-'+Date.now()+'-'+Math.random();
  const deadline=Date.now()+20000;
  let control:any=null;
  let lockAcquired=false;
  while(Date.now()<deadline) {
    control=await enqueueStage('control_read',()=>readWhatsAppQueueControl(client));
    const occupied=!!control.enqueue_owner && Date.parse(control.enqueue_until||'')>Date.now();
    if(!occupied) {
      const won=await entity.updateMany({
        id:control.id,enqueue_owner:control.enqueue_owner||'',enqueue_until:control.enqueue_until||''
      },{$set:{enqueue_owner:token,enqueue_until:new Date(Date.now()+30000).toISOString()}});
      if(won?.updated===1){lockAcquired=true;break;}
    }
    await lockPause(40+Math.floor(Math.random()*65));
  }
  // The conditional updateMany is an atomic compare-and-swap. Its confirmed
  // update is the ownership proof; re-reading the same row per message added
  // another serial API round trip on the hot enqueue path.
  if(!control || !lockAcquired) {
    throw new Error('WhatsApp outbox enqueue lock unavailable; message not queued');
  }
  // A lease-release API failure must never overwrite a confirmed enqueue
  // receipt. The lease expires automatically; watchdog can clean it later.
  // Otherwise the caller sees a false failure and may regenerate a link.
  try{return await run(control);}
  finally{
    try{await entity.updateMany({id:control.id,enqueue_owner:token},{$set:{enqueue_owner:'',enqueue_until:''}});}
    catch{console.warn('[WhatsAppOutbox] enqueue lease release pending; TTL recovery will apply');}
  }
}

// Reading by id does not count against the per-minute list allowance, so only
// the first read of each backend invocation searches for the singleton.
const controlIds=new WeakMap<object,string>();
export async function readWhatsAppQueueControl(rawClient: any) {
  const client=withRateLimitRetry(rawClient);
  if (!client?.asServiceRole?.entities?.WhatsAppQueueControl) {
    throw new Error('WhatsApp queue requires an authenticated backend client');
  }
  const known=controlIds.get(client);
  if(known){
    const row=await client.asServiceRole.entities.WhatsAppQueueControl.get(known);
    if(row?.control_key===CONTROL_KEY)return row;
  }
  const items = await client.asServiceRole.entities.WhatsAppQueueControl.filter({ control_key: CONTROL_KEY }, '-created_date', 3);
  if (!Array.isArray(items) || items.length !== 1) {
    throw new Error('WhatsApp queue control is missing or duplicated');
  }
  if(items[0].id&&typeof client.asServiceRole.entities.WhatsAppQueueControl.get==='function')controlIds.set(client,items[0].id);
  return items[0];
}

// Used when a business workflow creates its InAppNotification after enqueueing.
// Handles either ordering of worker acceptance and notification persistence.
export async function attachOutboxInAppReceipt(client:any,sendResult:any,notificationId:string) {
  // Deduplicated provider ACCEPTED has queued=false. That still represents
  // an existing durable Outbox receipt and must be linkable; UNKNOWN cannot.
  if(!isWhatsAppEnqueueConfirmed(sendResult)||!sendResult?.jobId||!notificationId)
    return {linked:false,reason:'no_confirmed_outbox_receipt'};
  const db=client.asServiceRole.entities;
  const jobId=String(sendResult.jobId);
  const old=await db.WhatsAppOutbox.get(jobId);
  if(!old)return {linked:false,reason:'outbox_job_missing'};
  if(old.in_app_notification_id && old.in_app_notification_id!==notificationId) {
    // An idempotency hit may point to the ORIGINAL notification, not the
    // duplicate InApp log created by a second scheduler. Never steal that
    // original job link; that could suppress its eventual provider receipt.
    return {linked:false,reason:'outbox_already_linked'};
  }
  if(!old.in_app_notification_id) {
    const written=await db.WhatsAppOutbox.updateMany({
      id:jobId,in_app_notification_id:old.in_app_notification_id||''
    },{$set:{in_app_notification_id:notificationId}});
    if(written?.updated!==1){
      const current=await db.WhatsAppOutbox.get(jobId);
      if(current?.in_app_notification_id!==notificationId)
        return {linked:false,reason:'outbox_link_race'};
    }
  }
  // The worker could finish BEFORE the log is linked. Close the race by
  // observing its latest API acceptance AFTER attaching the Outbox receipt.
  const latest=await db.WhatsAppOutbox.get(jobId);
  if(latest?.in_app_notification_id!==notificationId)
    return {linked:false,reason:'outbox_link_changed'};
  if(latest.status==='accepted') {
    await db.InAppNotification.update(notificationId,{
      whatsapp_sent:true,whatsapp_message_id:latest.provider_message_id||''
    });
  }
  return {linked:true,providerAccepted:latest.status==='accepted'};
}

export async function enqueueWhatsApp(rawClient: any, data: {
  chatId: string; messageType: 'text' | 'document'; messageText?: string;
  documentUrl?: string; fileUri?: string; fileName?: string; caption?: string;
  context?: any;
}, validatedControl:any=null, holdWhileDisabled=false) {
  const client=withRateLimitRetry(rawClient);
  // The shared send entrypoint already validated this singleton. Reuse it
  // rather than fetching queue settings twice before taking the CAS lock.
  const control = validatedControl || await readWhatsAppQueueControl(client);
  // Fail closed, never bypass the queue, even while disabled.
  const allowHeldQueue = holdWhileDisabled && resolveHolyDayDelay().shouldDelay;
  if (!control.enabled && !allowHeldQueue) throw new Error('Central WhatsApp queue has not been activated');
  const context = data.context || {};
  // The reminder feedback pin is privileged. A forged sourceType from an
  // unrelated producer may NEVER force Green or send unverified text.
  // This extra HMAC check runs ONLY for V2 feedback; regular messages incur
  // no extra provider/DB requests and keep their original enqueue behavior.
  if(context.sourceType==='reminder_button_feedback'){
    const evidence=context.reminderAckEvidence;
    const secret=typeof Deno!=='undefined'?Deno.env.get('WHATSAPP_INTERACTIVE_SIGNING_SECRET')||'':'';
    const source=String(context.sourceId||'');
    if(!evidence||evidence.id!==source||
       context.idempotencyKey!=='reminder-ack-feedback:'+source||
       evidence.chat_id!==data.chatId||
       evidence.supplier_id!==context.supplierId||
       evidence.sender_account_id!==context.feedbackSenderAccountId||
       evidence.sender_account_id!==(typeof Deno!=='undefined'?Deno.env.get('GREEN_API_INSTANCE_ID'):'')||
       data.messageType!=='text'||data.messageText!==V2_REMINDER_ACK_FEEDBACK_TEXT||
       !(await verifyV2ReminderAckProof(evidence,secret)))
      throw Error('Unverified supplier reminder feedback origin');
  }
  const key = String(context.idempotencyKey || '').trim();
  const qaButtonsRequired=context.qaButtonsRequired===true;
  const origin=key.match(/^assignment:([A-Za-z0-9_-]{3,100}):([A-Za-z0-9_-]{3,100}):r[1-9][0-9]{0,12}:SUPPLIER_NEW_ASSIGNMENT$/);
  // Only an exact durable assignment revision can be marked interactive-only.
  if(qaButtonsRequired && (context.sourceType!=='assignment_new'||
    !origin||context.eventServiceId!==origin[1]||
    context.supplierId!==origin[2]||data.messageType!=='text'))
    throw new Error('Invalid marked QA assignment origin');
  const entity = client.asServiceRole.entities.WhatsAppOutbox;
  if (key.length > 240) throw new Error('Invalid WhatsApp idempotency key');
  const createOrReturnExisting=async(latestControl:any=control)=>{
    // The queued message must not bypass a disable made between the caller's
    // initial read and acquisition of the global CAS enqueue lock.
    if(latestControl.enabled!==true && !allowHeldQueue)throw new Error('Central WhatsApp queue was disabled before enqueue');
    if(key){
      const previous=await enqueueStage('dedupe_lookup',()=>entity.filter({idempotency_key:key},'-created_date',3));
      if(previous.length){
        const item=previous[0];
        return {success:true,queued:['queued','retry_wait','sending'].includes(item.status),
          status:item.status,jobId:item.id,messageId:item.provider_message_id||'',deduplicated:true};
      }
    }
    // Read provider only when creating a NEW job. Repeated supplier-trigger
    // attempts with the same idempotency key must not query settings again.
    // Only a backend-verified terminal Green button receipt may pin its
    // feedback to the ORIGINAL provider/account. Other queue producers keep
    // using the existing selected-provider lookup unchanged.
    const verifiedFeedback=['assignment_button_feedback','reminder_button_feedback'].includes(context.sourceType)&&
      /^[A-Za-z0-9_-]{3,160}$/.test(String(context.sourceId||''))&&
      /^[0-9]{5,20}$/.test(String(context.feedbackSenderAccountId||''));
    const requestedProvider=verifiedFeedback?'green':
      await enqueueStage('provider_config',()=>resolveWhatsAppProvider(client));
    const record = await enqueueStage('outbox_create',()=>entity.create({
    chat_id: data.chatId, message_type: data.messageType,
    message_text: data.messageText || '', document_url: data.documentUrl || '',
    file_uri: data.fileUri || '', file_name: data.fileName || '', caption: data.caption || '',
    source_type: String(context.sourceType || 'system').slice(0, 64),
    source_id: String(context.sourceId || '').slice(0, 120),
    // A pending assignment source_id is an EventService ID, never an Event ID.
    // Only a matching trusted producer may stamp the actual event reference.
    ...(context.sourceType==='supplier_pending_reminder'&&
      /^[A-Za-z0-9_-]{3,100}$/.test(context.eventId||'')&&
      /^[A-Za-z0-9_-]{3,160}$/.test(context.sourceId||'')&&
      context.eventServiceId===context.sourceId&&
      /^[A-Za-z0-9_-]{3,160}$/.test(context.supplierId||'')?
       {smart_event_id:context.eventId}:{}),
    // Frozen provenance is created ONLY by a trusted producer. It never
    // becomes a user-editable template ID or a signed inbound action.
    ...(data.messageType==='text'&&requestedProvider==='green'&&
      isSafeTemplateId(context.notificationTemplateId)&&
      /^[A-Za-z0-9_-]{3,160}$/.test(context.supplierId||'')?
       {notification_template_id:context.notificationTemplateId,
        supplier_buttons_snapshot_json:captureSupplierButtonSnapshot(latestControl,context)}:{}),
    ...(data.messageType==='text'&&requestedProvider==='green'&&
      quoteServiceIds(context.quoteServiceIds).length?
       {[QUOTE_FIELD]:quoteServiceIds(context.quoteServiceIds)}:{}),
    ...(data.messageType==='text'&&requestedProvider==='green'&&
      quoteMessageKeys(context.quoteMessageKeys).length?
       {[QUOTE_KEYS_FIELD]:quoteMessageKeys(context.quoteMessageKeys)}:{}),
    idempotency_key: key,
    ...(qaButtonsRequired?{interactive_qa_required:true}:{}),
    in_app_notification_id: String(context.inAppNotificationId || ''),
    client_message_delivery_id: String(context.clientMessageDeliveryId || ''),
    card_setup_request_id: String(context.cardSetupRequestId || ''),
    event_service_id: String(context.eventServiceId || ''),
    supplier_id: String(context.supplierId || ''),
    requested_provider: requestedProvider,
    ...(verifiedFeedback?{sender_account_id:context.feedbackSenderAccountId}:{}),
    expires_at:String(context.expiresAt || ''),
    status: 'queued', available_at: nextAllowedOutboundTime(context.availableAt).toISOString(), attempt_count: 0, max_attempts: 3
  }));
    // The WhatsAppOutbox CREATE workflow wakes a worker. Watchdog covers interruptions.
    return {success:true,queued:true,status:'queued',jobId:record.id,messageId:''};
  };
  return key ? withEnqueueLock(client,createOrReturnExisting) : createOrReturnExisting();
}
