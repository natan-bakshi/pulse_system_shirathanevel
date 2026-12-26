// Native WhatsApp quote of the original assignment message inside plain-text
// supplier notices (event reminder, assignment cancellation). A trusted
// producer stamps the EventService ids at enqueue; everything else is read
// from the durable Outbox. A missing or doubtful origin means the same text
// is sent once without a quote: Green returns 200 for an unknown quoted ID
// but never delivers the message.
// Interactive button messages never reach this code, because Green does not
// document a quote together with buttons.
const ID=/^[A-Za-z0-9_-]{3,100}$/;
const CHAT=/^(?:[1-9][0-9]{7,14}@c\.us|[0-9A-Za-z_-]+@g\.us)$/;
const RECEIPT=/^[A-Za-z0-9_-]{8,180}$/;
const ACCOUNT=/^[0-9]{5,20}$/;
const MAX_SERVICES=50;

export const QUOTE_FIELD='quote_event_service_ids';
export const quoteServiceIds=(ids:any):string[]=>[...new Set(
 (Array.isArray(ids)?ids:[]).filter(id=>typeof id==='string'&&ID.test(id))
)].slice(0,MAX_SERVICES) as string[];

export async function resolveAssignmentMessageQuote(input:{
 client:any;job:any;provider:string;senderAccountId:string;
 getGreenMessage:(chatId:string,idMessage:string)=>Promise<any>;
}):Promise<{quotedMessageId:string|null;reason:string}>{
 const {client,job,provider,senderAccountId}=input;
 const none=(reason:string)=>({quotedMessageId:null,reason});
 const serviceIds=quoteServiceIds(job?.[QUOTE_FIELD]);
 if(!serviceIds.length)return none('quote_not_requested');
 if(provider!=='green'||job.message_type!=='text'||!ID.test(job.supplier_id||'')||
  !CHAT.test(job.chat_id||'')||!ACCOUNT.test(senderAccountId||''))
  return none('invalid_quote_scope');
 let origin:any;
 try{
  // The newest assignment message decides. An older one is never picked
  // because the newest failed or went elsewhere.
  [origin]=await client.asServiceRole.entities.WhatsAppOutbox.filter({
   source_type:'assignment_new',supplier_id:job.supplier_id,
   event_service_id:{$in:serviceIds}
  },'-created_date',1);
 }catch{return none('origin_read_failed');}
 if(!origin)return none('no_original_assignment');
 if(origin.source_type!=='assignment_new'||origin.status!=='accepted'||
  origin.provider!=='green'||origin.supplier_id!==job.supplier_id||
  !serviceIds.includes(origin.event_service_id)||origin.chat_id!==job.chat_id||
  (origin.sender_account_id&&origin.sender_account_id!==senderAccountId)||
  !RECEIPT.test(origin.provider_message_id||''))
  return none('original_assignment_not_quotable');
 const journal=await input.getGreenMessage(job.chat_id,origin.provider_message_id).catch(()=>null);
 if(!journal||journal.type!=='outgoing'||journal.sendByApi!==true||
  journal.chatId!==job.chat_id||journal.idMessage!==origin.provider_message_id||
  !['delivered','read'].includes(journal.statusMessage)||
  journal.isDeleted===true||journal.deletedMessageId)
  return none('journal_not_confirmed');
 return {quotedMessageId:origin.provider_message_id,reason:'verified_assignment_quote'};
}
