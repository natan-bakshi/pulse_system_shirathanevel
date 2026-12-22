import {recordedPayment} from './paymentHistory.js';
import {readAll} from './eventReadiness.ts';
import {calculateEventBalance} from './eventBilling.ts';
import {effectiveDeposit,digest} from './agreementRules.ts';
import {parseWhatsAppPhone} from './whatsappPhone.ts';
import {localizedAgreement} from './closingLanguage.ts';

export const completionSettingsKey='closing_completion_alerts_start';
const WAIT=10*60_000;
const CHECK=5*60_000;
const HOUR=60*60_000;
const APP='https://pulse-system.base44.app';
const title='נקלט תשלום והאירוע עדיין לא סגור';
const iso=(at:number)=>new Date(at).toISOString();
const eventLink=(event:any)=>'/EventDetails?id='+encodeURIComponent(event.id)+'&tab=financial#closing-payment-'+event.closing_followup_payment_id;

function ledgerPayment(payment:any){
 return !!payment?.event_id&&Number.isFinite(Number(payment.amount))&&payment.charge_type!=='exceptional'&&
  payment.agreement_environment!=='qa'&&payment.invoice_environment!=='qa'&&recordedPayment(payment);
}
export function eligiblePayment(payment:any) {
 return ledgerPayment(payment)&&Number(payment.amount)>0;
}
export function openEvent(event:any,now=Date.now()) {
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 return event?.status==='quote'&&event.event_date>=today&&!event.stored_card_qa_only&&!event.whatsapp_buttons_qa_fixture&&
  !(event.closing_payment_only_approved===true&&event.closing_payment_only_approved_by);
}
export function missingSteps(a:any,cardReady:boolean,paid:number) {
 if(!a?.active)return {signature:true,card:false,deposit:false,mode:'office'};
 const signature=!a.signed_at,card=!!a.require_token&&!cardReady;
 const deposit=!!a.require_deposit&&paid+0.005<effectiveDeposit(a);
 return {signature,card,deposit,mode:signature?'agreement':card?(deposit?'agreement':'card'):'office'};
}
export function completionCopy(a:any,steps:any,url:string) {
 const en=(a.notifications?.language||a.snapshot?.message_language)==='en';
 const name=String(a.recipient_name||'').trim();
 const eventName=String(localizedAgreement(a.snapshot,en?'en':'he')?.event_name||'').trim();
 const next=en?[steps.signature&&'sign the agreement',steps.card&&'save a card securely as security',steps.deposit&&'complete the remaining deposit']:
  [steps.signature&&'לחתום על ההסכם',steps.card&&'להשאיר כרטיס אשראי לביטחון',steps.deposit&&'להשלים את יתרת המקדמה'];
 const list=next.filter(Boolean);
 const task=new Intl.ListFormat(en?'en':'he',{style:'long',type:'conjunction'}).format(list);
 if(en)return `Hi${name?' '+name:''},\nThanks! Your payment has come through${eventName?' for '+eventName:''}. We’re nearly there.\nAll that’s left is to ${task}. Once the remaining steps are completed, we can finish confirming your event in our system.\nHere’s the link to ${steps.mode==='card'?'save your card':'continue right where you left off'}:\n${url}\n\nIf you need a hand, we're here.\nShirat HaNevel`;
 return `שלום${name?' '+name:''},\nתודה רבה, התשלום שלכם נקלט בהצלחה${eventName?' עבור '+eventName:''}! אנחנו כבר ממש לקראת סגירה.\nכדי שנוכל לסגור את האירוע במערכת, נשאר רק ${task}.\nאפשר ${steps.mode==='card'?'להשאיר את הכרטיס בצורה מאובטחת':'להמשיך בדיוק מהמקום שבו עצרתם'} כאן:\n${url}\n\nואם תרצו עזרה, אנחנו כאן בשמחה.\nשירת הנבל`;
}
async function config(db:any){
 const rows=await db.AppSettings.filter({setting_key:completionSettingsKey},'-created_date',2);
 const start=rows.length===1?Date.parse(rows[0].setting_value):NaN;
 return Number.isFinite(start)?start:null;
}
async function get(db:any,id:string) {
 return id?db.filter({id},'id',1).then((r:any[])=>r[0]||null):null;
}
// Always check the provider-approved ledger and actual card, never just a UI flag.
async function state(db:any,event:any,now=Date.now()){
 if(!openEvent(event,now))return null;
 const payment=await get(db.Payment,event.closing_followup_payment_id);
 if(!eligiblePayment(payment)||payment.event_id!==event.id)return null;
 const [a,payments,exchangeRows]=await Promise.all([
  get(db.EventAgreement,event.closing_agreement_id),readAll(db.Payment,{event_id:event.id}),
  db.AppSettings.filter({setting_key:'usd_ils_exchange_rate'},'-created_date',2)
 ]);
 const paid=calculateEventBalance(event,[],payments.filter(ledgerPayment),0.18,Number(exchangeRows[0]?.setting_value)||3.6).totalPaid;
 if(paid<=0)return null;
 if(!a?.active||a.event_id!==event.id)return {payment,a:null,steps:missingSteps(null,false,0),chat:''};
 const contact=parseWhatsAppPhone(a.recipient_phone).chatId;
 const [cardSettings,customer]=await Promise.all([
  a.require_token?db.AppSettings.filter({setting_key:{$in:['billing_enabled','stored_cards_env','stored_cards_enabled']}},'-created_date',12):[],
  a.require_token?get(db.BillingCustomer,a.customer_id):null
 ]);
 const cardSetting=(key:string)=>{
  const rows=cardSettings.filter((row:any)=>row.setting_key===key);
  return rows.length===1?rows[0].setting_value:'';
 };
 const card=await get(db.StoredCard,customer?.active_card_id);
 const cardReady=!!(card?.state==='active'&&card.environment==='production'&&cardSetting('stored_cards_env')==='production'&&
  !customer?.deleted_at&&card.customer_id===a.customer_id&&event.billing_customer_id===a.customer_id);
 const steps=missingSteps(a,cardReady,paid);
 return {payment,a,steps,chat:contact,cardUnavailable:steps.card&&!steps.signature&&
 !(cardSetting('stored_cards_env')==='production'&&cardSetting('stored_cards_enabled')==='true'&&cardSetting('billing_enabled')==='true')};
}
const episode=(event:any)=>'closing-completion:'+event.id+':'+event.closing_followup_payment_id+':';
const jobKey=(event:any,a:any,steps:any)=>episode(event)+a.id+':'+steps.mode+':'+Number(steps.signature)+Number(steps.card)+Number(steps.deposit)+':'+a.completion_link_hash.slice(0,16);
const urlFor=(a:any,steps:any)=>APP+'/EventClosing?id='+encodeURIComponent(a.id)+(steps.mode==='card'?'&step=card':'')+'#token='+a.completion_link_token;
const pendingText=(s:any)=>!s.a?'יש להכין הסכם סגירה ולבחור נמען לפני שהלקוח יוכל להשלים את התהליך.':
 [s.steps.signature&&'חתימה על ההסכם',s.steps.card&&'כרטיס אשראי לביטחון',s.steps.deposit&&'יתרת המקדמה'].filter(Boolean).join(', ')||
 'כל השלבים הנדרשים הושלמו, אך האירוע עדיין בהצעת מחיר. יש לבדוק את הסגירה.';
async function notifyAdmins(db:any,e:any,s:any,extra=''){
 const link=eventLink(e);
 const message=(e.event_name||e.family_name||'אירוע')+' — '+pendingText(s)+(extra?' '+extra:'');
 const admins=await db.User.filter({role:'admin'});
 if(!admins.length)throw new Error('No administrator');
 for(const admin of admins){
  const match={user_id:admin.id,related_event_id:e.id,template_type:'CLOSING_COMPLETION',link};
  const existing=await db.InAppNotification.filter(match,'-created_date',1);
  if(!existing.length)await db.InAppNotification.create({...match,user_email:admin.email||'',title,message,is_read:false,is_resolved:false});
  else if(existing[0].message!==message)await db.InAppNotification.update(existing[0].id,{message});
 }
}
async function resolveAdminNotice(db:any,event:any){
 await db.InAppNotification.updateMany({related_event_id:event.id,template_type:'CLOSING_COMPLETION',link:eventLink(event),is_resolved:false},{$set:{is_resolved:true}});
}
async function nextCheck(db:any,e:any,when:string,clear=false){
 await db.Event.updateMany({id:e.id,closing_followup_payment_id:e.closing_followup_payment_id,closing_followup_due:e.closing_followup_due},
  {$set:{closing_followup_due:when,...(clear?{closing_followup_payment_id:''}:{})}});
}
async function processEvent(client:any,enqueue:any,db:any,e:any,now:number){
 // Claim this event even if two watchdogs start at the same instant.
 const claimUntil=iso(now+CHECK);
 const won=await db.Event.updateMany({id:e.id,updated_date:e.updated_date,closing_followup_due:e.closing_followup_due,
  closing_followup_payment_id:e.closing_followup_payment_id},{$set:{closing_followup_due:claimUntil}});
 if(won?.updated!==1)return;
 e=await get(db.Event,e.id);
 if(!e||e.closing_followup_due!==claimUntil)return;
 const current=await state(db,e,now);
 if(!current){await resolveAdminNotice(db,e);await nextCheck(db,e,'',true);return;}
 const {a,steps,chat}=current;
 const jobs=await db.WhatsAppOutbox.filter({source_type:'closing_completion',source_id:e.id},'-created_date',50);
 const matching=jobs.filter((j:any)=>j.idempotency_key?.startsWith(episode(e)));
 const uncertain=matching.some((j:any)=>['unknown','failed'].includes(j.status));
 await notifyAdmins(db,e,current,uncertain?'יש לבדוק את מצב משלוח הודעת ההשלמה בתור.':e.closing_manual_override?'האירוע נמצא במצב סגירה ידני.':current.cardUnavailable?'שמירת כרטיס אינה זמינה בהגדרות.':a&&!chat?'יש לעדכן את מספר הטלפון של נמען ההסכם.':'');
 // No automatic message can manufacture legal terms if the office has not prepared an agreement.
 if(!a||!chat||steps.mode==='office'||e.closing_manual_override||current.cardUnavailable){await nextCheck(db,e,iso(now+HOUR));return;}
 if(matching.some((j:any)=>['accepted','unknown','failed'].includes(j.status))){
  await nextCheck(db,e,iso(now+24*HOUR));return;
 }
 if(matching.some((j:any)=>['queued','retry_wait','sending'].includes(j.status)))return;
 if(a.busy_operation)return;
 // A manually replaced link should not be silently resurrected by a background task.
 if(!a.completion_link_token&&matching.some((j:any)=>j.idempotency_key.startsWith(episode(e)+a.id+':'))){
  await nextCheck(db,e,iso(now+HOUR));return;
 }
 let agreement=a;
 if(!a.completion_link_token||!a.completion_link_hash){
  const token=crypto.randomUUID()+crypto.randomUUID();
  const hash=await digest(token);
  const result=await db.EventAgreement.updateMany({id:a.id,active:true,revision:a.revision,updated_date:a.updated_date,busy_operation:''},
   {$set:{completion_link_token:token,completion_link_hash:hash}});
  if(result?.updated!==1)return;
  agreement={...a,completion_link_token:token,completion_link_hash:hash};
 }
 const key=jobKey(e,agreement,steps);
 if(matching.some((j:any)=>j.idempotency_key===key)){await nextCheck(db,e,iso(now+HOUR));return;}
 const fresh=await get(db.Event,e.id);
 const verified=await state(db,fresh,now);
 if(!verified||verified.a?.id!==agreement.id||verified.steps.mode!==steps.mode||
  verified.steps.signature!==steps.signature||verified.steps.card!==steps.card||verified.steps.deposit!==steps.deposit||
  verified.chat!==chat||verified.cardUnavailable||verified.a.completion_link_hash!==agreement.completion_link_hash)return;
 await enqueue(client,{chatId:chat,messageType:'text',messageText:completionCopy(agreement,steps,urlFor(agreement,steps)),
  context:{sourceType:'closing_completion',sourceId:e.id,idempotencyKey:key}});
}
export async function sweepIncompleteClosings(client:any,enqueue:any,now=Date.now()){
 const db=client.asServiceRole.entities;
 const start=await config(db);
 if(start===null)return {checked:0};
 // Only new records or provider approvals after activation. An edited historical payment cannot enroll a family.
 const payments=await db.Payment.filter({payment_status:{$in:['completed',null,'']},closing_followup_seen:{$ne:true},
  $or:[{created_date:{$gte:iso(start)}},{closing_followup_recorded_at:{$gte:iso(start)}}],updated_date:{$lte:iso(now-WAIT)}},'updated_date',25);
 for(const p of payments){
  try{
   if(!eligiblePayment(p)){await db.Payment.updateMany({id:p.id,updated_date:p.updated_date},{$set:{closing_followup_seen:true}});continue;}
   const e=await get(db.Event,p.event_id);
   if(openEvent(e,now)&&e.closing_followup_payment_id&&e.closing_followup_payment_id!==p.id){
    // If the original payment was reversed, settle its notice before enrolling the new payment.
    const previous=await get(db.Payment,e.closing_followup_payment_id);
    if(!eligiblePayment(previous)||previous.event_id!==e.id){
     await db.Event.updateMany({id:e.id,closing_followup_payment_id:e.closing_followup_payment_id},
      {$set:{closing_followup_due:iso(now)}});
     continue;
    }
   }
   if(openEvent(e,now)&&!e.closing_followup_payment_id){
    const won=await db.Event.updateMany({id:e.id,updated_date:e.updated_date,status:'quote',closing_followup_payment_id:e.closing_followup_payment_id??null},
     {$set:{closing_followup_payment_id:p.id,closing_followup_due:iso(now)}});
    if(won?.updated!==1)continue;
   }
   await db.Payment.updateMany({id:p.id,updated_date:p.updated_date},{$set:{closing_followup_seen:true}});
  }catch{console.warn('[ClosingCompletion] payment check deferred');}
 }
 const due=await db.Event.filter({closing_followup_due:{$gt:'',$lte:iso(now)}},'closing_followup_due',12);
 for(const e of due){try{await processEvent(client,enqueue,db,e,now);}catch{console.warn('[ClosingCompletion] event check deferred');}}
 return {checked:due.length};
}
// Called immediately before transport by the existing queue worker, including after Shabbat/Yom Tov.
export async function inspectClosingCompletionJob(client:any,job:any,now=Date.now()){
 const db=client.asServiceRole.entities;
 if(await config(db)===null)return false;
 const event=await get(db.Event,job.source_id);
 const current=await state(db,event,now);
 if(!current||!current.a||!current.a.completion_link_hash||!current.a.completion_link_token||
    current.steps.mode==='office'||current.cardUnavailable||event.closing_manual_override||current.chat!==job.chat_id)return false;
 const {a,steps}=current;
 if(a.busy_operation)throw Error('Agreement operation in progress');
 return job.idempotency_key===jobKey(event,a,steps)&&job.message_text===completionCopy(a,steps,urlFor(a,steps));
}
