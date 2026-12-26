// Native WhatsApp quote of an earlier message inside a plain-text notice.
// A trusted producer stamps at enqueue either the EventService ids (quote the
// supplier's assignment message) or the business keys of the messages that may
// be quoted; everything else is read from the durable Outbox. A missing or
// doubtful origin means the same text is sent once without a quote: Green
// returns 200 for an unknown quoted ID but never delivers the message.
// Phone tests on 2026-12-26: reply buttons keep the quote, also next to a URL
// button. A URL button alone arrived with neither the quote nor the button.
const ID=/^[A-Za-z0-9_-]{3,100}$/;
const CHAT=/^(?:[1-9][0-9]{7,14}@c\.us|[0-9A-Za-z_-]+@g\.us)$/;
const RECEIPT=/^[A-Za-z0-9_-]{8,180}$/;
const ACCOUNT=/^[0-9]{5,20}$/;
const KEY=/^[\x21-\x7e]{8,240}$/;
const MAX_SERVICES=50,MAX_KEYS=3;

export const QUOTE_FIELD='quote_event_service_ids';
export const quoteServiceIds=(ids:any):string[]=>[...new Set(
 (Array.isArray(ids)?ids:[]).filter(id=>typeof id==='string'&&ID.test(id))
)].slice(0,MAX_SERVICES) as string[];

export const QUOTE_KEYS_FIELD='quote_message_keys';
export const quoteMessageKeys=(keys:any):string[]=>[...new Set(
 (Array.isArray(keys)?keys:[]).filter(key=>typeof key==='string'&&KEY.test(key))
)].slice(0,MAX_KEYS) as string[];

export async function resolveMessageQuote(input:{
 client:any;job:any;provider:string;senderAccountId:string;
 getGreenMessage:(chatId:string,idMessage:string)=>Promise<any>;
}):Promise<{quotedMessageId:string|null;reason:string}>{
 const {client,job,provider,senderAccountId}=input;
 const none=(reason:string)=>({quotedMessageId:null,reason});
 const serviceIds=quoteServiceIds(job?.[QUOTE_FIELD]);
 const keys=quoteMessageKeys(job?.[QUOTE_KEYS_FIELD]);
 if(!serviceIds.length&&!keys.length)return none('quote_not_requested');
 if(provider!=='green'||job.message_type!=='text'||
  (!keys.length&&!ID.test(job.supplier_id||''))||
  !CHAT.test(job.chat_id||'')||!ACCOUNT.test(senderAccountId||''))
  return none('invalid_quote_scope');
 let origin:any;
 try{
  // The newest candidate decides. An older one is never picked because the
  // newest failed or went elsewhere.
  [origin]=await client.asServiceRole.entities.WhatsAppOutbox.filter(
   keys.length?{idempotency_key:{$in:keys}}:{
    source_type:'assignment_new',supplier_id:job.supplier_id,
    event_service_id:{$in:serviceIds}
   },'-created_date',1);
 }catch{return none('origin_read_failed');}
 if(!origin)return none('no_original_message');
 const matches=keys.length?keys.includes(origin.idempotency_key):
  origin.source_type==='assignment_new'&&origin.supplier_id===job.supplier_id&&
  serviceIds.includes(origin.event_service_id);
 if(!matches||origin.status!=='accepted'||origin.provider!=='green'||
  origin.chat_id!==job.chat_id||
  (origin.sender_account_id&&origin.sender_account_id!==senderAccountId)||
  !RECEIPT.test(origin.provider_message_id||''))
  return none('original_message_not_quotable');
 const journal=await input.getGreenMessage(job.chat_id,origin.provider_message_id).catch(()=>null);
 if(!journal||journal.type!=='outgoing'||journal.sendByApi!==true||
  journal.chatId!==job.chat_id||journal.idMessage!==origin.provider_message_id||
  !['delivered','read'].includes(journal.statusMessage)||
  journal.isDeleted===true||journal.deletedMessageId)
  return none('journal_not_confirmed');
 return {quotedMessageId:origin.provider_message_id,reason:'verified_message_quote'};
}
