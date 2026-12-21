import {useLanguage} from '@/i18n/LanguageProvider';
import React,{useEffect,useState} from 'react';
import {base44} from '@/api/base44Client';
import {initialStatement,parseStatement} from '../../../base44/shared/accessibilityStatement.js';

export default function AccessibilityStatement(){
 const {t}=useLanguage();
 const [statement,setStatement]=useState(null);
 const [error,setError]=useState(false);
 useEffect(()=>{
  let active=true;
  document.title='הצהרת נגישות | שירת הנבל';
  base44.functions.invoke('accessibilityStatement',{}).then(({data})=>{
   const values=parseStatement(JSON.stringify(data));
   if(active)setStatement({...values,updated:new Date(data.updated).toLocaleDateString('he-IL',{timeZone:'Asia/Jerusalem'})});
  }).catch(()=>{if(active)setError(true);});
  return ()=>{active=false;};
 },[]);
 const email=statement?.email||initialStatement.email;
 return <main lang="he" dir="rtl" className="min-h-screen bg-white text-slate-950 px-5 pt-10 pb-20">
  <article className="mx-auto max-w-2xl space-y-5 text-lg leading-relaxed break-words">
   <h1 className="text-3xl font-bold">{t("הצהרת נגישות | שירת הנבל")}</h1>
   {statement?<><p>{t("עדכון אחרון")} {statement.updated}</p><div className="whitespace-pre-wrap">{statement.text}</div></>:
    error?<p role="alert">{t("לא הצלחנו לטעון את ההצהרה העדכנית.")} <button className="underline" onClick={()=>location.reload()}>{t("טעינה חוזרת")}</button></p>:<p role="status">{t("טוען הצהרה…")}</p>}
   {(statement||error)&&<p>{t("לפניות נגישות")} <a dir="ltr" className="underline text-blue-800" href={'mailto:'+email}>{email}</a></p>}
  </article>
 </main>;
}
