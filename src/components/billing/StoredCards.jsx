import ImageUploadField from '@/components/images/ImageUploadField';
import useImageTransfer from '@/components/images/useImageTransfer';
import {readImageDataURL} from '@/components/images/imageTransfer';
import {israelDateTime} from "@/lib/israelDate";
import AgreementChargeForm from "./AgreementChargeForm";
import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import {useLanguage} from '@/i18n/LanguageProvider';

export async function storedCardAction(action, body = {}) {
  const { data } = await base44.functions.invoke("invoice4uStoredCards", { ...body, action });
  return data;
}
const errorText = e => e.response?.data?.error || e.message || "הפעולה לא הושלמה";
const cardLabel = c => c ? ((c.brand || "כרטיס") + " •••• " + (c.card_suffix || "")) : "אין כרטיס שמור";
const inputClass = "w-full rounded border p-2 bg-white";
export function StoredCardSettings({ settings, onChange }) {
  const {t: uiTranslate}=useLanguage();
  return <fieldset className="space-y-3 rounded-lg border p-4" dir="rtl">
    <legend className="font-semibold px-2">{uiTranslate("כרטיסים שמורים ללקוחות")}</legend>
    <label className="flex gap-2 items-center"><input type="checkbox" checked={settings.stored_cards_enabled === "true"} onChange={e => onChange("stored_cards_enabled", String(e.target.checked))} />{uiTranslate("אפשר ניהול כרטיסים שמורים")}</label>
    <label className="block">{uiTranslate("סביבת כרטיסים שמורים")}
      <select className={inputClass} value={settings.stored_cards_env || "qa"} onChange={e => onChange("stored_cards_env", e.target.value)}>
        <option value="qa">{uiTranslate("בדיקות QA — נפרד מהסליקה הרגילה")}</option><option value="production">{uiTranslate("ייצור")}</option>
      </select>
    </label>
    <label className="block">{uiTranslate("לאחר שכל אירועי הלקוח הסתיימו והחובות סולקו")}
      <select className={inputClass} value={settings.stored_cards_cleanup || "off"} onChange={e => onChange("stored_cards_cleanup", e.target.value)}>
        <option value="off">{uiTranslate("הסרה ידנית בלבד")}</option><option value="approval">{uiTranslate("בקש אישור מנהל להסרה")}</option><option value="automatic">{uiTranslate("הסר באופן אוטומטי")}</option>
      </select>
    </label>
    <p className="text-sm text-gray-600">{uiTranslate("הכרטיס משותף לכל אירועי הלקוח. אירוע פעיל, חוב או תשלום בטיפול מונעים הסרה אוטומטית. הפעלת המדיניות אינה מוחקת כרטיסים קיימים מיד; ניתן לטפל בהם ברשימה המרוכזת.")}</p>
    <p className="text-sm text-amber-800">{uiTranslate("הפעלה בייצור זמינה רק לאחר אימות החיבור לספק הסליקה. בדיקות נעשות עם מפתח QA נפרד.")}</p>
  </fieldset>;
}
export default function StoredCardPanel({ event, onChanged }) {
  const { data: settings = [] } = useQuery({ queryKey: ["appSettings"], queryFn: () => base44.entities.AppSettings.list(), staleTime: 180000 });
  const enabled = settings.some(r => r.setting_key === "stored_cards_enabled" && r.setting_value === "true");
  const fallbackEmail=settings.find(r=>r.setting_key==="billing_fallback_email")?.setting_value||"";
  return enabled && event?.id ? <CardPanel event={event} onChanged={onChanged} fallbackEmail={fallbackEmail} /> : null;
}
function CardPanel({ event, onChanged, fallbackEmail }) {
  const {t: uiTranslate}=useLanguage();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [mode, setMode] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [hasMore, setHasMore] = useState(false);
  const [customerSearch, setCustomerSearch] = useState("");
  const [selected, setSelected] = useState("");
  const [form, setForm] = useState({ name: "", phone: "", email: "", identifier: "" });
  const [consent, setConsent] = useState(false);
  const [reference, setReference] = useState("");
  const [providerPaymentId, setProviderPaymentId] = useState("");
  const [consentImage,setConsentImage]=useState("");
  const evidenceLabel=uiTranslate("צילום תכתובת או אישור (במקום מספר או בנוסף לו)");
  const evidence=useImageTransfer({accept:'image/png,image/jpeg',maxBytes:2*1024*1024,
    disabled:busy||!['customer','setup'].includes(mode),
    invalidMessage:uiTranslate("יש לבחור PNG או JPEG עד 2MB"),
    onInvalid:()=>setConsentImage(""),
    onFile:async file=>{setConsentImage("");setConsentImage(await readImageDataURL(file));}});
  const evidenceInput=<div className="space-y-1"><span>{evidenceLabel}</span>
    <ImageUploadField transfer={evidence} label={evidenceLabel}/>
    {consentImage&&<p role="status" className="text-xs text-green-700">{uiTranslate("התמונה צורפה")}</p>}
    <span className="text-xs text-gray-600">{uiTranslate("צילום ההסכמה נשמר באופן פרטי. אין לצרף צילום כרטיס אשראי או פרטי אשראי.")}</span></div>;
  const key = ["storedCard", event.id];
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: key, queryFn: () => storedCardAction("status", { eventId: event.id }), staleTime: 30000
  });
  const customer = data?.customer, card = data?.card;
  useEffect(()=>{const open=e=>{if(e.detail===event.id&&card?.state==="active"&&!customer?.busy)setMode("charge");};window.addEventListener("open-stored-card-charge",open);return()=>window.removeEventListener("open-stored-card-charge",open);},[event.id,card?.state,customer?.busy]);
  useEffect(() => {
    if (!customer?.id) return;
    const stop = base44.entities.BillingCustomer.subscribe(e => {
      if (e.id === customer.id) qc.invalidateQueries({ queryKey: ["storedCard"] });
    });
    const stopCard = base44.entities.StoredCard.subscribe(e => {
      if (e.id === card?.id) qc.invalidateQueries({ queryKey: key });
    });
    return () => { stop(); stopCard(); };
  }, [customer?.id, card?.id, event.id, qc]);
  const run = async fn => {
    setBusy(true); setMessage("");
    try { await fn(); }
    catch (e) { setMessage(errorText(e)); }
    finally { setBusy(false); await refetch(); }
  };
  const changed = async () => {
    qc.invalidateQueries({ queryKey: ["storedCards"] });
    qc.invalidateQueries({ queryKey: ["storedCard"] });
    qc.invalidateQueries({ queryKey: ["eventFinancialDocuments", event.id] });
    if (onChanged) await onChanged();
  };
  const loadCustomers = async (append = false, search = customerSearch) => {
    const result = await storedCardAction("customers", { skip: append ? customers.length : 0, search });
    setCustomers(old => append ? [...old, ...result.customers] : result.customers);
    setHasMore(result.hasMore);
    if (!append) setSelected("");
  };
  const bind = async id => {
    await storedCardAction("bind", { eventId: event.id, customerId: id });
    setMode(null); await changed();
  };
  const remove = async eligibleOnly => {
    if (!window.confirm(uiTranslate("הכרטיס יוסר מהלקוח ומכל האירועים המקושרים אליו. היסטוריית התשלומים תישמר. להסיר?"))) return;
    await run(async () => {
      await storedCardAction("remove", { customerId: customer.id, cardId: card.id, eligibleOnly });
      setMessage(uiTranslate("הכרטיס הוסר מהמערכת")); await changed();
    });
  };
  const unlinkCustomer = async () => {
    if (!window.confirm(uiTranslate("לנתק את הלקוח המשלם מהאירוע הזה בלבד? הלקוח והכרטיס יישארו זמינים לאירועים אחרים."))) return;
    await run(async () => {
      await storedCardAction("unbind", { eventId: event.id, customerId: customer.id });
      setMessage(uiTranslate("הלקוח נותק מהאירוע")); await changed();
    });
  };
  const deleteCustomer = async () => {
    const count = Number(customer?.linked_event_count) || 0;
    const linkedWarning = count > 1 ? " הלקוח מקושר ל-" + count + " אירועים וינותק מכולם." : "";
    const cardWarning = card ? " הכרטיס השמור יוסר גם הוא." : "";
    if (!window.confirm("למחוק את הלקוח המשלם?" + linkedWarning + cardWarning + " היסטוריית התשלומים והמסמכים תישמר.")) return;
    await run(async () => {
      const result = await storedCardAction("delete_customer", { customerId: customer.id });
      setMessage("הלקוח נמחק ונותק מ-" + result.unlinkedEvents + " אירועים" + (result.removedCard ? "; הכרטיס הוסר" : ""));
      await changed();
    });
  };
  return <Card dir="rtl" className="bg-white">
    <CardHeader><CardTitle>{uiTranslate("הכרטיס השמור של הלקוח")}</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      {isLoading ? <p>{uiTranslate("טוען...")}</p> : error ? <p role="alert" className="text-red-700">{errorText(error)}</p> : <>
        <p>{customer ? customer.name + " — " + cardLabel(card) : uiTranslate("יש לקשר לקוח משלם כדי לשמור כרטיס משותף לאירועים שלו.")}</p>
        {card?.environment === "qa" && <p className="text-amber-800">{uiTranslate("כרטיס בדיקה בסביבת QA")}</p>}
        {card?.cleanup_pending && <div className="rounded border border-amber-400 bg-amber-50 p-3">
          <p>{uiTranslate("האירועים הסתיימו והחובות סולקו. נדרש אישור להסרת הכרטיס.")}</p>
          <Button disabled={busy || customer?.busy} className="mt-2 bg-red-800" onClick={() => remove(true)}>{uiTranslate("הסר כרטיס")}</Button>
        </div>}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={busy || customer?.busy} onClick={() => run(async () => {
            setConsentImage(""); setConsent(false); setReference(""); setCustomerSearch(""); await loadCustomers(false, ""); setMode("customer");
          })}>{customer ? uiTranslate("שינוי לקוח משלם") : uiTranslate("בחר לקוח משלם")}</Button>
          {customer && <Button variant="outline" disabled={busy || customer.busy} onClick={() => { setConsent(false); setReference(""); setConsentImage(""); setMode("setup"); }}>{card ? uiTranslate("החלף כרטיס") : uiTranslate("הוסף כרטיס")}</Button>}
          {card?.has_consent_image && <Button variant="outline" disabled={busy} onClick={()=>run(async()=>{const r=await storedCardAction("consent_document",{customerId:customer.id});window.open(r.signed_url,"_blank","noopener,noreferrer");})}>{uiTranslate("צפה באסמכתא להסכמה")}</Button>}
          {card?.state === "active" && <>
            <Button disabled={busy || customer?.busy} onClick={() => setMode("charge")}>{uiTranslate("חיוב מכרטיס שמור")}</Button>
            <Button variant="outline" disabled={busy || customer?.busy} onClick={() => remove(false)}>{uiTranslate("הסר כרטיס בלבד")}</Button>
          </>}
          {customer && <>
            <Button variant="outline" disabled={busy || customer.busy} onClick={unlinkCustomer}>{uiTranslate("נתק מהאירוע בלבד")}</Button>
            <Button variant="outline" className="text-red-700 border-red-300" disabled={busy || customer.busy} onClick={deleteCustomer}>{uiTranslate("מחק לקוח משלם")}</Button>
          </>}
          <Button variant="ghost" disabled={busy} onClick={() => refetch()}>{uiTranslate("רענן")}</Button>
        </div>
        {data?.pending?.kind === "setup" && <div className="rounded bg-blue-50 p-3 space-y-2">
          <p>{uiTranslate("ממתין לאימות שמירת הכרטיס מול הספק. הקישור בתוקף עד")} {israelDateTime(data.pending.expiresAt)} {uiTranslate("(שעון ישראל).")}</p>
          {data.pending.url && <div className="flex gap-2">
            <a href={data.pending.url} target="_blank" rel="noopener noreferrer" className="underline">{uiTranslate("פתח דף שמירת כרטיס")}</a>
            <Button variant="outline" disabled={busy} onClick={() => run(async () => { await navigator.clipboard.writeText(data.pending.url); setMessage(uiTranslate("הקישור הועתק")); })}>{uiTranslate("העתק קישור ללקוח")}</Button>
          </div>}
          {data.pending.url && <Button variant="outline" disabled={busy || !!data.pending.messageState} onClick={()=>run(async()=>{
            const result=await storedCardAction("send_setup_link",{customerId:customer.id,eventId:event.id});
            setMessage(result.manual_review_required?"תוצאת הודעת WhatsApp אינה ודאית; יש לבדוק את התור לפני ניסיון נוסף.":result.queued?"הקישור נשמר בתור WhatsApp וממתין לאישור הספק.":result.sent?"הקישור התקבל אצל ספק WhatsApp; מסירה ללקוח טרם אומתה.":result.warning||"לא אושרה קליטה לתור WhatsApp.");
          })}>{data.pending.messageState==="accepted"?uiTranslate("התקבל אצל ספק WhatsApp"):data.pending.messageState==="queued"?"ממתין בתור WhatsApp":data.pending.messageState?"נדרשת בדיקת שליחה":"שלח קישור בוואטסאפ"}</Button>}
          {data.pending.canRecover && <Button variant="outline" disabled={busy} onClick={() => run(async () => {
            await storedCardAction("recover_setup", { customerId: customer.id }); setMessage(uiTranslate("שמירת הכרטיס אומתה והושלמה")); await changed();
          })}>{uiTranslate("בדוק ואמת כרטיס מול הספק")}</Button>}
          <Button variant="outline" disabled={busy || !data.pending.canCancel} onClick={() => run(async () => { await storedCardAction("cancel_setup", { customerId: customer.id }); await changed(); })}>{uiTranslate("בטל בקשת שמירה")}</Button>
        </div>}
        {customer?.busy && !data?.pending && <div className="rounded bg-amber-50 p-3 space-y-2">
          <p>{uiTranslate("פעולה בטיפול. אם הנעילה נקטעה, ניתן לבדוק אם מותר לשחררה.")}</p>
          <Button variant="outline" disabled={busy} onClick={() => run(async () => { await storedCardAction("force_release", { customerId: customer.id }); setMessage(uiTranslate("הנעילה שוחררה")); await changed(); })}>{uiTranslate("בדוק ושחרר נעילה תקועה")}</Button>
        </div>}
        {data?.pending?.kind === "charge" && <div className="rounded bg-amber-50 p-3">
          <p>{uiTranslate("חיוב בטיפול או בבירור. אין לבצע חיוב נוסף לפני קבלת תוצאה.")}</p>
          <p className="text-xs break-all">{uiTranslate("מזהה פעולה לבירור:")} {data.pending.id}</p>
          <Button variant="outline" disabled={busy} onClick={() => run(async () => {
            const result = await storedCardAction("reconcile", { customerId: customer.id, operationId: data.pending.id });
            setMessage(result.state === "completed" ? "החיוב אומת ונרשם" : "הפעולה עדיין בבירור"); await changed();
          })}>{uiTranslate("ברר תוצאה מול הספק")}</Button>
          {data.pending.state === "unknown" && <div className="space-y-2 pt-2 border-t">
            <p className="text-sm">{uiTranslate("אם הספק אישר את החיוב אך מספר העסקה לא התקבל במערכת, הזן את מזהה העסקה המדויק מ-Invoice4U. המערכת תאמת אותו מול הספק ולא תבצע חיוב נוסף.")}</p>
            <Input aria-label={uiTranslate("מזהה עסקה אצל ספק הסליקה")} value={providerPaymentId} onChange={e => setProviderPaymentId(e.target.value)} placeholder={uiTranslate("מזהה עסקה אצל הספק")} />
            <Button variant="outline" disabled={busy || !providerPaymentId.trim()} onClick={() => {
              if (!window.confirm(uiTranslate("לאשר שיוך של העסקה הזו לתשלום הממתין? הפעולה אינה מחייבת שוב, אך לאחר האימות התשלום ייחשב כשולם."))) return;
              run(async () => {
                const result = await storedCardAction("attach_provider_result", { customerId: customer.id, operationId: data.pending.id, providerPaymentId: providerPaymentId.trim(), confirmed: true });
                setMessage(result.state === "completed" ? "העסקה אומתה ונרשמה כתשלום שהושלם" : "הפעולה עדיין בבירור");
                setProviderPaymentId(""); await changed();
              });
            }}>{uiTranslate("אמת עסקה ורשום תשלום")}</Button>
          </div>}
        </div>}
      </>}
      {message && <p role="status" className="text-sm whitespace-pre-line">{message}</p>}
      <Dialog open={!!mode} onOpenChange={open => { if (!open && !busy && !evidence.busy) setMode(null); }}>
        <DialogContent dir="rtl" className="max-h-[85vh] overflow-y-auto" onPaste={['customer','setup'].includes(mode)?evidence.onPaste:undefined}>
          <DialogHeader><DialogTitle>{mode === "customer" ? uiTranslate("לקוח משלם") : mode === "setup" ? "שמירת כרטיס ללקוח" : "חיוב כרטיס שמור"}</DialogTitle>
            <DialogDescription>{uiTranslate("הכרטיס משותף לכל האירועים המשויכים ללקוח המשלם.")}</DialogDescription></DialogHeader>
          {mode === "customer" && <div className="space-y-3">
            <p className="text-sm text-gray-600">{uiTranslate("לקוחות קיימים מוצגים כאן רק אם כבר שמור להם כרטיס פעיל.")}</p>
            <div className="flex gap-2">
              <Input aria-label={uiTranslate("חיפוש לקוח משלם")} value={customerSearch} onChange={e => setCustomerSearch(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") run(() => loadCustomers(false, customerSearch)); }}
                placeholder={uiTranslate("חיפוש לפי שם, טלפון, אימייל או מזהה")} />
              <Button type="button" variant="outline" disabled={busy} onClick={() => run(() => loadCustomers(false, customerSearch))}>{uiTranslate("חפש")}</Button>
            </div>
            <label className="block">{uiTranslate("לקוח קיים")}<select className={inputClass} value={selected} onChange={e => setSelected(e.target.value)}>
              <option value="">{uiTranslate("בחר לקוח")}</option>{customers.map(c => <option key={c.id} value={c.id}>{c.name} — {c.phone}</option>)}
            </select></label>
            {hasMore && <Button variant="outline" disabled={busy} onClick={() => run(() => loadCustomers(true, customerSearch))}>{uiTranslate("טען לקוחות נוספים")}</Button>}
            <Button disabled={!selected || busy} onClick={() => run(() => bind(selected))}>{uiTranslate("קשר לאירוע")}</Button>
            <p className="font-semibold border-t pt-3">{uiTranslate("לקוח חדש + כרטיס")}</p>
            <p className="text-sm text-amber-900">{form.email.trim()?uiTranslate("מייל הלקוח ישמש בסליקה."):fallbackEmail?"בהיעדר מייל ללקוח יישלח לספק מייל החברה: "+fallbackEmail:"נדרש מייל ללקוח או הגדרת מייל חברה חלופי בהגדרות התשלומים."}</p>
            <p className="text-sm text-gray-600">{uiTranslate("הלקוח יישמר במערכת רק לאחר שהכרטיס יאומת בהצלחה.")}</p>
            {[["name", "שם מלא"], ["phone", "טלפון"], ["email", "אימייל"], ["identifier", "תעודת זהות / ח.פ. (רשות)"]].map(([field, label]) =>
              <label key={field} className="block">{label}<Input type={field === "email" ? "email" : "text"} value={form[field]} onChange={e => setForm({ ...form, [field]: e.target.value })} /></label>)}
            <label className="block">{uiTranslate("אסמכתא להסכמת הלקוח")}<Input value={reference} onChange={e => setReference(e.target.value)} placeholder={uiTranslate("מספר הסכם או הפניה להסכמה מתועדת")} /></label>
            {evidenceInput}
            <label className="flex gap-2"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{uiTranslate("התקבלה הסכמת הלקוח לשמירת הכרטיס ולחיובים בהתאם להסכם")}</label>
            <Button disabled={evidence.busy || busy || !form.name.trim() || !form.phone.trim() || !(form.email.trim() || fallbackEmail) || !consent || (!reference.trim() && !consentImage)} onClick={() => run(async () => {
              const result = await storedCardAction("create_customer_and_setup", {
                eventId: event.id, ...form, consentConfirmed: consent, consentReference: reference, consentImage
              });
              setMode(null);
              setForm({ name: "", phone: "", email: "", identifier: "" }); setConsent(false); setReference("");
              setMessage(uiTranslate("הלקוח נוצר זמנית והקישור המאובטח מוכן. לאחר אימות הכרטיס הלקוח יישמר סופית."));
              await changed();
              if (result.redirectUrl) await navigator.clipboard.writeText(result.redirectUrl).catch(() => {});
            })}>{uiTranslate("הוסף לקוח וצור קישור לכרטיס")}</Button>
          </div>}
          {mode === "setup" && <div className="space-y-3">
            <p>{uiTranslate("פרטי הכרטיס יוזנו בדף המאובטח של Invoice4U. הבקשה מיועדת לשמירה ללא חיוב.")}</p>
            <p className="text-sm text-amber-900">{customer.email?"מייל הלקוח לסליקה: "+customer.email:fallbackEmail?"מייל החברה שישמש בסליקה: "+fallbackEmail:"חסר מייל ללקוח. יש להגדיר מייל חברה חלופי בהגדרות התשלומים לפני יצירת הקישור."}</p>
            <label className="block">{uiTranslate("אסמכתא להסכמת הלקוח")}<Input value={reference} onChange={e => setReference(e.target.value)} placeholder={uiTranslate("מספר הסכם או הפניה להסכמה מתועדת")} /></label>
            {evidenceInput}
            <label className="flex gap-2"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />{uiTranslate("התקבלה הסכמת הלקוח לשמירת הכרטיס ולחיובים בהתאם להסכם")}</label>
            <Button disabled={evidence.busy || busy || !(customer?.email || fallbackEmail) || !consent || (!reference.trim() && !consentImage)} onClick={() => run(async () => {
              await storedCardAction("setup", { eventId: event.id, customerId: customer.id, consentConfirmed: consent, consentReference: reference, consentImage });
              setMode(null); await changed();
            })}>{uiTranslate("צור קישור לשמירת כרטיס")}</Button>
          </div>}
          {mode === "charge" && customer && card && <AgreementChargeForm event={event} customer={customer} card={card} onFinished={async result=>{
            setMessage(result.state === "completed" ? "החיוב הושלם ונרשם" : result.message || "הפעולה בבירור; אין לחייב שוב");
            setMode(null);await changed();
          }}/>}
          {message && <p role="alert" className="text-red-700">{message}</p>}
        </DialogContent>
      </Dialog>
    </CardContent>
  </Card>;
}
export function StoredCardsManager() {
  const {t: uiTranslate}=useLanguage();
  const [skip, setSkip] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(new Map());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ["storedCards", skip, search],
    queryFn: () => storedCardAction("list", { skip, search }), staleTime: 30000 });
  const selection = row => ({
    customerId: row.customer.id, cardId: row.card?.id || "", name: row.customer.name,
    linkedEventCount: Number(row.customer.linked_event_count) || 0, eligible: row.eligible
  });
  const toggle = row => setSelected(old => {
    const next = new Map(old);
    if (next.has(row.customer.id)) next.delete(row.customer.id); else next.set(row.customer.id, selection(row));
    return next;
  });
  const runSearch = () => {
    setSkip(0); setSelected(new Map()); setSearch(searchInput.trim());
  };
  const selectAll = async () => {
    setBusy(true); setMessage("");
    try {
      const next = new Map();
      for (let offset = 0; ; offset += 20) {
        const page = await storedCardAction("list", { skip: offset, search });
        for (const row of page.rows) next.set(row.customer.id, selection(row));
        if (!page.hasMore) break;
      }
      setSelected(next);
    } catch (e) { setMessage(errorText(e)); } finally { setBusy(false); }
  };
  const removeSelected = async () => {
    const items = [...selected.values()].filter(item => item.cardId);
    if (!items.length) return;
    if (!window.confirm("להסיר " + items.length + " כרטיסים מהלקוחות שנבחרו? לפני כל הסרה תיבדק מדיניות הסרת הכרטיס.")) return;
    setBusy(true); setMessage("");
    const results = [];
    try {
      for (let i = 0; i < items.length; i += 20) {
        const result = await storedCardAction("bulk_remove", { items: items.slice(i, i + 20) });
        results.push(...result.results);
        setSelected(old => {
          const next = new Map(old);
          for (const r of result.results) if (r.status === "removed") next.delete(r.customerId);
          return next;
        });
      }
      setMessage("כרטיסים שהוסרו: " + results.filter(r => r.status === "removed").length +
        " · דולגו: " + results.filter(r => r.status === "skipped").length + " · נכשלו: " + results.filter(r => r.status === "error").length);
    } catch (e) {
      setMessage("הפעולה נעצרה לאחר הסרת " + results.filter(r => r.status === "removed").length + " כרטיסים. " + errorText(e));
    } finally { setBusy(false); await refetch(); }
  };
  const deleteSelected = async () => {
    const items = [...selected.values()];
    const linkedCount = items.reduce((sum, item) => sum + item.linkedEventCount, 0);
    const cardCount = items.filter(item => item.cardId).length;
    if (!window.confirm("למחוק " + items.length + " לקוחות משלמים? " +
      (linkedCount ? "הם ינותקו מ-" + linkedCount + " שיוכי אירועים. " : "") +
      (cardCount ? cardCount + " כרטיסים שמורים יוסרו. " : "") +
      "היסטוריית תשלומים ומסמכים תישמר.")) return;
    setBusy(true); setMessage("");
    const results = [];
    try {
      for (let i = 0; i < items.length; i += 20) {
        const result = await storedCardAction("bulk_delete_customers", { items: items.slice(i, i + 20) });
        results.push(...result.results);
        setSelected(old => {
          const next = new Map(old);
          for (const r of result.results) if (r.status === "deleted") next.delete(r.customerId);
          return next;
        });
      }
      setMessage("לקוחות שנמחקו: " + results.filter(r => r.status === "deleted").length +
        " · דולגו: " + results.filter(r => r.status === "skipped").length + " · נכשלו: " + results.filter(r => r.status === "error").length);
    } catch (e) {
      setMessage("הפעולה נעצרה לאחר מחיקת " + results.filter(r => r.status === "deleted").length + " לקוחות. " + errorText(e));
    } finally { setBusy(false); await refetch(); }
  };
  const selectedCardCount = [...selected.values()].filter(item => item.cardId).length;
  return <Card dir="rtl"><CardHeader><CardTitle>{uiTranslate("ניהול לקוחות משלמים וכרטיסים")}</CardTitle></CardHeader><CardContent className="space-y-4">
    <p>{uiTranslate("ניתן לבחור כל לקוח, עם כרטיס או בלעדיו. הסרת כרטיס בלבד כפופה למדיניות הסיום והחובות; מחיקת לקוח מנתקת אותו מכל האירועים.")}</p>
    <div className="flex gap-2">
      <Input aria-label={uiTranslate("חיפוש ברשימת לקוחות משלמים")} value={searchInput} onChange={e => setSearchInput(e.target.value)}
        onKeyDown={e => { if (e.key === "Enter") runSearch(); }} placeholder={uiTranslate("חיפוש לפי שם, טלפון, אימייל או מזהה")} />
      <Button type="button" variant="outline" disabled={busy} onClick={runSearch}>{uiTranslate("חפש")}</Button>
    </div>
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy} onClick={selectAll}>{uiTranslate("בחר את כל התוצאות")}</Button>
      <Button variant="outline" disabled={busy || !selected.size} onClick={() => setSelected(new Map())}>{uiTranslate("נקה בחירה")}</Button>
      <Button disabled={busy || !selectedCardCount} onClick={removeSelected}>{uiTranslate("הסר")} {selectedCardCount} {uiTranslate("כרטיסים")}</Button>
      <Button variant="outline" className="text-red-700 border-red-300" disabled={busy || !selected.size} onClick={deleteSelected}>{uiTranslate("מחק")} {selected.size} {uiTranslate("לקוחות")}</Button>
      <Button variant="ghost" disabled={busy} onClick={() => refetch()}>{uiTranslate("רענן")}</Button>
    </div>
    {isLoading && <p>{uiTranslate("טוען...")}</p>}{error && <p role="alert">{errorText(error)}</p>}
    <div className="overflow-x-auto"><table className="w-full text-right text-sm"><thead><tr><th>{uiTranslate("בחירה")}</th><th>{uiTranslate("לקוח")}</th><th>{uiTranslate("כרטיס")}</th><th>{uiTranslate("אירועים")}</th><th>{uiTranslate("מצב כרטיס")}</th></tr></thead>
      <tbody>{data?.rows.map(row => <tr key={row.customer.id} className="border-t"><td className="py-3"><input aria-label={"בחר " + row.customer.name} type="checkbox" disabled={busy} checked={selected.has(row.customer.id)} onChange={() => toggle(row)} /></td>
        <td>{row.customer.name}</td><td>{cardLabel(row.card)}{row.card?.environment === "qa" && " (QA)"}</td>
        <td>{row.customer.linked_event_count || 0}</td><td>{row.reason}</td></tr>)}</tbody>
    </table></div>
    <div className="flex gap-2"><Button variant="outline" disabled={busy || !skip} onClick={() => setSkip(Math.max(0, skip - 20))}>{uiTranslate("הקודם")}</Button><Button variant="outline" disabled={busy || !data?.hasMore} onClick={() => setSkip(skip + 20)}>{uiTranslate("הבא")}</Button></div>
    {message && <p role="status">{message}</p>}
  </CardContent></Card>;
}