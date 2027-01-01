import {replacementMessage,renewalMessage,entryMessage} from '../../base44/shared/agreementLink.ts';
import {normalizeIdentity} from '../../base44/shared/clientIdentityRules.js';
import LinkedText from "@/components/billing/LinkedText";
import ClosingIntroduction from "@/components/billing/ClosingIntroduction";
import {securityExplanation,outstandingClosingSteps} from "@/components/billing/closingGuidance";
import React,{useCallback,useEffect,useRef,useState} from "react";
import { agreementAction,agreementError,statusLabel } from "@/lib/agreementApi";
import AgreementView from "@/components/billing/AgreementView";
import { base44 } from "@/api/base44Client";
import AdminClosingVerification from "@/components/billing/AdminClosingVerification";
import ClosingStatus from "@/components/billing/ClosingStatus";
import { closingText,localizedSnapshot } from "@/components/billing/closingI18n";
import {localizeClosingError} from '@/components/billing/closingErrors';
import { Button } from "@/components/ui/button";
import {useLanguage} from '@/i18n/LanguageProvider';
const field="w-full rounded-md border p-3 bg-white";
function SignaturePad({onChange,clearLabel="נקה חתימה"}) {
 const canvas=useRef(null),lines=useRef([]),drawing=useRef(false);
 const repaint=()=>{const c=canvas.current;if(!c)return;const ctx=c.getContext("2d");ctx.clearRect(0,0,c.width,c.height);ctx.strokeStyle="#172033";ctx.lineWidth=2.5;ctx.lineCap="round";for(const stroke of lines.current){ctx.beginPath();stroke.forEach(([x,y],i)=>i?ctx.lineTo(x*c.width,y*c.height):ctx.moveTo(x*c.width,y*c.height));ctx.stroke();}};
 const point=e=>{const r=canvas.current.getBoundingClientRect();return [Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))];};
 return <div><canvas ref={canvas} width={900} height={260} aria-label={clearLabel==="Clear signature"?"Signature area: draw with a finger or mouse":"שטח חתימה: יש לצייר באצבע או בעכבר"} className="w-full h-40 border-2 rounded-md bg-white touch-none"
 onPointerDown={e=>{drawing.current=true;canvas.current.setPointerCapture(e.pointerId);lines.current.push([point(e)]);}}
 onPointerMove={e=>{if(drawing.current){lines.current.at(-1).push(point(e));repaint();}}}
 onPointerUp={e=>{if(!drawing.current)return;lines.current.at(-1).push(point(e));drawing.current=false;onChange(lines.current.map(s=>s.map(p=>[...p])));repaint();}}
 onPointerCancel={()=>{drawing.current=false;lines.current.pop();onChange([...lines.current]);repaint();}} />
 <Button type="button" variant="ghost" onClick={()=>{lines.current=[];repaint();onChange([]);}}>{clearLabel}</Button></div>;
}
export default function EventClosing(){
  const {t: uiTranslate,locale:uiLocale}=useLanguage();
 const id=new URLSearchParams(location.search).get("id")||"";
 const auth=useRef(null);
 if(!auth.current){
  const key="agreement:"+id;let saved={};try{saved=JSON.parse(sessionStorage.getItem(key)||"{}");}catch{}
  const link=new URLSearchParams(location.hash.slice(1)),token=link.get("token"),entry=link.get("entry");
  auth.current=token||entry?{...(token?{token}:{entry}),session:crypto.randomUUID()+crypto.randomUUID()}:saved;
  if(token||entry){sessionStorage.setItem(key,JSON.stringify(auth.current));history.replaceState(null,"",location.pathname+location.search);}
 }
 const [agreement,setAgreement]=useState(null),[opened,setOpened]=useState(null),[sent,setSent]=useState(false),[code,setCode]=useState("");
 const [language,setLanguage]=useState(()=>new URLSearchParams(window.location.search).get('lang')==='en'||uiLocale==='en'?'en':'he');
 const [introSeen,setIntroSeen]=useState(false);
 const intentionalDeparture=useRef(false);
 const outstanding=outstandingClosingSteps(agreement,language);
 const incomplete=agreement?!agreement.completed_at&&outstanding.length>0:!!opened;
 const exitText=(language==='en'?"You can return using the latest link sent to you. Items still to complete: ":'אפשר לחזור לטופס דרך הקישור האחרון שקיבלתם. להשלמה נותרו: ')+(agreement?outstanding.join(' · '):(language==='en'?'Phone verification and the event form':'אימות הטלפון והשלמת הטופס'))+(language==='en'?'. Would you like to leave this page?':' . לצאת מהעמוד כעת?');
 useEffect(()=>{
  if(!incomplete)return;
  const unload=e=>{if(intentionalDeparture.current)return;e.preventDefault();e.returnValue="";};
  const link=e=>{
   const a=e.target.closest?.("a[href]");if(!a||a.target==="_blank"||a.hasAttribute("download")||e.ctrlKey||e.metaKey||e.shiftKey||e.button!==0)return;
   if(a.getAttribute("href")?.startsWith("#"))return;
   if(!window.confirm(exitText)){e.preventDefault();e.stopPropagation();}else intentionalDeparture.current=true;
  };
  const reset=()=>{intentionalDeparture.current=false;};
  window.addEventListener("beforeunload",unload);document.addEventListener("click",link,true);window.addEventListener("pageshow",reset);
  return()=>{window.removeEventListener("beforeunload",unload);document.removeEventListener("click",link,true);window.removeEventListener("pageshow",reset);};
 },[incomplete,exitText]);
 const userSelectedLanguage=useRef(false);
 const [isAdmin,setIsAdmin]=useState(false),[adminPassword,setAdminPassword]=useState("");
 const [busy,setBusy]=useState(false),[error,setError]=useState(""),[info,setInfo]=useState("");
 const [name,setName]=useState(""),[role,setRole]=useState(""),[strokes,setStrokes]=useState([]),[accepted,setAccepted]=useState({});
 const [idNumber,setIdNumber]=useState(''),[idType,setIdType]=useState('il');
 const identity=normalizeIdentity(idNumber,idType);
 const [invalidLink,setInvalidLink]=useState('');
 const entering=!agreement&&!!auth.current.entry;
 const call=useCallback(async(action,body={})=>{
  try{return await agreementAction(action,{agreementId:id,...auth.current,...body});}
  catch(e){
   const message=agreementError(e);
   if(message===replacementMessage||message==='הקישור אינו זמין או בוטל'||message===renewalMessage){
    setAgreement(null);setCode('');setSent(false);setAdminPassword('');
    if(message===renewalMessage){
     auth.current={token:auth.current.token,session:crypto.randomUUID()+crypto.randomUUID()};
     try{sessionStorage.setItem('agreement:'+id,JSON.stringify(auth.current));}catch{}
     setInfo(message);
    }else{
     // A one-tap tab holds no reusable link: once its session ends, start from the latest link.
     setOpened(null);setInvalidLink(!auth.current.token&&message==='הקישור אינו זמין או בוטל'?entryMessage:message);
    }
   }
   throw e;
  }
 },[id]);
 const run=async fn=>{setBusy(true);setError('');setInfo('');try{return await fn();}catch(e){setError(localizeClosingError(agreementError(e),language));return false;}finally{setBusy(false);}};
 const refresh=useCallback(async()=>{
  if(auth.current.entry){
   const attempt=action=>agreementAction(action,{agreementId:id,...auth.current});
   const a=await attempt("verify_entry").catch(async e=>{
    if(e.response?.status!==403)throw e;
    // The entry may have succeeded while its reply was lost; this tab's session proves it.
    return attempt("view").catch(error=>{if(error.response?.status!==403)throw error;return null;});
   });
   if(!a){setInvalidLink(entryMessage);return;}
   const params=new URLSearchParams(location.search);
   if(a.signed_at&&a.require_token){params.set("step","card");history.replaceState(null,"",location.pathname+"?"+params);}
   auth.current={session:auth.current.session,verified:true};
   try{sessionStorage.setItem("agreement:"+id,JSON.stringify(auth.current));}catch{}
   setAgreement(a);if(!userSelectedLanguage.current)setLanguage(a.signature?.language||a.snapshot?.form_language||"he");
   setName(a.snapshot.recipient_name||'');
   return;
  }
  if(auth.current.verified){try{const a=await call("view");setAgreement(a);if(!userSelectedLanguage.current)setLanguage(a.signature?.language||a.snapshot?.form_language||"he");return;}catch(e){if(e.response?.status!==403)throw e;auth.current.verified=false;}}
  const opening=await call('open');
  setOpened(opening);
  if(!userSelectedLanguage.current)
   setLanguage(opening.form_language==='en'?'en':'he');
 },[call,id]);
 useEffect(()=>{let active=true;base44.auth.me().then(u=>{if(active)setIsAdmin(u?.role==="admin");}).catch(()=>{});return()=>{active=false;};},[]);
 useEffect(()=>{const previous=document.title;const meta=document.createElement('meta');meta.name='referrer';meta.content='no-referrer';document.head.appendChild(meta);run(refresh);return()=>{document.title=previous;meta.remove();};},[refresh]);
 useEffect(()=>{document.title=language==='en'?'Event details and signature — Shirat HaNevel':'פרטי האירוע וחתימה — שירת הנבל';},[language]);
 useEffect(()=>{const focus=()=>{if(auth.current.verified&&!busy)refresh().catch(()=>{});};window.addEventListener("focus",focus);return()=>window.removeEventListener("focus",focus);},[refresh,busy]);
 const redirect=async action=>{const result=await call(action);if(result.redirectUrl&&/^https:\/\//.test(result.redirectUrl)){intentionalDeparture.current=true;location.assign(result.redirectUrl);}else await refresh();};
 const pdf=async(kind)=>{const tab=window.open("","_blank");if(tab)tab.opener=null;try{const r=await call("document",{kind});if(r.url){if(tab)tab.location.replace(r.url);else location.assign(r.url);}}catch(e){tab?.close();throw e;}};
 const t=closingText[language]||closingText.he;
 const view=agreement?localizedSnapshot(agreement.snapshot,language):null;
 const statusActions={agreement,language,busy,onToken:()=>run(()=>redirect("token")),onDeposit:()=>run(()=>redirect("deposit")),onBank:()=>run(async()=>{const a=await call("choose_deposit_method",{method:"bank"});setAgreement(a);return true;}),onPdf:()=>run(()=>pdf("signed")),onQuote:()=>run(()=>pdf("quote")),onRefresh:()=>run(refresh)};
 if(invalidLink)return <main dir={language==='en'?'ltr':'rtl'} className="min-h-screen bg-stone-50 px-4 py-12 text-stone-900">
  <article className="mx-auto max-w-lg space-y-4 rounded-2xl bg-white p-6 shadow">
   <h1 className="text-xl font-bold">{language==='en'?'Inactive link':'הקישור אינו פעיל'}</h1>
   <p role="alert">{localizeClosingError(invalidLink,language)}</p>
  </article>
 </main>;
 if(agreement?.completed_at||(new URLSearchParams(location.search).get("step")==="card"&&agreement?.signed_at&&agreement.require_token&&(!agreement.require_deposit||agreement.deposit_state==="paid")))return <main dir={language==="en"?"ltr":"rtl"} className="min-h-screen bg-gradient-to-b from-stone-100 via-amber-50/30 to-white px-3 py-6 sm:px-6 sm:py-10 text-stone-800"><article className="mx-auto max-w-2xl rounded-3xl border border-stone-200 bg-white p-5 sm:p-10 shadow-lg"><ClosingStatus {...statusActions}/>{error&&<p role="alert" className="rounded bg-red-50 text-red-800 p-4 mt-5">{error}</p>}</article></main>;
 return <main dir={language==="en"?"ltr":"rtl"} className="min-h-screen bg-gradient-to-b from-stone-100 via-amber-50/30 to-white py-5 sm:py-10 px-3 sm:px-6 text-stone-800"><article className="mx-auto max-w-4xl rounded-3xl border border-stone-200 bg-white p-4 sm:p-10 space-y-7 shadow-lg">
  <header className="text-center border-b border-amber-100 pb-6"><p className="text-red-900 font-semibold tracking-wide">{t.brand}</p><h1 className="text-2xl sm:text-3xl font-bold text-red-950 mt-3">{t.title}</h1><p className="text-stone-500 mt-3 text-sm">{t.subtitle}</p></header>
  {opened&&!agreement&&<div className="flex justify-end"><label className="text-sm font-medium">{language==='en'?'Form language':'שפת הטופס'}<select aria-label={language==='en'?'Form language':'שפת הטופס'} className="ms-2 rounded border p-2" value={language} onChange={event=>{userSelectedLanguage.current=true;setLanguage(event.target.value);}}><option value="he">{uiTranslate('עברית')}</option>{opened.available_languages?.includes('en')&&<option value="en">English</option>}</select></label></div>}
  <nav aria-label={language==='en'?'Steps to complete the event form':'שלבי סגירת האירוע'} className="grid grid-cols-3 gap-2 text-xs sm:text-sm">{t.steps.map((label,i)=><div key={label} className={"text-center rounded-lg py-3 "+((!agreement?0:agreement.signed_at?2:1)===i?"bg-red-900 text-white":"bg-stone-100 text-stone-600")}>{i+1}. {label}</div>)}</nav>
  {entering&&<section className="space-y-4 text-center">{busy||!error?<p role="status">{language==="en"?"Opening your event details…":"פותחים את פרטי האירוע שלכם…"}</p>:<Button variant="outline" onClick={()=>run(refresh)}>{t.retry}</Button>}</section>}
  {!agreement&&!entering&&<section className="space-y-4"><p>{t.verifyIntro} {opened?.phone||""}.</p>
   <Button disabled={busy||!opened} onClick={()=>run(async()=>{await call('otp',{language});setSent(true);setInfo(language==="en"?"A code was sent via WhatsApp and expires in 10 minutes.":"קוד נשלח לוואטסאפ שלך, ותוקפו 10 דקות.");})}>{sent?t.resendCode:t.sendCode}</Button>
   {sent&&<form className="space-y-3" onSubmit={e=>{e.preventDefault();run(async()=>{const a=await call("verify",{code});auth.current.verified=true;sessionStorage.setItem("agreement:"+id,JSON.stringify(auth.current));setAgreement(a);if(!userSelectedLanguage.current)setLanguage(a.signature?.language||a.snapshot?.form_language||'he');setName(a.snapshot.recipient_name||'');if(new URLSearchParams(location.search).get('step')==='card')await refresh();});}}>
    <label className="block">{t.code}<input className={field} autoComplete="one-time-code" inputMode="numeric" maxLength={6} value={code} onChange={e=>setCode(e.target.value.replace(/\D/g,""))} /></label>
    <Button disabled={busy||code.length!==6}>{t.verify}</Button></form>}
   {isAdmin&&<AdminClosingVerification password={adminPassword} onChange={setAdminPassword} busy={busy} ready={!!opened} language={language} onSubmit={()=>run(async()=>{const a=await call("admin_verify",{password:adminPassword});setAdminPassword("");auth.current.verified=true;sessionStorage.setItem("agreement:"+id,JSON.stringify(auth.current));setAgreement(a);if(!userSelectedLanguage.current)setLanguage(a.signature?.language||a.snapshot?.form_language||'he');setName(a.snapshot.recipient_name||'');})}/>}
   {!opened&&!busy&&<Button variant="outline" onClick={()=>run(refresh)}>{t.retry}</Button>}
  </section>}
  {agreement&&<>
   <ClosingIntroduction agreement={agreement} language={language} open={!introSeen} onClose={()=>setIntroSeen(true)}/>
   <div className="flex flex-wrap justify-between gap-2"><Button variant="link" onClick={()=>setIntroSeen(false)}>{language==="en"?"What does this process include?":"מה כולל התהליך?"}</Button></div>
   {incomplete&&<aside role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-7"><strong>{language==="en"?"Still needed to complete the process:":"להשלמת התהליך עדיין נדרשים:"}</strong><ul className="list-disc list-inside">{outstanding.map(step=><li key={step}>{step}</li>)}</ul>{agreement.deposit_method==="bank"&&<p>{language==="en"?"You may return after the transfer is recorded; your saved signature is retained.":"אפשר לחזור לאחר רישום ההעברה; החתימה שנשמרה נשארת בתוקף."}</p>}</aside>}
   {agreement.require_token&&<aside className="rounded-xl border border-amber-200 bg-amber-50/60 p-5 text-sm leading-7"><h2 className="font-bold text-red-950 mb-2">{language==="en"?"The card is security for the agreement":"הכרטיס הוא ביטחון לקיום ההסכם"}</h2>{securityExplanation[language]||securityExplanation.he}</aside>}
   <div className="flex justify-end"><label className="text-sm">{language==="en"?"Form language":"שפת הטופס"}<select aria-label={language==="en"?"Form language":"שפת הטופס"} className="ms-2 rounded border p-2" value={language} disabled={!!agreement.signed_at} onChange={e=>{userSelectedLanguage.current=true;setLanguage(e.target.value);setAccepted({});}}><option value="he">{uiTranslate("עברית")}</option>{agreement.snapshot.translations?.en?.terms&&<option value="en">English</option>}</select></label></div>
   <p className="text-sm text-slate-600">{t.version} {agreement.version} · {t.state}: {statusLabel(agreement.state,language)}</p>
   <AgreementView snapshot={agreement.snapshot} currentMilestones={agreement.payment_schedule?.milestones} effectiveDeposit={agreement.effective_deposit} language={language} paidAmount={agreement.deposit_received} busy={busy} onOpenQuote={()=>run(()=>pdf("quote"))}/>
   <section className="space-y-4"><h2 className="text-xl font-semibold">{t.consents}</h2>{view.clauses.map(c=><label key={c.code} className="block border border-stone-200 rounded-xl p-5 bg-stone-50/50">
    <span className="font-semibold block mb-2">{c.label}</span><LinkedText className="text-sm leading-7">{c.text}</LinkedText>
    <span className="flex items-start gap-3 mt-3"><input className="mt-1 w-5 h-5" type="checkbox" disabled={!!agreement.signed_at||busy} checked={!!(agreement.signed_at?agreement.signature?.accepted?.[c.code]:accepted[c.code])} onChange={e=>setAccepted({...accepted,[c.code]:e.target.checked})}/>{t.accept}</span>
   </label>)}</section>
   {!agreement.signed_at?<section className="space-y-4 border-t pt-5"><h2 className="text-xl font-semibold">{t.signature}</h2>
    <label className="block">{t.name}<input className={field} value={name} onChange={e=>setName(e.target.value)}/></label>
    <div className="space-y-2">
     <label className="block">{idType==="passport"?t.passport:t.idNumber}<input className={field} dir="ltr" required aria-required="true" autoComplete="off" inputMode={idType==="passport"?"text":"numeric"} maxLength={24} value={idNumber} aria-invalid={!!idNumber&&!identity} aria-describedby="signer-id-help" onChange={e=>setIdNumber(e.target.value)}/></label>
     {idNumber.replace(/\D/g,"").length>=(idType==="passport"?5:9)&&!identity&&<p role="alert" className="text-sm text-red-800">{t.idInvalid}</p>}
     <label className="flex items-center gap-3 text-sm"><input type="checkbox" className="w-5 h-5" checked={idType==="passport"} onChange={e=>setIdType(e.target.checked?"passport":"il")}/>{t.usePassport}</label>
     <p id="signer-id-help" className="text-sm text-stone-500">{t.idHelp}</p>
    </div>
    <label className="block">{t.role}<input className={field} value={role} onChange={e=>setRole(e.target.value)}/></label>
    <p className="text-sm">{t.signHelp}</p>
         <SignaturePad onChange={setStrokes} clearLabel={t.clear}/>
    <Button className="w-full bg-red-900" disabled={busy||name.trim().length<2||!identity||!strokes.length||view.clauses.some(c=>!accepted[c.code])} onClick={()=>run(async()=>{const a=await call("sign",{name,role,id_number:idNumber,id_type:idType,strokes,accepted,language,contentHash:agreement.content_hash});setAgreement(a);setInfo(language==="en"?"Your signature is saved. You can now complete the closing requirements.":"החתימה נשמרה. אפשר כעת להשלים את דרישות סגירת האירוע.");})}>{busy?t.saving:t.sign}</Button>
   </section>:<ClosingStatus {...statusActions}/>}
  </>}
  {busy&&<p role="status">{t.working}</p>}
  {error&&<p role="alert" className="rounded bg-red-50 text-red-800 p-4 whitespace-pre-wrap">{error}</p>}
  {info&&<p role="status" className="rounded bg-blue-50 p-4">{info}</p>}
 </article></main>;
}