import {israelDateTime} from "@/lib/israelDate";
import LinkedText from "./LinkedText";
import React,{useEffect,useRef,useState} from "react";
import { useQuery,useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { agreementAction,agreementError,statusLabel } from "@/lib/agreementApi";
import {localizeClosingError} from './closingErrors';
import { Button } from "@/components/ui/button";
import { Dialog,DialogContent,DialogHeader,DialogTitle,DialogDescription } from "@/components/ui/dialog";
import AgreementView from "./AgreementView";
import { localizedSnapshot,exceptionalChargesEnabled } from "./closingI18n";
import { rebalanceMilestones } from "./rebalanceMilestones";
import { toast } from "sonner";
import MilestoneScheduleEditor from '@/components/billing/MilestoneScheduleEditor';
import CurrentPaymentSchedule from '@/components/billing/CurrentPaymentSchedule';
import {useLanguage} from '@/i18n/LanguageProvider';
const input="block w-full min-w-0 rounded-lg border border-input bg-background p-2.5 mt-1.5 text-foreground shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-red-800/30 focus-visible:border-red-800 disabled:opacity-60";
const auditNames={created:"נוצרה גרסת הסכם",link_issued:"הופק קישור",invitation_queued:"הודעת ההזמנה נשמרה בתור",invitation_accepted:"הזמנה התקבלה אצל ספק הוואטסאפ",opened:"הקישור נפתח",verification_sent:"נשלח קוד אימות",verified:"הטלפון אומת",admin_verified:"המנהל אימת באמצעות סיסמה",card_linked:"כרטיס קיים קושר להסכם",signed:"ההסכם נחתם",token_link_created:"נוצר קישור לכרטיס",token_verified:"הכרטיס אומת",deposit_link_created:"נוצר קישור למקדמה",deposit_paid:"המקדמה שולמה",deposit_verified:"תשלום המקדמה אומת מול הספק",event_closed:"האירוע נסגר לפי הנוהל",superseded:"הוחלף בגרסה חדשה",cancelled:"ההסכם בוטל",notification_settings_changed:"עודכנו הגדרות הודעות",amendment_recorded:"תועד שינוי מוסכם",reminder_accepted:"תזכורת התקבלה אצל הספק",reminder_queued:"תזכורת נשמרה בתור WhatsApp",milestones_updated:"אבני הדרך עודכנו לטובת הלקוח",exceptional_notice:"נשלחה הודעה על חיוב חריג",workflow_recovered:"שוחררה פעולה שנקטעה"};
function Notifications({value:n,onChange}){
  const {t: uiTranslate}=useLanguage();
 return <fieldset className="space-y-3 border rounded p-3"><legend>{uiTranslate("שליטה בהודעות מקדימות")}</legend>
  <label className="flex gap-2"><input type="checkbox" checked={!!n.enabled} onChange={e=>onChange({...n,enabled:e.target.checked})}/>{uiTranslate("אפשר תזכורות תשלום אוטומטיות")}</label>
  <div className="grid grid-cols-2 gap-3"><label>{uiTranslate("ימים לפני המועד")}<input type="number" min="0" max="60" className={input} value={n.days} onChange={e=>onChange({...n,days:Number(e.target.value)})}/></label><label>{uiTranslate("שעה מוקדמת ביותר")}<input type="time" className={input} value={n.time} onChange={e=>onChange({...n,time:e.target.value})}/></label></div>
  <label className="block">{uiTranslate("תוכן התזכורת")}<textarea rows={4} className={input} value={n.template} onChange={e=>onChange({...n,template:e.target.value})}/></label>
  <label className="flex gap-2"><input type="checkbox" checked={!!n.notify_admin} onChange={e=>onChange({...n,notify_admin:e.target.checked})}/>{uiTranslate("הודעת אישור למנהל")}</label>
  <p className="text-xs text-gray-600">{uiTranslate("התזכורות נשלחות בהרצה היומית הראשונה לאחר המועד שנבחר, לחיסכון בקרדיטים. לא מתבצעת סליקה אוטומטית.")}</p>
 </fieldset>;
}
export default function EventClosingPanel({event,onChanged}){
  const {t: uiTranslate,dir,locale}=useLanguage();
  const status=state=>statusLabel(state,locale);
 const qc=useQueryClient(),detailsRef=useRef(null),[busy,setBusy]=useState(false),[error,setError]=useState(""),[message,setMessage]=useState(""),[url,setUrl]=useState(""),[draft,setDraft]=useState(null),[notification,setNotification]=useState(null),[amendment,setAmendment]=useState(null),[deliveryHealth,setDeliveryHealth]=useState(null);
 const {data,error:loadError,refetch}=useQuery({queryKey:["eventAgreement",event.id],queryFn:()=>agreementAction("list",{eventId:event.id}),staleTime:45000});
 const a=data?.current;
 const exceptional=exceptionalChargesEnabled(draft);
 const availableLanguages=exceptional?draft?.available_languages:(draft?.available_languages_without_exceptional||draft?.available_languages);
 const englishMissing=(draft?.english_missing||[]).filter(key=>exceptional||key!=="closing_exceptional_text_en.contains_hebrew");
 const [editingMilestones,setEditingMilestones]=useState(false);
 useEffect(()=>{if(error||loadError)detailsRef.current?.setAttribute("open","");},[error,loadError]);
 useEffect(()=>{const stop=base44.entities.EventAgreement.subscribe(c=>{if(c.data?.event_id===event.id||c.id===a?.id)qc.invalidateQueries({queryKey:["eventAgreement",event.id]});});return()=>stop();},[event.id,a?.id,qc]);
 const run=async fn=>{setBusy(true);setError('');setMessage('');try{await fn();await refetch();if(onChanged)await onChanged();}catch(e){setError(localizeClosingError(agreementError(e),locale));}finally{setBusy(false);}};
 const openDraft=()=>run(async()=>{const p=await agreementAction("preview",{eventId:event.id});setDraft({...p,name:"",phone:"",email:"",send_whatsapp:true});});
 useEffect(()=>{const open=e=>{if(e.detail===event.id)openDraft();};window.addEventListener("open-event-closing",open);return()=>window.removeEventListener("open-event-closing",open);},[event.id]);
 const receiptMessage=state=>uiTranslate(state==='accepted'
   ?'ההודעה התקבלה אצל ספק WhatsApp. מסירה לנמען טרם אומתה.'
   :'ההודעה נשמרה בתור WhatsApp וממתינה לאישור הספק. ניתן לבדוק את התקדמותה במעקב.');
 const inspectDelivery=async()=>{
  if(!a?.id)return;
  setBusy(true);setError("");setMessage("");
  try{
   const info=await agreementAction("delivery_health",{agreementId:a.id});
   setDeliveryHealth(info);
   setMessage(uiTranslate("בדיקת WhatsApp הושלמה. לא בוצעה שליחה ללקוח."));
  }catch(e){setError(localizeClosingError(agreementError(e),locale));}
  finally{setBusy(false);}
 };
 const issue=send=>{
   // A previous UNKNOWN/unclassified failure might already have reached
   // WhatsApp. Generating a fresh invitation token would create a NEW
   // idempotency key; never perform such a resend without explicit review.
   const previousAmbiguous=!!send&&(data?.deliveries||[]).some(d=>
     d.kind==='invitation'&&['unknown','dispatching','failed'].includes(d.state));
   if(previousAmbiguous&&!window.confirm(
     uiTranslate("נמצאה הודעת הזמנה קודמת שלא ניתן לאמת אם נמסרה. בדוק תחילה ב'בדוק WhatsApp ללא שליחה' ובחשבון ספק WhatsApp. שליחה חוזרת עלולה ליצור כפילות. האם בדקת ואתה מבקש לשלוח הודעה חדשה בכל זאת?")
   ))return;
   return run(async()=>{
   const r=await agreementAction("issue",{agreementId:a.id,send,
     confirmPriorUncertain:previousAmbiguous});
   setUrl(r.url);
   setMessage(r.warning?localizeClosingError(r.warning,locale):(send?receiptMessage(r.delivery_state):uiTranslate('הקישור מוכן להעתקה.')));
   if(send&&!r.warning)toast.success(r.delivery_state==='accepted'?uiTranslate('התקבל אצל ספק WhatsApp'):uiTranslate('נשמר בתור WhatsApp'),
     {description:receiptMessage(r.delivery_state)});
 });
 };
 const saveDraft=()=>run(async()=>{
  const {send_whatsapp,...payload}=draft;
  const created=await agreementAction("create",{...payload,eventId:event.id});
  setDraft(null);setUrl("");
  if(!send_whatsapp){setMessage(uiTranslate("הגרסה נשמרה. ניתן לשלוח קישור בוואטסאפ או להעתיק אותו."));return;}
  try{
   const r=await agreementAction("issue",{agreementId:created.id,send:true});
   setUrl(r.url);
   if(r.warning){setMessage(uiTranslate('הטופס נשמר, אך שליחת הקישור לא אושרה: ')+localizeClosingError(r.warning,locale));return;}
   setMessage(receiptMessage(r.delivery_state));
   toast.success(r.delivery_state==='accepted'?uiTranslate('התקבל אצל ספק WhatsApp'):uiTranslate('נשמר בתור WhatsApp'),
     {description:receiptMessage(r.delivery_state)});
  }catch(e){throw new Error(uiTranslate('הטופס נשמר, אך מצב שליחת הקישור לא אומת. יש לבדוק את המעקב לפני שליחה חוזרת. ')+localizeClosingError(agreementError(e),locale));}
 });
 const openPdf=(id,kind="signed")=>run(async()=>{const tab=window.open("","_blank");if(tab)tab.opener=null;try{const r=await agreementAction("pdf",{agreementId:id,kind});if(tab)tab.location.replace(r.url);else window.location.assign(r.url);}catch(e){tab?.close();throw e;}});
 const withFormLanguage=(d,language)=>{
   const translations={...d.translations,[d.form_language]:{...d.translations[d.form_language],terms:d.terms,clauses:d.clauses,milestones:d.milestones}};
   const next=translations[language];
   return {...d,translations,form_language:language,terms:next.terms,clauses:next.clauses,
    quote:next.quote_text,quote_summary:next.quote_summary,quote_file:next.quote_file,
    bank_details:next.bank_details,
    milestones:d.milestones.map((m,i)=>({...m,label:next.milestones[i]?.label||m.label}))};
 };
 const changeFormLanguage=language=>setDraft(d=>withFormLanguage(d,language));
 const change=(key,value)=>setDraft(d=>{
   const next={...d,[key]:value};
   if((key==="require_token"||key==="exceptional_enabled")&&exceptionalChargesEnabled(next)&&next.form_language==="en"&&!next.available_languages.includes("en"))
    return withFormLanguage(next,"he");
   return next;
 });
  const toggleDeposit=checked=>setDraft(d=>{
   if(d.milestones.length<2)return {...d,require_deposit:checked};
   return {...d,require_deposit:checked,milestones:rebalanceMilestones(d.milestones,0,checked?d.deposit:0)};
  });
  const removeMilestone=index=>setDraft(d=>{
   if(d.milestones.length<=1)return d;
   const rows=d.milestones.map(m=>({...m}));
   const [removed]=rows.splice(index,1);
   const target=Math.min(index,rows.length-1);
   rows[target].amount=Math.round((Number(rows[target].amount)+Number(removed.amount))*100)/100;
   return {...d,milestones:rows};
  });
 return <section dir={dir} className="rounded-xl border bg-white p-5 space-y-4">
  <div className="flex flex-wrap justify-between gap-3"><h2 className="text-lg font-semibold">{uiTranslate("סגירת אירוע לפי הנוהל")}</h2><div className="flex gap-2"><Button disabled={busy} onClick={openDraft}>{a?uiTranslate("הכן גרסה חדשה"):uiTranslate("הכן טופס לסגירת אירוע")}</Button><Button disabled={busy} variant="outline" onClick={()=>run(()=>refetch())}>{uiTranslate("רענן")}</Button></div></div>
  <p className="text-sm text-gray-600">{uiTranslate("חתימה, כרטיס מאומת ומקדמה לפי דרישות המנהל. שינוי סטטוס ידני של האירוע נשאר זמין ללא תנאים.")}</p>
  <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-2"><p className="font-medium">{uiTranslate("סגירה על בסיס תשלום בלבד — אישור מנהל")}</p><p className="text-sm">{uiTranslate("פטור מפורש גם מחתימה וגם מכרטיס לביטחון. לאחר אישור זה, תשלום שנקלט יספיק לסגירה אוטומטית. יצירת טופס חדש מחזירה את דרישות הנוהל.")}</p><Button variant="outline" disabled={busy} onClick={()=>{const approved=!event.closing_payment_only_approved;if(approved&&!window.confirm(uiTranslate("לאשר לאירוע זה פטור גם מחתימה וגם מכרטיס לביטחון? אם כבר נקלט תשלום, האירוע יוכל להיסגר מיד.")))return;run(async()=>{await agreementAction("payment_only_policy",{eventId:event.id,approved});setMessage(uiTranslate(approved?'נשמר פטור מחתימה ומכרטיס':'בוטל הפטור. סטטוס שכבר עודכן אינו משתנה למפרע.'));});}}>{event.closing_payment_only_approved?uiTranslate("בטל פטור מחתימה ומכרטיס"):uiTranslate("אשר פטור מחתימה ומכרטיס")}</Button>{event.closing_payment_only_approved&&<p className="text-sm">{uiTranslate("הפטור אושר ב־")}{israelDateTime(event.closing_payment_only_approved_at)}</p>}</div>
  <details ref={detailsRef} className="rounded border p-3"><summary className="cursor-pointer font-medium">{uiTranslate("פרטי סגירת האירוע")}</summary><div className="space-y-4 pt-4">
  {a&&<>
   <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">{[["הסכם",status(a.state)],["חתימה",a.signed_at?israelDateTime(a.signed_at):uiTranslate('ממתינה')],["כרטיס",status(a.token_state)+(a.require_token?'':uiTranslate(' · רשות'))],["מקדמה",status(a.deposit_state)+(a.require_deposit?'':uiTranslate(' · רשות'))]].map(([k,v])=><div key={k} className="bg-stone-50 rounded p-3"><p className="text-xs text-gray-600">{uiTranslate(k)}</p><p>{v}</p></div>)}</div>
   <p className="text-sm">{uiTranslate("גרסה")} {a.version} · {a.snapshot.recipient_name} · {a.snapshot.recipient_phone} · PDF: {status(a.pdf_state)} {uiTranslate("· עותק בוואטסאפ:")} {status(a.copy_state)}</p>
   {event.closing_manual_override&&<p className="text-amber-800 text-sm">{uiTranslate("הסטטוס שונה ידנית. השלמת הנוהל הנוכחי לא תדרוס את בחירת המנהל.")}</p>}
   {a.busy_operation&&<p className="text-amber-800">{uiTranslate("פעולה בהסכם בטיפול. אם חלפו חמש דקות והפעולה נקטעה, ניתן לשחרר את נעילת הטופס.")} <Button variant="outline" disabled={busy} onClick={()=>run(()=>agreementAction("recover_workflow",{agreementId:a.id}))}>{uiTranslate("שחרר פעולה שנקטעה")}</Button></p>}
   <div className="flex flex-wrap gap-2">
    <Button disabled={busy} variant="outline" onClick={()=>issue(true)}>{uiTranslate("שלח קישור בוואטסאפ")}</Button>
    <Button disabled={busy} variant="outline" onClick={()=>issue(false)}>{uiTranslate("הפק קישור להעתקה")}</Button>
    <Button disabled={busy} variant="outline" onClick={inspectDelivery}>{uiTranslate("בדוק WhatsApp ללא שליחה")}</Button>
    {a.signed_at&&a.token_state!=="verified"&&<Button disabled={busy} variant="outline" onClick={()=>run(async()=>{await agreementAction("link_existing_card",{eventId:event.id});setMessage(uiTranslate("הכרטיס הקיים קושר להרשאה החתומה"));})}>{uiTranslate("קשר כרטיס קיים להסכם")}</Button>}
    {a.signed_at&&<Button disabled={busy} variant="outline" onClick={()=>openPdf(a.id)}>{uiTranslate("הסכם PDF חתום")}</Button>}
    <Button disabled={busy} variant="outline" onClick={()=>setNotification({notifications:a.notifications,send_copy:a.send_copy})}>{uiTranslate("הגדרות הודעות")}</Button>
    {a.signed_at&&<Button disabled={busy} variant="outline" onClick={()=>setAmendment({description:"",channel:"וואטסאפ",approved_by:"",approved_at:new Date().toISOString().slice(0,16),price_change:0,requires_resign:false})}>{uiTranslate("תעד שינוי מוסכם")}</Button>}
    <Button disabled={busy} variant="ghost" onClick={()=>{if(window.confirm(uiTranslate("לבטל את הקישור והמשך השימוש בטופס? התיעוד החתום יישמר.")))run(async()=>{await agreementAction("cancel",{agreementId:a.id});setUrl("");});}}>{uiTranslate("בטל טופס")}</Button>
   </div>
   {deliveryHealth&&<section aria-label={uiTranslate("אבחון WhatsApp לסגירת אירוע")} className="border rounded-lg p-3 text-sm space-y-2">
     <strong>{uiTranslate("אבחון WhatsApp — קריאה בלבד")}</strong>
     <p>{uiTranslate("פורמט המספר:")} {deliveryHealth.recipientFormat?.valid?uiTranslate("תקין מבחינת מבנה"):uiTranslate("לא תקין")} {uiTranslate("· קידומת:")} {deliveryHealth.recipientFormat?.countryHint||"לא ידוע"}{uiTranslate(". תקינות מבנה אינה אישור שהמספר רשום ב־WhatsApp.")}</p>
     <p>{uiTranslate("התור:")} {deliveryHealth.queue?.enabled?uiTranslate("פעיל"):uiTranslate("אינו פעיל או לא נגיש")} · {deliveryHealth.queue?.paused?uiTranslate("מושהה"):uiTranslate("לא מושהה")} {uiTranslate("· ספק:")} {deliveryHealth.queue?.provider||"לא ידוע"} {uiTranslate("· הרשאות הספק:")} {deliveryHealth.queue?.credentialsConfigured?uiTranslate("מוגדרות"):uiTranslate("חסרות או לא ניתנות לאימות")}</p>
     {deliveryHealth.activeLink?.issued&&<p className="text-amber-800">{uiTranslate("קישור ההסכם הנוכחי עדיין בתוקף, אך המערכת שומרת רק גיבוב מאובטח של הטוקן ולכן אינה יכולה לשחזר את הכתובת הסודית. אם הקישור המקורי נשמר, ניתן להעתיק אותו ידנית. אחרת יש לבדוק את ניסיון WhatsApp הקודם לפני הפקת קישור חדש.")}</p>}
     {(deliveryHealth.attempts||[]).map((item,i)=><div key={i} className="border-t pt-2">
       <p>{israelDateTime(item.attempted_at)} · {uiTranslate(({invitation:'הזמנה להסכם',verification:'קוד אימות',signed_copy:'עותק חתום',milestone:'תזכורת לתשלום'})[item.kind]||item.kind)} {uiTranslate("· מקור:")} {status(item.state)}</p>
       <p>{uiTranslate("רשומה בתור:")} {item.jobFound?(uiTranslate('כן, ')+status(item.queueStatus)):(item.historyComplete?uiTranslate('לא נמצאה'):uiTranslate('לא ניתן לבדוק כעת'))}</p>
       {item.errorLabel&&<p className="text-amber-800">{uiTranslate("אבחון:")} {item.errorLabel}</p>}
     </div>)}
     <p className="text-xs text-muted-foreground">{uiTranslate("לא התבצעה שליחה חוזרת. היעדר רשומה ישנה בתור אינו מוכיח שהודעה לא נמסרה. אישור ספק אינו אישור מסירה ללקוח.")}</p>
   </section>}
   {url&&<div className="space-y-2 bg-blue-50 p-3 rounded"><label>{uiTranslate("קישור פרטי ללקוח")}<input readOnly dir="ltr" className={input} value={url} onFocus={e=>e.target.select()}/></label><Button variant="outline" onClick={()=>run(async()=>{await navigator.clipboard.writeText(url);setMessage(uiTranslate("הקישור הועתק"));})}>{uiTranslate("העתק")}</Button><p className="text-xs">{uiTranslate("לקישור אין מגבלת זמן. הפקת קישור חדש או גרסה חדשה של ההסכם מבטלת את הקישור הקודם ואת ההתחברות דרכו.")}</p></div>}
   {data.deposits?.filter(p=>p.pending).map(p=><div key={p.id} className="rounded bg-amber-50 p-3 text-sm"><p>{uiTranslate("תשלום מקדמה בסך")} {p.amount} {uiTranslate("בבירור. מזהה:")} {p.id}</p>{p.canRecover?<Button disabled={busy} variant="outline" onClick={()=>run(async()=>{await agreementAction("recover_deposit",{eventId:event.id,paymentId:p.id});setMessage(uiTranslate("תוצאת הספק נבדקה מחדש"));})}>{uiTranslate("ברר ואמת מול הספק")}</Button>:<p>{uiTranslate("טרם התקבל מזהה עסקה מהספק. אין ליצור תשלום נוסף לפני בירור.")}</p>}</div>)}
   {a.active&&<div className="space-y-3"><Button disabled={busy||a.busy_operation} variant="outline" onClick={()=>setEditingMilestones(true)}>{uiTranslate("ערוך אבני דרך")}</Button><CurrentPaymentSchedule rows={data.milestones||[]} currency={a.snapshot.currency}/></div>}
   <details><summary className="cursor-pointer font-semibold">{uiTranslate("הנוסח שנשלח — גרסה")} {a.version}</summary><div className="mt-4"><AgreementView snapshot={a.snapshot} language={a.signature?.language||a.snapshot.form_language||"he"} paidAmount={a.deposit_received} busy={busy} onOpenQuote={()=>openPdf(a.id,"quote")}/>{localizedSnapshot(a.snapshot,a.signature?.language||a.snapshot.form_language||"he").clauses.map(c=><div key={c.code} className="mt-4"><h3 className="font-semibold">{c.label}</h3><p className="text-sm"><LinkedText>{c.text}</LinkedText></p></div>)}</div></details>
   <details open><summary className="font-semibold cursor-pointer">{uiTranslate("מעקב פעולות והודעות")}</summary>
    <p className="text-xs text-gray-600 my-2">{uiTranslate("״התקבל אצל ספק הוואטסאפ״ אינו אישור מסירה או קריאה. פתיחת הטופס, אימות וחתימה מתועדים בפועל.")}</p>
    <ol className="space-y-2 max-h-72 overflow-auto">{[...(data.audit||[])].sort((x,y)=>String(y.at).localeCompare(String(x.at))).map(row=><li key={row.id} className="text-sm border-b py-2">{israelDateTime(row.at)} — {uiTranslate(auditNames[row.kind]||row.kind)}</li>)}</ol>
    {(data.deliveries||[]).map(d=><p className="text-xs mt-2" key={d.id}>{israelDateTime(d.attempted_at)} · {uiTranslate(({verification:'קוד אימות',invitation:'הזמנה',signed_copy:'עותק חתום',milestone:'תזכורת',exceptional_notice:'הודעת חיוב חריג'})[d.kind]||d.kind)}: {status(d.state)}</p>)}
   </details>
   {!!data.amendments?.length&&<details><summary className="font-semibold">{uiTranslate("שינויים מתועדים")}</summary>{data.amendments.map(m=><div key={m.id} className="p-3 border-b text-sm"><p className="whitespace-pre-wrap">{m.description}</p><p>{m.channel} · {m.approved_by} · {israelDateTime(m.approved_at)} {uiTranslate("· שינוי במחיר:")} {m.price_change} {a.snapshot.currency}</p>{m.requires_resign&&<p className="text-amber-800">{uiTranslate("נדרשת הסכמה מחודשת — יש להכין גרסה חדשה")}</p>}</div>)}</details>}
  </>}
  {!!data?.agreements?.filter(x=>x.signed_at&&x.id!==a?.id).length&&<details><summary>{uiTranslate("מסמכים חתומים קודמים")}</summary>{data.agreements.filter(x=>x.signed_at&&x.id!==a?.id).map(x=><Button key={x.id} disabled={busy} variant="link" onClick={()=>openPdf(x.id)}>{uiTranslate("PDF גרסה")} {x.version}</Button>)}</details>}
  {(error||loadError)&&<p role="alert" className="text-red-800 whitespace-pre-wrap">{error||agreementError(loadError)}</p>}
  {message&&<p role="status" className="text-sm whitespace-pre-wrap">{message}</p>}
  </div></details>
  <Dialog open={!!draft} onOpenChange={open=>{if(!open&&!busy)setDraft(null);}}><DialogContent dir={dir} className="w-[calc(100vw-1rem)] max-w-3xl max-h-[92dvh] overflow-y-auto rounded-2xl border border-border bg-card p-0 shadow-2xl"><DialogHeader className="border-b border-border bg-muted/40 px-5 py-6 sm:px-8 sm:py-7 text-start"><p className="text-xs font-semibold tracking-wide text-red-800">{uiTranslate("סגירת אירוע ·")} {event.event_name}</p><DialogTitle className="text-xl sm:text-2xl font-bold text-foreground">{uiTranslate("הכנת טופס סגירת אירוע")}</DialogTitle><DialogDescription className="text-sm leading-6">{uiTranslate("הנוסח יישמר כגרסה קבועה. ניתן לערוך את הסעיפים לפני יצירת הטופס.")}</DialogDescription></DialogHeader>
   {draft&&<div className="space-y-5 px-5 py-6 sm:px-8 sm:py-7 text-foreground">
     {(englishMissing.length>0||!draft.english_terms_configured)&&<div role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 space-y-2"><strong>{uiTranslate('אנגלית — נדרשת השלמת פרטים לפני שליחת טופס')}</strong><p>{!draft.english_terms_configured?uiTranslate('יש להגדיר ולבדוק את תנאי ההתקשרות באנגלית בהגדרות החיוב.'):uiTranslate('יש להשלים תרגומים מאושרים לשמות השירותים או לפרטי הבנק. אפשר לעשות זאת בכרטיס האירוע ובמסך התרגומים, ולאחר מכן לפתוח טיוטה חדשה.')}</p>{englishMissing.length>0&&<p dir="ltr" className="break-all text-xs">{englishMissing.slice(0,15).join(' · ')}</p>}</div>}
     {draft.english_pdf_missing&&<p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm">{uiTranslate('לא נמצאה בהיסטוריה הצעת מחיר שמסומנת כמסמך אנגלי. טופס אנגלי יכול להציג תמצית שירותים מתורגמת, אך כדי לצרף PDF באנגלית יש להפיק הצעה אנגלית חדשה לפני שליחת הטופס. אין לצרף PDF עברי כאילו היה באנגלית.')}</p>}
     <div className="grid gap-4 sm:grid-cols-2 rounded-xl border border-border bg-muted/30 p-4"><label className="text-sm font-medium">{uiTranslate("שפת הטופס וההסכם")}<select className={input} value={draft.form_language} onChange={e=>changeFormLanguage(e.target.value)}>{availableLanguages?.map(lang=><option key={lang} value={lang}>{lang==="en"?"English":uiTranslate("עברית")}</option>)}</select></label><label className="text-sm font-medium">{uiTranslate("שפת ההודעות ללקוח")}<select className={input} value={draft.message_language} onChange={e=>setDraft(d=>({...d,message_language:e.target.value,notifications:{...d.notifications,language:e.target.value,template:""}}))}><option value="he">{uiTranslate("עברית")}</option><option value="en">English</option></select></label></div>
    {!!draft.contacts?.length&&<label className="block">{uiTranslate("מילוי מתוך אנשי הקשר באירוע")}<select className={input} defaultValue="" onChange={e=>{const c=draft.contacts[Number(e.target.value)];if(c)setDraft({...draft,name:c.name,phone:c.phone,email:c.email});}}><option value="" disabled>{uiTranslate("בחר איש קשר")}</option>{draft.contacts.map((c,i)=><option key={i} value={i}>{c.name} — {c.phone}</option>)}</select></label>}
    <label className="block">{uiTranslate("שם מלא")}<input className={input} value={draft.name} onChange={e=>change("name",e.target.value)}/></label>
    <div className="rounded-xl border border-border p-4"><label className="block">{uiTranslate("טלפון הלקוח בוואטסאפ — כולל קידומת מדינה")}<input type="tel" dir="ltr" placeholder={uiTranslate("+972501234567 או +15165551234")} className={input} value={draft.phone} onChange={e=>change("phone",e.target.value)}/><span className="block text-xs text-muted-foreground mt-1">{uiTranslate("ללקוח מחו״ל יש להזין מספר מלא עם קידומת המדינה, למשל ‎+1 לארה״ב. תקינות המספר אינה מבטיחה שהיעד רשום ל־WhatsApp.")}</span></label><label className="mt-3 flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="h-4 w-4 accent-red-900" checked={draft.send_whatsapp} onChange={e=>change("send_whatsapp",e.target.checked)}/>{uiTranslate("שלח קישור לחתימה בוואטסאפ עם יצירת הטופס")}</label></div>
    <label className="block">{uiTranslate("אימייל (רשות)")}<input className={input} value={draft.email} onChange={e=>change("email",e.target.value)}/></label>
    <div className="rounded-xl border border-border bg-muted/30 p-4 sm:p-5 space-y-2"><p className="text-sm text-muted-foreground">{uiTranslate("סיכום האירוע")}</p><p className="text-xl font-bold text-foreground">{new Intl.NumberFormat(locale==='en'?'en-US':'he-IL',{style:'currency',currency:draft.currency}).format(draft.total)}</p>{[["require_token","חובת כרטיס מאומת לסגירה"],["require_deposit","חובת מקדמה לסגירה"],["send_copy","שלח ללקוח עותק PDF חתום בוואטסאפ"]].map(([k,l])=><label key={k} className="flex gap-2 mt-2"><input type="checkbox" checked={!!draft[k]} onChange={e=>k==="require_deposit"?toggleDeposit(e.target.checked):change(k,e.target.checked)}/>{uiTranslate(l)}</label>)}{draft.require_token&&<label className="flex gap-2 mt-2"><input type="checkbox" checked={exceptional} onChange={e=>change("exceptional_enabled",e.target.checked)}/>{uiTranslate("כלול הרשאה לחיוב מקרי קצה (200% כברירת מחדל)")}</label>}</div>
    <details className="rounded-xl border border-border p-4 sm:p-5"><summary className="font-semibold cursor-pointer text-foreground">{uiTranslate("תצוגת הצעת המחיר שתצורף")}</summary><p className="whitespace-pre-wrap text-sm leading-7 mt-4 rounded-lg bg-muted/30 p-3">{draft.quote}</p><p className="text-sm text-amber-900 mt-2">{draft.quote_file?uiTranslate('יצורף PDF מההיסטוריה: ')+draft.quote_file.file_name:uiTranslate("אין PDF בהיסטוריית ההצעות. מומלץ להפיק הצעת מחיר לפני הכנת הטופס.")}</p></details>
    <details className="rounded-xl border border-border p-4 sm:p-5"><summary className="cursor-pointer font-semibold text-foreground">{uiTranslate("נוסח ההסכם והרשאות — פרטים נוספים")}</summary><div className="space-y-4 pt-4"><label className="block">{uiTranslate("תנאי ההתקשרות")}<textarea rows={8} className={input} value={draft.terms} onChange={e=>change("terms",e.target.value)}/></label>
    {draft.clauses.map((c,i)=>(c.code==="exceptional"&&!exceptional)||!draft.require_token&&(["token","regular","exceptional"].includes(c.code)||c.code==="fee"&&!draft.require_deposit)?null:<label key={c.code} className="block">{c.label}<textarea className={input} rows={3} value={c.text} onChange={e=>change("clauses",draft.clauses.map((x,j)=>j===i?{...x,text:e.target.value}:x))}/></label>)}
    {draft.require_token&&<div className="grid grid-cols-2 gap-3">{[["regular_cap","תקרת חיוב רגיל"],...(exceptional?[["exceptional_cap","תקרת חיוב חריג"]]:[])].map(([k,l])=><label key={k}>{uiTranslate(l)}<input type="number" min="0" step="0.01" max={k==="regular_cap"&&!exceptional?draft.total:undefined} className={input} value={k==="regular_cap"&&!exceptional?Math.min(draft[k],draft.total):draft[k]} onChange={e=>change(k,Number(e.target.value))}/></label>)}</div>}
    {exceptional&&<p className="text-sm">{uiTranslate("חיוב חריג:")} {draft.exceptional_notice?uiTranslate('הודעה מקדימה והמתנה של ')+draft.exceptional_notice_days+uiTranslate(' ימים לפחות'):uiTranslate("ללא חובת הודעה מקדימה")}{uiTranslate(". ברירת המחדל ניתנת לשינוי בהגדרות החיוב לפני יצירת הסכם.")}</p>}
    </div></details>
    <h3 className="border-b border-border pb-2 text-lg font-bold text-foreground">{uiTranslate("אבני דרך — הראשונה מגדירה את המקדמה")}</h3>
    {draft.existing_deposit>0&&<p className="rounded-lg bg-green-50 p-3 text-sm text-green-900">{uiTranslate("תשלום ראשון בסך")} {draft.existing_deposit} {draft.currency} {uiTranslate("כבר נקלט ומוגדר כמקדמה. הסכום הזה אינו מתווסף לאבני הדרך הבאות.")}</p>}
    <p className="text-sm text-gray-600">{uiTranslate("בשינוי סכום, ההפרש יחולק מאבני הדרך הבאות לפי סדרן. אבן הדרך האחרונה משלימה את היתרה.")}</p>
     {!draft.require_deposit&&<p className="text-sm text-amber-800">{uiTranslate("המקדמה בוטלה; הסכום שלה הועבר לאבן הדרך הבאה. החתימה והכרטיס עדיין נדרשים אם סומנו.")}</p>}
    {draft.milestones.map((m,i)=><div key={i} className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-xl border border-border bg-muted/20 p-4">{[["label","תיאור","text"],["amount","סכום","number"],["due_date","מועד אחרון","date"]].map(([k,l,t])=><label key={k} className="text-sm">{uiTranslate(l)}<input className={input} type={t} disabled={k==="amount"&&(i===draft.milestones.length-1||i===0&&(!draft.require_deposit||draft.existing_deposit>0))} min={t==="number"?"0":undefined} step={t==="number"?"0.01":undefined} value={m[k]} onChange={e=>change("milestones",k==="amount"?rebalanceMilestones(draft.milestones,i,Number(e.target.value)):draft.milestones.map((x,j)=>j===i?{...x,[k]:e.target.value}:x))}/></label>)}<Button variant="ghost" disabled={draft.milestones.length<=1||i===0&&draft.existing_deposit>0&&draft.require_deposit} onClick={()=>removeMilestone(i)}>{uiTranslate("הסר אבן דרך")}</Button></div>)}
    <Button variant="outline" disabled={draft.milestones.length>=12} onClick={()=>change("milestones",[...draft.milestones,{label:draft.form_language==="en"?"Additional payment":"תשלום נוסף",amount:0,due_date:draft.milestones.at(-1)?.due_date||new Date().toISOString().slice(0,10)}])}>{uiTranslate("הוסף אבן דרך")}</Button>
    <details className="rounded-xl border border-border p-4 sm:p-5"><summary className="cursor-pointer font-semibold text-foreground">{uiTranslate("תזכורות והודעות — פרטים נוספים")}</summary><div className="pt-4"><Notifications value={draft.notifications} onChange={n=>change("notifications",n)}/></div></details>
    {a&&<p className="text-amber-800 text-sm">{uiTranslate("יצירת גרסה חדשה תבטל קישורים לגרסה הקודמת. המסמך החתום הקודם נשמר.")}</p>}
    {error&&<p role="alert" className="text-red-800">{error}</p>}
    <div className="border-t border-border pt-5"><Button className="w-full sm:w-auto bg-red-900 text-white hover:bg-red-800" disabled={busy||!draft.name.trim()||!draft.phone.trim()||!draft.terms.trim()} onClick={saveDraft}>{busy?uiTranslate("מטפל בטופס..."):draft.send_whatsapp?uiTranslate('שמור ושלח קישור לחתימה'):uiTranslate('שמור את הטופס והכן לשליחה')}</Button></div>
   </div>}
  </DialogContent></Dialog>
  <Dialog open={!!notification} onOpenChange={open=>{if(!open&&!busy)setNotification(null);}}><DialogContent dir={dir} className="max-h-[90vh] overflow-auto"><DialogHeader><DialogTitle>{uiTranslate("הודעות ללקוח")}</DialogTitle><DialogDescription>{uiTranslate("העדכון חל על הודעות עתידיות. הרשאות הגבייה החתומות אינן משתנות.")}</DialogDescription></DialogHeader>{notification&&<><label className="block">{uiTranslate("שפת הודעות עתידיות")}<select className={input} value={notification.notifications?.language||a.snapshot.message_language||"he"} onChange={e=>setNotification({...notification,notifications:{...notification.notifications,language:e.target.value,template:""}})}><option value="he">{uiTranslate("עברית")}</option><option value="en">English</option></select></label><Notifications value={notification.notifications} onChange={n=>setNotification({...notification,notifications:n})}/><label className="flex gap-2"><input type="checkbox" checked={notification.send_copy} onChange={e=>setNotification({...notification,send_copy:e.target.checked})}/>{uiTranslate("שלח עותק חתום בוואטסאפ")}</label>{error&&<p className="text-red-800">{error}</p>}<Button disabled={busy} onClick={()=>run(async()=>{await agreementAction("notifications",{agreementId:a.id,...notification});setNotification(null);})}>{uiTranslate("שמור הגדרות הודעות")}</Button></>}</DialogContent></Dialog>
  <Dialog open={!!amendment} onOpenChange={open=>{if(!open&&!busy)setAmendment(null);}}><DialogContent dir={dir} className="max-h-[90vh] overflow-auto"><DialogHeader><DialogTitle>{uiTranslate("תיעוד שינוי שהלקוח אישר")}</DialogTitle><DialogDescription>{uiTranslate("התיעוד מצורף להסכם. הוא אינו מגדיל את תקרת החיוב החתומה; שינוי במחיר או בהרשאה מחייב גרסה מוסכמת מעודכנת לפני שימוש בכרטיס.")}</DialogDescription></DialogHeader>{amendment&&<div className="space-y-3">{[["description","תוכן השינוי"],["channel","ערוץ האישור"],["approved_by","מי אישר"]].map(([k,l])=><label key={k}>{uiTranslate(l)}<textarea className={input} value={amendment[k]} onChange={e=>setAmendment({...amendment,[k]:e.target.value})}/></label>)}<label>{uiTranslate("מועד האישור")}<input className={input} type="datetime-local" value={amendment.approved_at} onChange={e=>setAmendment({...amendment,approved_at:e.target.value})}/></label><label>{uiTranslate("שינוי במחיר")}<input className={input} type="number" value={amendment.price_change} onChange={e=>setAmendment({...amendment,price_change:Number(e.target.value)})}/></label><label className="flex gap-2"><input type="checkbox" checked={amendment.requires_resign} onChange={e=>setAmendment({...amendment,requires_resign:e.target.checked})}/>{uiTranslate("נדרשת הסכמה מחודשת")}</label>{error&&<p className="text-red-800">{error}</p>}<Button disabled={busy} onClick={()=>run(async()=>{await agreementAction("amendment",{...amendment,approved_at:new Date(amendment.approved_at).toISOString(),agreementId:a.id});setAmendment(null);})}>{uiTranslate("שמור תיעוד")}</Button></div>}</DialogContent></Dialog>
 {a&&<MilestoneScheduleEditor agreementId={a.id} open={editingMilestones} onClose={()=>setEditingMilestones(false)} onSaved={async()=>{await refetch();if(onChanged)await onChanged();setMessage(uiTranslate("אבני הדרך עודכנו. החתימה והקישור נשמרו; התזכורות יחושבו לפי הלוח החדש."));}}/>}
 </section>;
 }