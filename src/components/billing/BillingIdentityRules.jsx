import React from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useLanguage } from "@/i18n/LanguageProvider";

export default function BillingIdentityRules({ settings, onChange }) {
  const { t } = useLanguage();
  const rule = (name, title, note) => {
    const enabled = settings[`${name}_enabled`] === "true";
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div><Label htmlFor={`${name}_enabled`}>{t(title)}</Label><p className="mt-1 text-xs text-gray-500">{t(note)}</p></div>
          <Switch id={`${name}_enabled`} checked={enabled} onCheckedChange={(value) => onChange(`${name}_enabled`, String(value))} />
        </div>
        {enabled && <div className="sm:w-1/2"><Label htmlFor={`${name}_min_amount`}>{t("מעל סכום של (₪)")}</Label><Input id={`${name}_min_amount`} type="number" inputMode="decimal" min="0" dir="ltr" value={settings[`${name}_min_amount`]} onChange={(event) => onChange(`${name}_min_amount`, event.target.value)} /></div>}
      </div>
    );
  };
  return (
    <section className="mt-4 space-y-5 border-t pt-5">
      {rule("invoice_identity", "חובת ת.ז. או ח.פ. בחשבונית", "מעל הסכום, כולל מע\"מ, לא ניתן להפיק חשבונית או קבלה ולפתוח תשלום בלי מספר.")}
      {rule("cash_warning", "התראה על מזומן", "מוצגת כשסך המזומן באירוע עובר את הסכום. לא חוסמת שמירה.")}
      <p className="text-xs text-gray-500">{t("לפי חוק המזומן, בעסקה מעל 6,000 ₪ עסק רשאי לקבל במזומן עד 10% מהמחיר או 6,000 ₪, הנמוך מביניהם.")}</p>
    </section>
  );
}
