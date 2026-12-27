import { assertHolyDaySendAllowed, resolveHolyDayDelay } from './quietHours.ts';
// Common WhatsApp entry point. All business callers enqueue; only the outbox worker
// may invoke sendWhatsAppTransport. No message-type-specific delay/retry here.
import { sanitizeText, LIMITS, PULSE_ORIGIN } from './notificationValidation.ts';
import {withRateLimitRetry} from './rateLimitRetry.ts';
import {markNotAttempted} from './whatsappRetryProof.ts';
import {agreementEntryToken} from './agreementLink.ts';
import {digest} from './agreementRules.ts';
import { sendWasenderTextToChat, sendWasenderDocumentToChat } from './wasenderSend.ts';
import { enqueueWhatsApp, readWhatsAppQueueControl } from './whatsappOutbox.ts';
import { resolveWhatsAppProvider } from './whatsappProviderConfig.ts';
import { parseWhatsAppPhone } from './whatsappPhone.ts';
import { greenApiOrigin } from './greenWebhookSettingsAudit.ts';
import {withSupplierPortalLink} from './supplierPortalLink.ts';
import {verifiedSupplierNavigationTransport} from './greenSupplierNavigation.ts';
import {verifyV2ReminderTransport} from './whatsappV2ReminderOutbound.ts';
import {verifyEventUpdateAckTransport} from './supplierEventUpdateAcknowledgement.ts';
import {isEventChangeReconfirmationOutbox} from './eventChangeReconfirmation.ts';
import {resolvePendingReminderGreenQuote} from './greenPendingReminderQuote.ts';
import {QUOTE_FIELD,QUOTE_KEYS_FIELD,resolveMessageQuote} from './greenAssignmentQuote.ts';

const GREEN_API_BASE = 'https://api.green-api.com';
// Green usually answers within a second but has taken 8 seconds and more under
// load. Giving up early leaves a message whose outcome nobody knows.
const REQUEST_TIMEOUT_MS = 30000;
// Keep optional quotation from monopolizing the central queue lease.
// Fast plain-text fallback is preferred over delaying all recipients.
const QUOTE_JOURNAL_TIMEOUT_MS = 1800;

// Historical export retained for existing callers. Both text and file sends
// now use one E.164 parser; ambiguous foreign numbers fail closed.
export function normalizeIsraeliPhone(phone) {
  return parseWhatsAppPhone(phone).digits;
}

export function toChatId(phone) {
  return parseWhatsAppPhone(phone).chatId;
}

export function sanitizeMessage(message) { return sanitizeText(message, LIMITS.message); }
export function sanitizeCaption(caption) { return sanitizeText(caption, LIMITS.caption); }
export function sanitizeFileName(name) {
  return sanitizeText(name, LIMITS.fileName).replace(/[\\/]/g, '').replace(/\.{2,}/g, '.')
    .replace(/[<>:"|?*]/g, '') || 'file';
}
function invalidInput(message) {
  return Object.assign(new Error(message), { errorCode: 400, deliveryUncertain: false });
}
function validatedChatId(chatId) {
  const cleaned = sanitizeText(chatId, 80);
  // A group is not a telephone number. A canonical person JID must not
  // contain a national trunk-zero or an unbounded number of digits.
  if (/^[0-9A-Za-z_-]+@g\.us$/.test(cleaned)) return cleaned;
  if (/^[1-9][0-9]{7,14}@c\.us$/.test(cleaned) && !/^9720/.test(cleaned)) return cleaned;
  throw invalidInput('Invalid WhatsApp target');
}
function validatedUrl(url) {
  let parsed;
  try { parsed = new URL(String(url || '')); } catch { throw invalidInput('Invalid file url'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw invalidInput('Invalid file url');
  return parsed.href;
}
function requireBackend(client) {
  if (!client?.asServiceRole?.entities) throw new Error('WhatsApp sends must originate from a backend client');
}
// Migration guard: while the queue flag is disabled in production, keep the
// previously working direct transport available. Once enabled, NO producer
// calls a provider, and all messages enter the durable global queue.
async function routeWhatsApp(rawClient, entry) {
  const client=withRateLimitRetry(rawClient);
  const control=await readWhatsAppQueueControl(client);
  if(control.enabled) return enqueueWhatsApp(client, entry, control);
  if(resolveHolyDayDelay().shouldDelay) return enqueueWhatsApp(client, entry, control, true);
  // Legacy direct-send fallback is NEVER permitted for a pilot assignment.
  // A queue disable between intent reconciliation and enqueue must fail closed.
  if(entry?.context?.qaButtonsRequired===true)
    throw new Error('Pilot assignment requires durable WhatsApp queue');
  if(entry?.context?.sourceType==='reminder_button_feedback')
    throw new Error('Verified reminder feedback requires durable WhatsApp queue');
  if(entry?.context?.sourceType==='event_update')
    throw new Error('Event update receipt requires durable signed Green queue');
  if(control.paused) throw new Error('WhatsApp is paused by the administrator');
  // Even the legacy queue-off mode must never contact the provider on a holy day.
  const provider=await resolveWhatsAppProvider(client);
  if(resolveHolyDayDelay().shouldDelay) return enqueueWhatsApp(client, entry, control, true);
  const receipt=await sendWhatsAppTransport({
    chat_id:entry.chatId,message_type:entry.messageType,
    ...(entry.context?.sourceType==='agreement'?{source_type:'agreement',
      source_id:entry.context.sourceId,idempotency_key:entry.context.idempotencyKey}:{}),
    message_text:entry.messageText||'',document_url:entry.documentUrl||'',
    file_uri:entry.fileUri||'',file_name:entry.fileName||'',caption:entry.caption||''
  },provider,client);
  return {...receipt,queued:false,status:'accepted',legacyDirect:true};
}

export async function sendWhatsAppText(phone, message, client = null, context = null) {
  requireBackend(client);
  const chatId = toChatId(phone);
  if (!chatId) throw invalidInput('Invalid WhatsApp phone number');
  const text = sanitizeMessage(withSupplierPortalLink(message,context?.supplierId));
  if (!text) throw invalidInput('Empty WhatsApp message');
  return routeWhatsApp(client, { chatId, messageType: 'text', messageText: text, context });
}

export async function sendWhatsAppToChat(chatId, message, client = null, context = null) {
  requireBackend(client);
  const text = sanitizeMessage(withSupplierPortalLink(message,context?.supplierId));
  if (!text) throw invalidInput('Empty WhatsApp message');
  return routeWhatsApp(client, {
    chatId: validatedChatId(chatId), messageType: 'text', messageText: text, context
  });
}

export async function sendWhatsAppFileByUrl(phone, fileUrl, fileName, caption, client = null, context = null) {
  requireBackend(client);
  const chatId = toChatId(phone);
  if (!chatId) throw invalidInput('Invalid WhatsApp phone number');
  return routeWhatsApp(client, {
    chatId, messageType: 'document', documentUrl: validatedUrl(fileUrl),
    fileName: sanitizeFileName(fileName), caption: sanitizeCaption(caption), context
  });
}

// Storage URI is signed just-in-time by the queue worker, not before queueing.
export async function sendWhatsAppFileUri(phone, fileUri, fileName, caption, client = null, context = null) {
  requireBackend(client);
  const chatId = toChatId(phone);
  if (!chatId) throw invalidInput('Invalid WhatsApp phone number');
  if (!fileUri || String(fileUri).length > 1800) throw invalidInput('Invalid Base44 file URI');
  return routeWhatsApp(client, {
    chatId, messageType: 'document', fileUri: String(fileUri),
    fileName: sanitizeFileName(fileName), caption: sanitizeCaption(caption), context
  });
}

async function callGreenApi(method, body, pilotOnly=false) {
  const instanceId = Deno.env.get('GREEN_API_INSTANCE_ID');
  const token = Deno.env.get('GREEN_API_TOKEN');
  if (!instanceId || !token) throw new Error('Green API credentials not configured');
  // Normal Green messages keep the previously configured transport unchanged.
  // Only the durable single-assignment beta pilot uses the optional Green
  // instance origin. Invalid origins fail before any provider HTTP request.
  let origin=GREEN_API_BASE;
  if(pilotOnly){
    try{origin=greenApiOrigin(Deno.env.get('GREEN_API_URL'));}
    catch{throw invalidInput('Invalid Green pilot endpoint configuration');}
  }
  assertHolyDaySendAllowed();
  let response;
  try {
    response = await fetch(origin+'/waInstance'+instanceId+'/'+method+'/'+token, {
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),
      signal:AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });
  } catch (e) {
    console.error('[WhatsAppQueue] Green API transport uncertainty:', e instanceof Error ? e.name : 'unknown');
    throw Object.assign(new Error('WhatsApp transport response unknown'), {deliveryUncertain:true,errorCode:502});
  }
  let data = null;
  try { data = await response.json(); } catch {}
  if (!response.ok) {
    const header=response.headers?.get?.('Retry-After') || '';
    const seconds=/^\d+$/.test(header) ? Number(header)
      : header?Math.max(0,Math.ceil((Date.parse(header)-Date.now())/1000)):0;
    throw Object.assign(new Error('WhatsApp provider rejected message'), {
      errorCode:response.status,deliveryUncertain:response.status === 408 || response.status >= 500,
      retryAfterSeconds:response.status===429?Math.min(3600,Number.isFinite(seconds)?seconds:0):0
    });
  }
  // Green API normally confirms with {idMessage}. HTTP 200 without a real
  // receipt (or with a provider-level failure payload) is NOT proof of API
  // acceptance. The provider could still have sent the message; classify as
  // UNKNOWN, not failed/retryable, to prevent duplicate WhatsApp deliveries.
  const messageId=typeof data?.idMessage==='string'?data.idMessage.trim():'';
  if(data?.success===false || !messageId){
    console.error('[WhatsAppQueue] Green API 2xx receipt missing or negative');
    throw Object.assign(new Error('Green API returned an unverified receipt'),{
      deliveryUncertain:true,errorCode:502
    });
  }
  return { success:true,provider:'green',messageId,idMessage:messageId,deliveryStatus:'accepted' };
}

// Optional ONE-SHOT journal read, only after the trusted server has matched
// the original accepted assignment, sender account, chat and revision.
// Green GetMessage can lag, return 404 or time out: that MUST NOT delay
// the business reminder into a failed/UNKNOWN queue state. A missing journal
// reply means plain text, not a second provider send attempt.
async function getGreenQuoteMessage(chatId,idMessage){
  if(!/^(?:[1-9][0-9]{7,14}@c\.us|[0-9A-Za-z_-]+@g\.us)$/.test(chatId)||
    !/^[A-Za-z0-9_-]{8,180}$/.test(idMessage))return null;
  const instanceId=Deno.env.get('GREEN_API_INSTANCE_ID');
  const token=Deno.env.get('GREEN_API_TOKEN');
  if(!/^[0-9]{5,20}$/.test(instanceId||'')||!token)return null;
  try{
    const response=await fetch(GREEN_API_BASE+'/waInstance'+instanceId+
      '/getMessage/'+token,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({chatId,idMessage}),
        signal:AbortSignal.timeout(QUOTE_JOURNAL_TIMEOUT_MS)
      });
    if(!response.ok)return null;
    const body=await response.json();
    return body&&typeof body==='object'&&!Array.isArray(body)?body:null;
  }catch{return null;}
}

// {quotedMessageId} for a stamped job whose origin is proven, otherwise {}.
async function resolvedQuote(client,job,provider){
  if(!job[QUOTE_FIELD]?.length&&!job[QUOTE_KEYS_FIELD]?.length)return {};
  const original=await resolveMessageQuote({
    client,job,provider,senderAccountId:Deno.env.get('GREEN_API_INSTANCE_ID')||'',
    getGreenMessage:getGreenQuoteMessage
  });
  if(original.quotedMessageId)return {quotedMessageId:original.quotedMessageId};
  // Reasons are fixed internal codes; no supplier IDs or provider payloads.
  console.warn('[WhatsAppQuote] skipped reason='+original.reason);
  return {};
}

// Queue-worker-only transport. Never call from business functions/endpoints.
// Every error raised by a provider request states whether the outcome is
// certain. An error without that statement came from the preparation before
// the request (database, file link, settings), so nothing was sent.
export async function sendWhatsAppTransport(job, provider, client,
 interactivePreview = null, expectedOfficeNumber = '') {
  try{return await dispatchWhatsApp(job,provider,client,interactivePreview,expectedOfficeNumber);}
  catch(error){
    if(error&&typeof error==='object'&&error.deliveryUncertain===undefined&&!error.outboundDeferredUntil)markNotAttempted(error);
    throw error;
  }
}
async function dispatchWhatsApp(job, provider, client,
 interactivePreview = null, expectedOfficeNumber = '') {
  assertHolyDaySendAllowed();
  const chatId = validatedChatId(job.chat_id);
  if (provider !== 'green' && provider !== 'wasender') throw new Error('Unsupported WhatsApp provider');
  if(job.source_type==='quote_followup'){
    if(provider!=='green')throw invalidInput('Quote follow-up requires Green');
    const {inspectQuoteJob}=await import('./quoteFollowup.ts');
    const checked=await inspectQuoteJob(client,job,Deno.env.get('GREEN_API_INSTANCE_ID')||'');
    if(!checked)throw invalidInput('Quote changed');
    if(checked.payload)return callGreenApi('sendInteractiveButtons',checked.payload);
    if(job.message_type!=='document')throw invalidInput('Expected quote PDF');
  }
  let fileUrl = '';
  if (job.message_type === 'document') {
    if (job.file_uri) {
      const signed = await client.asServiceRole.integrations.Core.CreateFileSignedUrl({
        file_uri:job.file_uri,expires_in:300
      });
      if (!signed?.signed_url) throw new Error('Could not prepare document link');
      fileUrl = validatedUrl(signed.signed_url);
    } else fileUrl = validatedUrl(job.document_url);
    if (provider === 'wasender') {
      return sendWasenderDocumentToChat(chatId,fileUrl,job.file_name||'file',job.caption||'');
    }
    return callGreenApi('sendFileByUrl',{
      chatId,urlFile:fileUrl,fileName:job.file_name||'file',caption:job.caption||''
    });
  }
  const text = sanitizeMessage(job.message_text);
  if (!text) throw invalidInput('Empty WhatsApp message');
  // Feedback may only leave the same Green instance that owned the verified
  // original assignment. It cannot silently switch to Wasender or another
  // Green number if provider configuration changed before dispatch.
  if(['assignment_button_feedback','reminder_button_feedback'].includes(job.source_type)&&
    (provider!=='green'||!/^[0-9]{5,20}$/.test(String(job.sender_account_id||''))||
     job.sender_account_id!==Deno.env.get('GREEN_API_INSTANCE_ID')))
    throw invalidInput('Original Green sender account unavailable for feedback');
  // Last-resort transport fence: a pilot-marked assignment may NEVER be sent
  // with sendMessage, even if an upstream worker path regresses in the future.
  if(job.interactive_qa_required===true&&!interactivePreview)
    throw invalidInput('Interactive-only QA assignment cannot send plain text');
  // URL-only supplier navigation is not a business action and needs no
  // callback or new Outbox record. Independent transport checks forbid
  // arbitrary destinations, recipients and URL query injection. A proven
  // 400/403 rejection may fall back once to the original plain text; UNKNOWN
  // provider responses must never trigger a second provider send.
  // Receipt-only Green event update: exact V2 signature, no status action.
  // Rejections are never silently sent as plain text.
  if(interactivePreview?.kind==='interactive_event_update_ack'){
    if(job.sender_account_id!==Deno.env.get('GREEN_API_INSTANCE_ID')||
      !await verifyEventUpdateAckTransport({
        job,provider,preview:interactivePreview,
        secret:Deno.env.get('WHATSAPP_INTERACTIVE_SIGNING_SECRET')||''
      }))throw invalidInput('Invalid event update acknowledgement transport');
    return callGreenApi('sendInteractiveButtons',interactivePreview.body);
  }
  if(job.source_type==='event_update'&&!interactivePreview&&!job[QUOTE_FIELD]?.length)
    throw invalidInput('Event update requires signed receipt button');
  if(interactivePreview?.kind==='interactive_reminder_v2'){
    // Signed reminder reply plus up to two existing, verified owner URL
    // buttons. Never accept an arbitrary selected ID or forwarding URL.
    const valid=await verifyV2ReminderTransport({
      job,provider,preview:interactivePreview,
      signingSecret:Deno.env.get('WHATSAPP_INTERACTIVE_SIGNING_SECRET')||'',
      expectedSenderAccountId:Deno.env.get('GREEN_API_INSTANCE_ID')||'',
      verifyNavigation:(source,sourceProvider,navigation)=>
        verifiedSupplierNavigationTransport(source,sourceProvider,
          navigation,expectedOfficeNumber)
    });
    if(!valid)throw invalidInput('Invalid signed reminder V2 transport');
    try{
      return await callGreenApi('sendInteractiveButtons',interactivePreview.body);
    }catch(error){
      // A definite 400/403 provider refusal proves no button message was
      // accepted; preserve delivery as the original plain text ONCE.
      // Unknown, network timeout or 5xx MUST NEVER be retried here.
      if(error?.deliveryUncertain!==true&&[400,403].includes(error?.errorCode)){
        console.warn('[WhatsAppOutbox] Signed reminder buttons definitively rejected; original text fallback once');
        return callGreenApi('sendMessage',{chatId,message:text});
      }
      throw error;
    }
  }
  if(interactivePreview?.kind==='interactive_navigation'){
    if(!Array.isArray(interactivePreview.body?.buttons)||
      interactivePreview.body.buttons.length<1||
      !verifiedSupplierNavigationTransport(job,provider,interactivePreview,expectedOfficeNumber))
      throw invalidInput('Invalid supplier navigation buttons');
    try{
      return await callGreenApi('sendInteractiveButtons',interactivePreview.body);
    }catch(error){
      if(error?.deliveryUncertain!==true&&[400,403].includes(error?.errorCode)){
        console.warn('[WhatsAppOutbox] Green URL buttons rejected before acceptance; reverting supplier notice to original text');
        return callGreenApi('sendMessage',{chatId,message:text});
      }
      throw error;
    }
  }
  // Only the guarded worker can supply a pre-validated, frozen beta payload.
  // Ordinary messages always use the exact legacy sendMessage/sendWasender path.
  if(interactivePreview){
    const valid=provider==='green'&&
      (job.source_type==='assignment_new'||isEventChangeReconfirmationOutbox(job))&&
      job.message_type==='text'&&job.status==='sending'&&
      typeof job.interactive_button_bindings_json==='string'&&
      job.interactive_button_bindings_json.length>0&&
      ['sendInteractiveButtons','sendInteractiveButtonsReply'].includes(interactivePreview.method)&&
      ['interactive_mixed','interactive_reply'].includes(interactivePreview.kind)&&
      interactivePreview.body?.chatId===chatId&&
      interactivePreview.body?.body&&
      Array.isArray(interactivePreview.body?.buttons)&&
      interactivePreview.body.buttons.length>=1&&interactivePreview.body.buttons.length<=3;
    if(!valid)throw invalidInput('Invalid interactive WhatsApp transport preview');
    // A signed button references the SENDING instance, not merely the current
    // default provider. Switching Green accounts must not send the frozen
    // action from a different WhatsApp number. Fail before any HTTP request.
    if(!/^[0-9]{5,20}$/.test(String(job.sender_account_id||''))||
      Deno.env.get('GREEN_API_INSTANCE_ID')!==job.sender_account_id)
      throw invalidInput('Interactive sender account no longer matches instance');
    // Reply buttons, alone or with a URL button, keep a quote on the phone
    // (tested 2026-12-26). A URL button alone loses both, so it never gets one.
    const quote=interactivePreview.body.buttons.some(b=>b?.type!=='url')
      ?await resolvedQuote(client,job,provider):{};
    return callGreenApi(interactivePreview.method,{...interactivePreview.body,...quote},
      job.interactive_qa_required===true);
  }
  if(provider==='wasender')return sendWasenderTextToChat(chatId,text);
  // One-tap entry for a verification code. WhatsApp phones hide the native
  // "copy" button type from non-enterprise senders although Green reports it as
  // delivered (reproduced 2026-12-24, iPhone and Android), so use a URL button.
  // The link is derived just-in-time and never persisted; the code stays in the
  // visible text as a backup.
  if(job.source_type==='agreement'&&job.source_id&&job.message_type==='text'&&
     job.idempotency_key?.startsWith(job.source_id+':otp:')){
    const codes=[...new Set(text.match(/(?<![0-9])[0-9]{6}(?![0-9])/g)||[])];
    const entry=codes.length===1?await agreementEntryToken(
      Deno.env.get('WHATSAPP_INTERACTIVE_SIGNING_SECRET')||'',job.source_id,
      job.idempotency_key.slice((job.source_id+':otp:').length),
      await digest(job.source_id+':'+codes[0])):'';
    if(entry){
      const hebrew=/[א-ת]/.test(text);
      try{
        return await callGreenApi('sendInteractiveButtons',{chatId,body:text,
          buttons:[{type:'url',buttonId:'agreement_entry',buttonText:hebrew?'כניסה לפרטי האירוע':'Open event details',
            url:PULSE_ORIGIN+'/EventClosing?id='+encodeURIComponent(job.source_id)+(hebrew?'':'&lang=en')+'#entry='+entry}]});
      }catch(error){
        // Never resend after a timeout, missing receipt or ambiguous result.
        if(error?.deliveryUncertain!==false||![400,403].includes(error?.errorCode))throw error;
        return callGreenApi('sendMessage',{chatId,message:text});
      }
    }
  }
  // Notices stamped by their producer quote the message they continue.
  if(job[QUOTE_FIELD]?.length||job[QUOTE_KEYS_FIELD]?.length)
    return callGreenApi('sendMessage',{
      chatId,message:text,...await resolvedQuote(client,job,provider)
    });
  // This is a text-only, per-template owner opt-in. Interactive messages
  // above already returned and can NEVER acquire quotedMessageId.
  // If proof is unavailable we still send the original text exactly once.
  const quote=await resolvePendingReminderGreenQuote({
    client,job,provider,senderAccountId:Deno.env.get('GREEN_API_INSTANCE_ID')||'',
    getGreenMessage:getGreenQuoteMessage
  });
  if(quote.providerReads===1&&!quote.quotedMessageId){
    // Reasons are fixed internal codes; no supplier IDs or provider payloads.
    console.warn('[WhatsAppQuote] skipped reason='+quote.reason);
  }
  return callGreenApi('sendMessage',{
    chatId,message:text,
    ...(quote.quotedMessageId?{quotedMessageId:quote.quotedMessageId}:{})
  });
}
