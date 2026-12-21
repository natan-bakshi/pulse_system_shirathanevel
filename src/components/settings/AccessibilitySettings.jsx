import {useLanguage} from '@/i18n/LanguageProvider';
import React,{useRef,useState} from 'react';
import {base44} from '@/api/base44Client';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {initialStatement,parseStatement,statementKey} from '../../../base44/shared/accessibilityStatement.js';

export default function AccessibilitySettings(){
 const {t}=useLanguage();
 const query=useQuery({queryKey:[statementKey],queryFn:async()=>{
  const [row]=await base44.entities.AppSettings.filter({setting_key:statementKey},'-updated_date',1);
  return {id:row?.id,values:row?parseStatement(row.setting_value):initialStatement};
 },staleTime:Infinity});
 if(query.isLoading)return <p role="status">{t("טוען הצהרה…")}</p>;
 if(query.isError)return <Button onClick={()=>query.refetch()}>{t("טעינת ההצהרה נכשלה. נסו שוב")}</Button>;
 return <Editor initial={query.data}/>;
}

function Editor({initial}){
 const {t}=useLanguage();
 const cache=useQueryClient();
 const [values,setValues]=useState(initial.values);
 const [message,setMessage]=useState('');
 const [busy,setBusy]=useState(false);
 const lock=useRef(false);
 const change=e=>{setValues({...values,[e.target.name]:e.target.value});setMessage('');};
 async function save(e){
  e.preventDefault();
  if(lock.current)return;
  let next;
  try{next=parseStatement(JSON.stringify({...values,email:values.email.trim()}));}
  catch{setMessage(t("יש להזין נוסח הצהרה וכתובת דוא״ל תקינה."));return;}
  lock.current=true;setBusy(true);setMessage('');
  try{
   const db=base44.entities.AppSettings;
   const setting_value=JSON.stringify(next);
   const saved=initial.id?await db.update(initial.id,{setting_value}):
    await db.create({setting_key:statementKey,setting_value});
   cache.setQueryData([statementKey],{id:saved.id,values:next});
   cache.invalidateQueries({queryKey:['appSettings']});
   setValues(next);setMessage(t("ההצהרה וכתובת הדוא״ל פורסמו באתר."));
  }catch{setMessage(t("השמירה נכשלה. הטקסט נשמר בטופס. נסו שוב."));}
  finally{lock.current=false;setBusy(false);}
 }
 return <form onSubmit={save} dir="rtl" className="rounded-xl bg-white text-slate-900 p-5 space-y-4">
  <h2 className="font-bold text-xl">{t("הצהרת נגישות")}</h2>
  <p>{t("השמירה מפרסמת את ההצהרה באתר. כתובת הדוא״ל ותאריך העדכון יופיעו מתחת לנוסח.")}</p>
  <fieldset disabled={busy} className="min-w-0 space-y-3">
   <label className="block" htmlFor="statement-text">{t("נוסח ההצהרה")}</label>
   <textarea id="statement-text" name="text" required maxLength={12000} rows={14} className="w-full rounded-md border border-slate-400 p-3 bg-white text-slate-900" value={values.text} onChange={change}/>
   <label className="block" htmlFor="statement-email">{t("דוא״ל לפניות נגישות")}</label>
   <Input id="statement-email" name="email" type="email" dir="ltr" required maxLength={254} value={values.email} onChange={change}/>
   <div className="flex flex-wrap items-center gap-4">
    <Button type="submit" disabled={busy}>{busy?t("שומר…"):t("שמירה ופרסום")}</Button>
    <a className="underline" target="_blank" rel="noopener noreferrer" href="/AccessibilityStatement">{t("צפייה בהצהרה באתר (חלון חדש)")}</a>
   </div>
  </fieldset>
  <p role="status">{message}</p>
 </form>;
}
