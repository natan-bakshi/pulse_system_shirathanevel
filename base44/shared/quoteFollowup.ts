import {getClientContacts} from './eventFields.js';
import {parseWhatsAppPhone} from './whatsappPhone.ts';
import {dueTime,eligible,latestQuote,localTime,quoteWords,renderQuote} from './quoteFollowupCopy.js';

export const settingKey='quote_followup_v1';
const read=(e:any)=>JSON.parse(e.quote_followup||'null');
const key=(q:any,stage:string)=>'quote-followup:'+q.nonce+':'+stage;
const now=()=>new Date().toISOString();
const chat=(c:any)=>parseWhatsAppPhone(c.phone).chatId;
const clientContact=(e:any,q:any)=>getClientContacts(e).find((c:any)=>chat(c)===q.chat);
const stageOf=(q:any)=>q.state==='waiting'?'ask':q.state==='cancelled'?'thanks':q.state==='interested'?'proceed':'pdf';
export async function config(db:any){
 const rows=await db.AppSettings.filter({setting_key:settingKey},'-updated_date',2);
 if(rows.length!==1)return null;
 const s=JSON.parse(rows[0].setting_value);
 const phone=parseWhatsAppPhone(s.office);
 if(s.enabled!==true||!phone.chatId||!Number.isInteger(s.days)||s.days<1||s.days>60||
   !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.time))return null;
 return {...s,office:phone.digits};
}
async function valid(db:any,e:any,q:any){
 if(!q||!clientContact(e,q))return false;
 const [payments,agreements]=await Promise.all([
  db.Payment.filter({event_id:e.id},'-created_date',100),
  db.EventAgreement.filter({event_id:e.id},'-created_date',100)
 ]);
 return payments.length<100&&agreements.length<100&&eligible(e,q,q.state,payments,agreements,Date.now());
}
async function change(db:any,e:any,q:any,due:string,patch={}){
 const result=await db.Event.updateMany({id:e.id,status:e.status,updated_date:e.updated_date,
  quote_followup:e.quote_followup??null},{$set:{...patch,quote_followup:JSON.stringify(q),quote_followup_due:due}});
 return result?.updated===1;
}
async function queue(client:any,enqueue:any,e:any,q:any,stage:string,data:any){
 return enqueue(client,{chatId:q.chat,...data,context:{sourceType:'quote_followup',sourceId:e.id,
  idempotencyKey:key(q,stage)}});
}
export async function sendQuote(client:any,enqueue:any,e:any,body:any,instance:string){
 const db=client.asServiceRole.entities, quote=latestQuote(e);
 if(!quote||quote.created_at!==body.created||!instance||!(await config(db)))return false;
 const previous=read(e);
 if(previous?.created===quote.created_at&&previous.file===quote.file_uri)return false;
 const q={nonce:crypto.randomUUID().replaceAll('-',''),state:'delivery',chat:body.chat,instance,
  file:quote.file_uri,created:quote.created_at,started:now(),
  lang:(quote.document_language||e.client_notice_language)==='en'?'en':'he'};
 if(!q.chat||!await valid(db,e,q)||!await change(db,e,q,now()))return false;
 await submitPdf(client,enqueue,e,q);
 return true;
}
async function submitPdf(client:any,enqueue:any,e:any,q:any){
 return queue(client,enqueue,e,q,'pdf',{messageType:'document',fileUri:q.file,fileName:'quote.pdf',
  caption:q.lang==='en'?'Your quote from Shirat HaNevel':'הצעת המחיר שלכם משירת הנבל'});
}
async function jobFor(db:any,e:any,q:any,stage:string){
 const jobs=await db.WhatsAppOutbox.filter({idempotency_key:key(q,stage)},'-created_date',2);
 if(jobs.length>1)throw Error('Duplicate quote job');
 return jobs[0];
}
async function office(db:any,e:any,q:any){
 const title=q.state==='review'?'ביטול הצעה נעצר בעקבות שינוי. נדרשת בדיקת המשרד':q.review?'בקשה לחזרה להצעה שהשתנתה. נדרשת בדיקת המשרד':q.state==='cancelled'?'הלקוח עדכן שההצעה אינה רלוונטית':q.undo?'הלקוח חזר בו ומעוניין להתקדם':'הלקוח מעוניין להתקדם';
 const admins=await db.User.filter({role:'admin'});
 if(!admins.length)throw Error('Office unavailable');
 for(const admin of admins){
  const match={user_id:admin.id,related_event_id:e.id,template_type:'CUSTOM',title,
   link:'/EventDetails?id='+e.id+'#quote-'+q.nonce+'-'+q.state};
  if(!(await db.InAppNotification.filter(match,'-created_date',1)).length)
   await db.InAppNotification.create({...match,message:[e.event_name,e.event_date,clientContact(e,q)?.name].filter(Boolean).join(' · '),is_read:false});
 }
}
// Reuse only an already delivered current private invitation for the same number.
// Never rotate a secret, change an agreement or send another contact's link.
async function closing(db:any,e:any,q:any){
 if(!e.closing_agreement_id)return '';
 const a=await db.EventAgreement.get(e.closing_agreement_id);
 if(!a?.active||a.event_id!==e.id||!a.link_hash||a.signed_at||parseWhatsAppPhone(a.recipient_phone).chatId!==q.chat)return '';
 const jobs=await db.WhatsAppOutbox.filter({source_type:'agreement',source_id:a.id,chat_id:q.chat,status:'accepted'},'-created_date',20);
 for(const job of jobs){
  if(!job.idempotency_key?.startsWith(a.id+':invitation:'))continue;
  const prefix='https://pulse-system.base44.app/EventClosing?id='+a.id+'#token=';
  const token=job.message_text?.split(prefix)[1]?.match(/^[a-f0-9-]{72}/)?.[0];
  if(token){
   const {digest}=await import('./agreementRules.ts');
   if(await digest(token)===a.link_hash)return prefix+token;
  }
 }
 return '';
}
async function processOne(client:any,enqueue:any,e:any,s:any){
 const db=client.asServiceRole.entities,q=read(e);
 if(!q||!e.quote_followup_due)return;
 const stop=()=>change(db,e,q,'');
 if(!await valid(db,e,q))return stop();
 if(q.state==='cancelled'&&q.guard!==await fingerprint(e))return stop();
 const contact=clientContact(e,q), words=quoteWords(e,contact,q.lang);
 if(q.state==='delivery'){
  const job=await jobFor(db,e,q,'pdf');
  if(!job)await submitPdf(client,enqueue,e,q);
  if(job&&['failed','cancelled','expired'].includes(job.status))return stop();
  if(!job||job.status!=='accepted'||job.provider!=='green'||job.source_id!==e.id||job.chat_id!==q.chat||!['delivered','read'].includes(job.provider_delivery_status)){
   if(job?.provider_delivery_status==='failed')return stop();
   return change(db,e,q,new Date(Date.now()+1800000).toISOString());
  }
  const due=dueTime(job.provider_delivery_updated_at||now(),s.days,s.time);
  return change(db,e,{...q,state:'waiting',due},new Date(Date.parse(due.slice(0,10))-3*3600000).toISOString());
 }
 const stage=stageOf(q);
 if(stage==='ask'&&localTime(Date.now())<q.due)return change(db,e,q,new Date(Date.now()+300000).toISOString());
 if(stage!=='ask')await office(db,e,q);
 const copy=stage==='proceed'&&await closing(db,e,q)?'close':stage;
 const text=renderQuote(copy,words,q.lang,s.copy);
 if(!text.trim()||text.length>3500)throw Error('Invalid quote copy');
 await queue(client,enqueue,e,q,stage,{messageType:'text',messageText:text});
 await stop();
}
export async function sweepQuotes(client:any,enqueue:any){
 const db=client.asServiceRole.entities,s=await config(db);
 if(!s)return;
 const events=await db.Event.filter({quote_followup_due:{$gt:'',$lte:now()}},'quote_followup_due',10);
 for(const e of events){
  try{await processOne(client,enqueue,e,s);}
  catch{console.warn('[QuoteFollowup] deferred');}
 }
}
export async function inspectQuoteJob(client:any,job:any,instance:string){
 const db=client.asServiceRole.entities,e=await db.Event.get(job.source_id);
 if(!e)return null;
 const q=read(e),stage=q&&stageOf(q);
 if(!q||!instance||q.instance!==instance||job.chat_id!==q.chat||job.idempotency_key!==key(q,stage)||
    job.requested_provider!=='green'||!await valid(db,e,q))return null;
 if(stage==='thanks'&&q.guard!==await fingerprint(e))return null;
 const s=await config(db);
 if(!s)return null;
 if(stage==='pdf')return job.file_uri===q.file?{stage}:null;
 const en=q.lang==='en';
 const reply=(action:string,label:string)=>({type:'reply',buttonId:'qf_'+q.nonce+'_'+action,buttonText:label});
 const words=quoteWords(e,clientContact(e,q),q.lang);
 const inquiry=(en?'Hello, I would like to discuss the quote for ':'שלום, אשמח לדבר על הצעת המחיר ')+words.occasion;
 const officeButton={type:'url',buttonId:'quote_office',buttonText:en?'Chat with us':'שיחה עם המשרד',
  url:'https://wa.me/'+s.office+'?text='+encodeURIComponent(inquiry)};
 const buttons:any[]=[];
 if(stage==='ask')buttons.push(reply('yes',en?'Let’s proceed':'נשמח להתקדם'),officeButton,reply('no',en?'No longer interested':'כבר לא רלוונטי'));
 if(stage==='thanks')buttons.push(reply('undo',en?'Let’s proceed':'בעצם, נשמח להתקדם'));
 if(stage==='proceed'){
  const url=await closing(db,e,q);
  if(url)buttons.push({type:'url',buttonId:'quote_close',buttonText:en?'Continue booking':'להמשך סגירת האירוע',url});
  buttons.push(officeButton);
 }
 const body=renderQuote(stage==='proceed'&&buttons.length===2?'close':stage,words,q.lang,s.copy);
 if(!body.trim()||body.length>3500)return null;
 return {stage,payload:{chatId:q.chat,body,buttons}};
}
// Bind undo to the exact cancelled business record, excluding only system clocks and queue bookkeeping.
async function fingerprint(e:any){
 const pairs=Object.keys(e).sort().filter(k=>!['updated_date','quote_followup','quote_followup_due','status'].includes(k)).map(k=>[k,e[k]]);
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(pairs)));
 return Array.from(new Uint8Array(hash)).join('.');
}
export async function quoteClick(client:any,click:any,enqueue?:any){
 const db=client.asServiceRole.entities;
 const match=/^qf_([a-f0-9]{32})_(yes|no|undo)$/.exec(click.buttonId);
 if(!match)return false;
 const [,nonce,action]=match;
 const jobs=await db.WhatsAppOutbox.filter({source_type:'quote_followup',provider_message_id:click.originalProviderMessageId,
  chat_id:click.senderChatId,provider:'green',status:'accepted'},'-created_date',2);
 if(jobs.length!==1)return false;
 const job=jobs[0],e=await db.Event.get(job.source_id),q=read(e),undo=action==='undo';
 if(!q||q.instance!==click.senderAccountId||q.nonce!==nonce||q.chat!==click.senderChatId||
   q.state!==(undo?'cancelled':'waiting')||job.idempotency_key!==key(q,undo?'thanks':'ask')||
   !(await config(db)))return false;
 if(!await valid(db,e,q)||(undo&&q.guard!==await fingerprint(e))){
  if(undo)await office(db,e,{...q,review:true});
  return false;
 }
 const cancel=action==='no';
 const next={...q,state:cancel?'cancelled':'interested',undo,decision:click.providerEventId,decided:now(),
  ...(cancel?{guard:await fingerprint(e)}:{})};
 const won=await change(db,e,next,now(),cancel?{status:'cancelled'}:undo?{status:'quote'}:{});
 if(won&&cancel){
  // Payment and agreement writes can race the conditional Event update.
  const current=await db.Event.get(e.id);
  if(current.status==='cancelled'&&current.quote_followup===JSON.stringify(next)&&
     next.guard===await fingerprint(current)&&!await valid(db,current,next)){
   const review={...next,state:'review'};
   if(await change(db,current,review,'',{status:'quote'}))await office(db,current,review);
   return false;
  }
 }
 if(won&&enqueue){
  // The outbox key and due marker also permit recovery after an interrupted enqueue.
  try{
   const current=await db.Event.get(e.id),settings=await config(db);
   if(settings&&read(current)?.decision===click.providerEventId)await processOne(client,enqueue,current,settings);
  }catch{console.error('[QuoteFollowup] reply queued for recovery');}
 }
 return won;
}
