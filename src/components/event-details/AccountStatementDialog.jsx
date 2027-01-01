import React, {useCallback,useEffect,useRef,useState} from 'react';
import {Copy,Download,FileText,Link2,Loader2,RefreshCw,Share2} from 'lucide-react';
import {base44} from '@/api/base44Client';
import {Button} from '@/components/ui/button';
import {Dialog,DialogContent,DialogDescription,DialogHeader,DialogTitle} from '@/components/ui/dialog';
import {useLanguage} from '@/i18n/LanguageProvider';
import DialogLanguageToggle from '@/components/billing/DialogLanguageToggle';
import {englishQuoteIssuesFromError,englishQuoteVisibleSamplesFromError} from '@/i18n/englishQuoteIssues';

const preview=(eventId,language)=>base44.functions.invoke('eventAccountStatement',{eventId,action:'preview',language}).then(r=>r.data);
const money=(value,currency)=>new Intl.NumberFormat('he-IL',{style:'currency',currency:currency||'ILS'}).format(value);
const status=e=>e?.response?.status||e?.status;
const contactValue=c=>({fullName:String(c?.name||c?.full_name||'').trim(),phone:String(c?.phone||c?.mobile||'').trim(),email:String(c?.email||c?.mail||'').trim(),isInterestedInInvoice:true});
function downloadFile(file){
 const url=URL.createObjectURL(file),a=document.createElement('a');
 a.href=url;a.download=file.name;document.body.appendChild(a);a.click();a.remove();
 setTimeout(()=>URL.revokeObjectURL(url),30000);
}

export default function AccountStatementDialog({eventId,contacts=[],onOpenChange,onLinkPrepared,language='he',onLanguageChange,onReviewEnglish}){
 const {t,dir}=useLanguage();
 const [snapshot,setSnapshot]=useState(null),[pdf,setPdf]=useState(null),[busy,setBusy]=useState('load');
 const [message,setMessage]=useState(''),[error,setError]=useState(''),[issues,setIssues]=useState(null);
 const options=contacts.map(contactValue).filter(c=>c.fullName&&c.phone);
 const [payer,setPayer]=useState(()=>options[0]||contactValue({}));
 const active=useRef(true),lock=useRef(true),textRef=useRef(null);
 const handleLoadError=useCallback(e=>{const fields=englishQuoteIssuesFromError(e);if(fields!==null){setIssues({fields,samples:englishQuoteVisibleSamplesFromError(e)});setError('יש להשלים את התרגומים החסרים לפני הפקת מצב חשבון באנגלית.');}else setError('לא ניתן לטעון את מצב החשבון. נסו שוב.');},[]);
 const load=useCallback(async()=>{
  const data=await preview(eventId,language);
  if(!data?.revision||typeof data.text!=='string')throw new Error('Invalid statement');
  if(active.current){setSnapshot(data);setPdf(null);}
  return data;
 },[eventId,language]);
 useEffect(()=>{
  active.current=true;lock.current=true;setBusy('load');
  load().catch(e=>{if(active.current)handleLoadError(e);})
   .finally(()=>{if(active.current){lock.current=false;setBusy('');}});
  return()=>{active.current=false;};
 },[load,handleLoadError]);
 async function run(kind,action){
  if(lock.current)return;
  lock.current=true;setBusy(kind);setError('');setMessage('');
  try{await action();}finally{if(active.current){lock.current=false;setBusy('');}}
 }
 const refresh=()=>run('load',async()=>{
  setSnapshot(null);setPdf(null);setIssues(null);
  try{await load();}catch(e){handleLoadError(e);}
 });
 const prepare=()=>run('pdf',async()=>{
  try{
   const {data}=await base44.functions.invoke('eventAccountStatement',{eventId,action:'pdf',revision:snapshot.revision,language});
   if(!data?.pdfBase64||data.revision!==snapshot.revision)throw new Error('Invalid PDF');
   const bytes=Uint8Array.from(atob(data.pdfBase64),c=>c.charCodeAt(0));
   const file=new File([bytes],data.fileName||'account-statement.pdf',{type:'application/pdf'});
   if(active.current){setPdf(file);setMessage('ה-PDF מוכן להורדה או לשיתוף.');}
  }catch(e){
   if(status(e)===409){setSnapshot(null);setPdf(null);try{await load();setError('מצב החשבון השתנה. הנתונים עודכנו; יש להכין PDF מחדש.');}catch(e){handleLoadError(e);}}
   else if(englishQuoteIssuesFromError(e)!==null){setSnapshot(null);setPdf(null);handleLoadError(e);}
   else setError('לא ניתן להכין PDF כרגע. אפשר עדיין להעתיק או לשתף את הטקסט.');
  }
 });
 const prepareLink=()=>run('link',async()=>{
  setPdf(null);
  try{
   await base44.functions.invoke('invoice4uCreateClearingRequest',{eventId,amount:snapshot.summary.balance,
    chargeType:'regular',mode:'statement_link',payer,language});
   onLinkPrepared?.();
   const next=await load();
   if(['ready','self'].includes(next.linkState))setMessage('קישור התשלום צורף למסמך. לא נשלחה הודעה ללקוח.');
   else setError('קישור התשלום אינו זמין כרגע. יש לבדוק את מצב התשלומים.');
  }catch(e){
   if(e.response?.data?.identity_required){setError(e.response.data.error+'. '+t('אפשר להוסיף אותה בכרטיס אנשי הקשר של האירוע.'));return;}
   setSnapshot(null);
   try{const next=await load();if(['ready','self'].includes(next.linkState)){onLinkPrepared?.();setMessage('קישור התשלום צורף למסמך. לא נשלחה הודעה ללקוח.');return;}}catch{/* retry preview manually */}
   setError('לא ניתן להכין קישור כרגע. מצב התשלומים נבדק מחדש; אין ליצור בקשה נוספת לפני בירור.');
  }
 });
 async function copy(){
  setError('');setMessage('');
  try{await navigator.clipboard.writeText(snapshot.text);setMessage('הטקסט הועתק');}
  catch{
   textRef.current?.focus();textRef.current?.select();
   try{if(document.execCommand('copy')){setMessage('הטקסט הועתק');return;}}catch{/* manual fallback */}
   setMessage('הטקסט מסומן. אפשר להעתיק אותו ידנית.');
  }
 }
 async function shareText(){
  if(!navigator.share){await copy();return;}
  setError('');setMessage('');
  try{await navigator.share({text:snapshot.text});}catch(e){if(e.name!=='AbortError')await copy();}
 }
 async function sharePdf(){
  if(!pdf)return;
  try{if(navigator.canShare?.({files:[pdf]})&&navigator.share)await navigator.share({files:[pdf]});else downloadFile(pdf);}
  catch(e){if(e.name!=='AbortError')setError('השיתוף לא הצליח. ניתן להוריד את ה-PDF.');}
 }
 return <Dialog open onOpenChange={open=>{if(!open&&!lock.current)onOpenChange(false);}}>
  <DialogContent dir={dir} className="max-w-lg w-[calc(100%-1rem)] max-h-[90dvh] overflow-y-auto gap-4">
   <DialogHeader className="text-start pe-6">
    <DialogTitle className="flex items-center justify-between gap-2"><span>{t('מצב חשבון')}</span>{onLanguageChange&&!busy&&<DialogLanguageToggle lang={language} onChange={v=>{if(!lock.current)onLanguageChange(v);}}/>}</DialogTitle>
    <DialogDescription>{t('סיכום עדכני ללקוח, להעתקה או לשליחה כמסמך.')}</DialogDescription>
   </DialogHeader>
   {snapshot?<><div className="grid grid-cols-3 rounded-lg bg-muted/60 p-3 gap-2 text-center">
    {[[t('סה״כ'),snapshot.summary.total],[t('שולם'),snapshot.summary.paid],[t(snapshot.summary.balance<0?'יתרת זכות':snapshot.summary.balance===0?'שולם במלואו':'יתרה לתשלום'),Math.abs(snapshot.summary.balance)]].map(([label,value],i)=><div key={i} className={i===2?'font-semibold text-primary':'text-foreground'}><div className="text-xs">{label}</div><div className="text-sm font-semibold tabular-nums break-words" dir="ltr">{money(value,snapshot.currency)}</div></div>)}
   </div>
   <div>
    <div className="flex items-center justify-between gap-2 mb-1"><label htmlFor="statement-preview" className="text-sm font-medium">{t('תצוגה מקדימה')}</label><Button variant="ghost" size="sm" disabled={!!busy} onClick={refresh}><RefreshCw className="h-3.5 w-3.5 me-1"/>{t('רענן')}</Button></div>
    <textarea id="statement-preview" ref={textRef} dir={language==='en'?'ltr':'rtl'} readOnly value={snapshot.text} rows={9} className="w-full resize-y min-h-32 rounded-md border bg-background p-3 text-sm leading-relaxed"/>
   </div>
   {snapshot.summary.balance>0&&<div className="space-y-2 rounded-md border p-3 text-sm">
    {['ready','self'].includes(snapshot.linkState)?<div className="flex items-center gap-2 text-emerald-700"><Link2 className="w-4 h-4"/>{t(snapshot.linkState==='self'?'קישור לסליקה עצמית צורף לסיכום':'קישור לתשלום צורף לסיכום')}</div>:snapshot.linkState==='create'?<>
     <div className="flex items-center justify-between gap-2"><span className="font-medium">{t('קישור לתשלום')}</span><Button size="sm" variant="outline" disabled={!!busy||!payer.fullName.trim()||!payer.phone.trim()} onClick={prepareLink}>{busy==='link'?<Loader2 className="w-4 h-4 animate-spin me-1"/>:<Link2 className="w-4 h-4 me-1"/>}{t('הכן קישור')}</Button></div>
     {options.length>1&&<select aria-label={t('איש קשר לתשלום')} className="w-full rounded border p-2 bg-background" value={options.findIndex(c=>c.phone===payer.phone&&c.fullName===payer.fullName)} onChange={e=>setPayer(options[Number(e.target.value)])} disabled={!!busy}>{options.map((c,i)=><option key={i} value={i}>{c.fullName}</option>)}</select>}
     {!options.length&&<div className="grid grid-cols-2 gap-2"><input aria-label={t('שם מלא')} placeholder={t('שם מלא')} value={payer.fullName} onChange={e=>setPayer(p=>({...p,fullName:e.target.value}))} className="min-w-0 rounded border p-2" disabled={!!busy}/><input type="tel" dir="ltr" aria-label={t('טלפון')} placeholder={t('טלפון')} value={payer.phone} onChange={e=>setPayer(p=>({...p,phone:e.target.value}))} className="min-w-0 rounded border p-2" disabled={!!busy}/></div>}
     {options.length===1&&<p className="text-xs text-muted-foreground">{options[0].fullName}</p>}
     <p className="text-xs text-muted-foreground">{t('הכנת הקישור אינה מחייבת ואינה שולחת הודעה ללקוח.')}</p>
    </>:<p className="text-muted-foreground text-xs">{t(snapshot.linkState==='blocked'?'קיים תשלום בבירור או קישור שאינו מתאים ליתרה. יש לבדוק בלשונית התשלומים.':'קישור לתשלום אינו זמין בהגדרות הסליקה הנוכחיות.')}</p>}
    {snapshot.bankTranslationMissing?<p role="alert" className="text-xs text-amber-800">{t('פרטי הבנק המקוריים נשמרו במסמך. אפשר להגדיר נוסח באנגלית בהגדרות התשלומים.')}</p>:!snapshot.hasBankDetails&&<p className="text-xs text-muted-foreground">{t('לא הוגדרו פרטי חשבון להעברה בהגדרות התשלומים.')}</p>}
   </div>}
   <div className="grid grid-cols-2 gap-2">
    <Button variant="outline" disabled={!!busy} onClick={copy}><Copy className="h-4 w-4 me-2"/>{t('העתק טקסט')}</Button>
    <Button variant="outline" disabled={!!busy} onClick={shareText}><Share2 className="h-4 w-4 me-2"/>{t('שתף טקסט')}</Button>
    {!pdf?<Button className="col-span-2" disabled={!!busy} onClick={prepare}>{busy==='pdf'?<Loader2 className="h-4 w-4 me-2 animate-spin"/>:<FileText className="h-4 w-4 me-2"/>}{t(busy==='pdf'?'מכין PDF…':'הכן PDF')}</Button>:<>
     <Button disabled={!!busy} onClick={()=>downloadFile(pdf)}><Download className="h-4 w-4 me-2"/>{t('הורד PDF')}</Button>
     <Button disabled={!!busy} onClick={sharePdf}><Share2 className="h-4 w-4 me-2"/>{t('שתף PDF')}</Button>
    </>}
   </div>
   </>:busy?<div role="status" className="flex justify-center items-center gap-2 py-10 text-sm"><Loader2 className="h-5 w-5 animate-spin"/>{t('טוען מצב חשבון…')}</div>:<div className="flex gap-2 flex-wrap">{issues&&onReviewEnglish&&<Button onClick={()=>onReviewEnglish(issues.fields,issues.samples)}>{t('עריכת פרטי אירוע באנגלית')}</Button>}<Button variant="outline" onClick={refresh}>{t('טעינה חוזרת')}</Button></div>}
   {(error||message)&&<p role={error?'alert':'status'} className={'text-sm '+(error?'text-red-700':'text-emerald-700')}>{t(error||message)}</p>}
   {busy&&snapshot&&<span role="status" className="sr-only">{t('הפעולה מתבצעת…')}</span>}
  </DialogContent>
 </Dialog>;
}
