import React,{useState} from 'react';
import {Languages,Loader2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {useLanguage} from '@/i18n/LanguageProvider';
import {externalEnglishEnabled,requestEnglishDraft,translationAccessUrl,englishDraftErrorMessage} from '@/i18n/futureTranslationClient';

// Render only after a secure external endpoint has been configured.
// This never saves content or starts a translation unless clicked.
export default function EnglishDraftButton({source,kind,onDraft,compact=false}){
 const {locale}=useLanguage();
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 const [reviewedSource,setReviewedSource]=useState('');
 const sensitive=true; // Every draft sends source to an external provider; require explicit consent.
 const privacyReviewed=reviewedSource===source;
 if(!externalEnglishEnabled()||!source?.trim())return null;
 const run=async()=>{
  if(sensitive&&!privacyReviewed){
   setError(locale==='en'?'Review the Hebrew text for personal details before sending it to external AI.':'יש לבדוק שאין בטקסט פרטים אישיים לפני שליחתו למתרגם החיצוני.');
   return;
  }
  setBusy(true);setError('');
  try{const draft=await requestEnglishDraft({source,kind});onDraft(draft);}
  catch(err){setError(englishDraftErrorMessage(err,locale));}
  finally{setBusy(false);}
 };
 return <div className="space-y-1">
  {sensitive&&<label className="flex items-start gap-2 text-xs text-muted-foreground">
   <input type="checkbox" className="mt-0.5 shrink-0" checked={privacyReviewed}
    onChange={e=>{setReviewedSource(e.target.checked?source:'');setError('');}}/>
   <span>{locale==='en'?'I reviewed this text and confirm it contains no private customer details. I consent to sending it to external AI for an unapproved draft. I will verify names, meaning, obligations, legal terms and numbers before saving.':'בדקתי שהטקסט אינו מכיל פרטים אישיים של לקוחות, ואני מאשר את שליחתו ל־AI חיצוני לקבלת טיוטה לא מאושרת בלבד. אבדוק שמות, משמעות, התחייבויות, סעיפים משפטיים ומספרים לפני שמירה.'}</span>
  </label>}
  <Button type="button" size="sm" variant="outline" disabled={busy||(sensitive&&!privacyReviewed)}
   onClick={run} className="h-8 gap-1"
   title="The text is sent to your protected Cloudflare translator. A human must verify accuracy before saving.">
    {busy?<Loader2 className="h-3.5 w-3.5 animate-spin"/>:<Languages className="h-3.5 w-3.5"/>}
    {locale==='en'?(compact?'AI draft':'Suggest English wording'):(compact?'טיוטת AI':'הצע תרגום לאנגלית')}
  </Button>
  <a href={translationAccessUrl()} target="_blank" rel="noopener noreferrer"
   className="inline-block text-xs text-muted-foreground underline underline-offset-2">
   {locale==='en'?'Secure translator login (first use)':'התחברות מאובטחת למתרגם (בשימוש ראשון)'}
  </a>
  {error&&<div role="alert" className="text-xs text-destructive space-y-1">
   <p>{locale==='he'&&error==='Translation draft unavailable'?'שירות התרגום אינו זמין כרגע.':error}</p>
   {error&&/התחברות|חיבור|Access|authentication|unavailable|network|login/i.test(error)&&translationAccessUrl()&&
    <a href={translationAccessUrl()} target="_blank" rel="noopener noreferrer" className="block underline underline-offset-2">{locale==='en'?'Open secure translator login, then retry':'פתח התחברות מאובטחת למתרגם ונסה שוב'}</a>}
  </div>}
 </div>;
}
