import React,{useState,useRef} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {base44} from '@/api/base44Client';
import {useLanguage} from '@/i18n/LanguageProvider';
import {Button} from '@/components/ui/button';
import {defaultCopy} from '../../../base44/shared/quoteFollowupCopy.js';
import {parseWhatsAppPhone} from '../../../base44/shared/whatsappPhone.ts';

const key='quote_followup_v1';
const defaults={enabled:false,days:5,time:'11:00',office:'',copy:defaultCopy};
const input='block mt-1 w-full rounded-md border border-gray-400 bg-white text-gray-900 p-2';
function useConfig(){
 return useQuery({queryKey:[key],queryFn:async()=>{
  const rows=await base44.entities.AppSettings.filter({setting_key:key},'-created_date',2);
  if(rows.length>1)throw Error('Duplicate configuration');
  return {id:rows[0]?.id,data:rows.length?JSON.parse(rows[0].setting_value):defaults};
 },staleTime:60000});
}
export function FollowupSettings(){
 const {locale}=useLanguage(),en=locale==='en';
 const query=useConfig(),cache=useQueryClient();
 const [draft,set]=useState(null),[msg,say]=useState(''),[busy,wait]=useState(false);
 const lock=useRef(false);
 if(query.isError)return <p role="alert">{en?'Unable to load quote follow-up settings':'לא ניתן לטעון את הגדרות המעקב'}</p>;
 if(!query.data)return null;
 const cfg=draft||query.data.data;
 function update(patch){say('');set({...cfg,...patch});}
 async function save(ev){
  ev.preventDefault();
  if(lock.current)return;
  if(cfg.enabled&&!parseWhatsAppPhone(cfg.office).chatId)return say(en?'Check office number':'יש לבדוק את מספר המשרד');
  lock.current=true;wait(true);
  try{
   const db=base44.entities.AppSettings;
   const fields={setting_key:key,setting_value:JSON.stringify(cfg)};
   const row=query.data.id?await db.update(query.data.id,fields):await db.create(fields);
   cache.setQueryData([key],{id:row.id,data:cfg});
   set(null);say(en?'Saved':'ההגדרות נשמרו');
  }catch{say(en?'Save failed':'השמירה נכשלה');}
  finally{wait(false);lock.current=false;}
 }
 return <details className="rounded-xl bg-white text-slate-900 p-4">
  <summary className="cursor-pointer font-semibold">{en?'Customer quote follow-up':'מעקב מול לקוחות אחרי הצעות מחיר'}</summary>
  <form onSubmit={save}><fieldset disabled={busy} className="mt-4 space-y-4 min-w-0">
   <p>{en?'One message after confirmed delivery via quote history. No automatic cancellation without a reply.':'הודעה אחת אחרי מסירה מאומתת דרך היסטוריית ההצעות. בלי תשובה ההצעה נשארת פתוחה.'}</p>
   <label className="block"><input type="checkbox" checked={cfg.enabled} onChange={e=>update({enabled:e.target.checked})}/> {en?'Enable follow-up':'הפעלת מעקב'}</label>
   <label className="block">{en?'Office WhatsApp':'מספר הוואטסאפ של המשרד'}<input className={input} dir="ltr" type="tel" required={cfg.enabled} value={cfg.office} onChange={e=>update({office:e.target.value})}/></label>
   <div className="grid grid-cols-2 gap-3">
    <label>{en?'Days after delivery':'ימים לאחר המסירה'}<input className={input} type="number" min="1" max="60" required value={cfg.days} onChange={e=>update({days:Number(e.target.value)})}/></label>
    <label>{en?'Israel time':'שעת שליחה בישראל'}<input className={input} type="time" required value={cfg.time} onChange={e=>update({time:e.target.value})}/></label>
   </div>
   {['he','en'].map(lang=><details key={lang}>
    <summary>{lang==='he'?'עברית':'English'}</summary>
    <p className="text-sm py-2">{en?'Dynamic fields for greeting, event and wishes':'משתנים לברכה, לאירוע ולאיחול'} { '{{greeting}}  {{occasion}}  {{wish}}' }</p>
    {Object.entries(en?{ask:'Follow-up',thanks:'Farewell',proceed:'Office referral',close:'Booking'}:
     {ask:'התעניינות',thanks:'פרידה',proceed:'פנייה למשרד',close:'סגירה'}).map(([k,title])=>
     <label key={k} className="block my-2">{title}<textarea dir={lang==='he'?'rtl':'ltr'} className={input} rows={6} maxLength={2500}
      value={cfg.copy[lang][k]} onChange={e=>update({copy:{...cfg.copy,[lang]:{...cfg.copy[lang],[k]:e.target.value}}})}/></label>)}
   </details>)}
   <Button type="submit">{en?'Save follow-up settings':'שמירת הגדרות המעקב'}</Button>
   <p role="status">{msg}</p>
  </fieldset></form>
 </details>;
}
export function SendTrackedQuote({eventId,quote}){
 const {locale}=useLanguage(),en=locale==='en';
 const {data}=useConfig();
 const [contacts,setContacts]=useState(null),[chat,choose]=useState(''),[busy,wait]=useState(false),[msg,say]=useState('');
 const lock=useRef(false);
 if(!data?.data.enabled||!quote?.created_at)return null;
 async function run(action){
  if(lock.current)return;
  lock.current=true;wait(true);
  try{
   const {data:r}=await base44.functions.invoke('quoteFollowup',{action,eventId,chat,created:quote.created_at});
   if(action==='contacts'&&r.contacts?.length){setContacts(r.contacts);say('');}
   else if(r.queued){say(en?'Queued for delivery':'ההצעה הועברה לתור השליחה');setContacts(null);}
   else say(en?'Not queued. Check the customer, quote status and previous sends.':'לא נשלח. יש לבדוק את איש הקשר, מצב ההצעה ושליחות קודמות.');
  }catch{say(en?'Check the outbox before retrying.':'יש לבדוק את תור ההודעות לפני ניסיון נוסף.');}
  finally{lock.current=false;wait(false);}
 }
 return <div className="px-2 py-1 text-sm space-y-2">
  {!contacts?<Button type="button" variant="outline" size="sm" disabled={busy} onClick={()=>run('contacts')}>{en?'Send latest PDF with follow-up':'שליחת ההצעה האחרונה עם מעקב'}</Button>:<>
   <label>{en?'Send PDF via WhatsApp to':'שליחת הקובץ בוואטסאפ אל'}
    <select className={input} value={chat} onChange={e=>choose(e.target.value)}>
     <option value="">{en?'Choose customer':'בחירת לקוח'}</option>
     {contacts.map((c,i)=><option key={i} value={c.chat}>{c.name} · {c.phone}</option>)}
    </select>
   </label>
   <p>{en?'One follow-up after confirmed delivery':'לאחר מסירה מאומתת תישלח הודעת מעקב אחת'}</p>
   <Button type="button" disabled={!chat||busy} onClick={()=>run('send')}>{en?'Send PDF':'שליחת ההצעה'}</Button>
   <Button type="button" variant="ghost" disabled={busy} onClick={()=>setContacts(null)}>{en?'Cancel':'ביטול'}</Button>
  </>}
  <p role="status">{msg}</p>
 </div>;
}
