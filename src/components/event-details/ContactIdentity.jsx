import React, { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, ClipboardPaste, IdCard, Loader2, Pencil } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import ImageUploadField from "@/components/images/ImageUploadField";
import useImageTransfer from "@/components/images/useImageTransfer";
import { useLanguage } from "@/i18n/LanguageProvider";
import { compressIdImage } from "@/lib/idImage";
import { findContact, normalizeIdentity } from "../../../base44/shared/clientIdentityRules.js";

const call = async (action, body) => {
  const { data } = await base44.functions.invoke("clientIdentity", { action, ...body });
  if (data?.error) throw new Error(data.error);
  return data;
};
const errorText = (error) => error.response?.data?.error || error.message;
const personOf = (contact) => ({ id: contact.id || "", name: contact.name || "", phone: contact.phone || "" });

// Identity numbers and ID photos of the event contacts, for administrators only.
// Kept apart from the contact itself, which suppliers and clients can partly see.
export function useContactIdentities(eventId, enabled) {
  const { data, error, isLoading } = useQuery({
    queryKey: ["clientIdentity", eventId], queryFn: () => call("list", { eventId }), enabled: !!eventId && enabled, staleTime: 60000
  });
  return { entries: data?.contacts || [], signers: data?.signers || [], error, isLoading };
}

export default function ContactIdentity({ eventId, contact, identities }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const saved = findContact(identities.entries.map((entry) => entry.contact), personOf(contact));
  if (identities.isLoading) return null;
  if (identities.error) return <p className="text-xs text-red-700">{t("לא ניתן לטעון את פרטי הזיהוי")}</p>;
  if (!saved) return <p className="text-xs text-gray-500">{t("אפשר להוסיף ת.ז. וצילום אחרי שמירת האירוע")}</p>;
  const identity = identities.entries.find((entry) => entry.contact === saved)?.identity;
  const number = identity?.id_number || identity?.signed_id_number;
  return (
    <div className="text-sm">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <IdCard aria-hidden="true" className="h-4 w-4 text-gray-500" />
        <span>{t("ת.ז.")}: {number ? <bdi>{number}</bdi> : <span className="text-gray-500">{t("לא הוזנה")}</span>}</span>
        <span className="text-gray-500">{identity?.has_image ? t("צילום שמור") : t("אין צילום")}</span>
        <Button type="button" variant="ghost" size="sm" className="h-8" onClick={() => setOpen(true)}><Pencil aria-hidden="true" className="h-3.5 w-3.5" />{t("ת.ז. וצילום")}</Button>
      </div>
      {open && <IdentityDialog eventId={eventId} contact={saved} identity={identity} onClose={() => setOpen(false)} />}
    </div>
  );
}

function IdentityDialog({ eventId, contact, identity, onClose }) {
  const { t, dir } = useLanguage();
  const queryClient = useQueryClient();
  const camera = useRef(null);
  const [number, setNumber] = useState(identity?.id_number || "");
  const [type, setType] = useState(identity?.id_type || "il");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [photo, setPhoto] = useState("");
  const body = { eventId, contact };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["clientIdentity", eventId] });
  const run = async (action) => {
    setBusy(true); setError(""); setMessage("");
    try { await action(); } catch (failure) { setError(errorText(failure)); } finally { setBusy(false); }
  };
  const transfer = useImageTransfer({
    accept: "image/*", maxBytes: 25 * 1024 * 1024, disabled: busy,
    onFile: (file) => run(async () => {
      await call("upload", { ...body, image: await compressIdImage(file) });
      setPhoto("");
      await refresh();
      setMessage(t("הצילום נשמר"));
    })
  });
  const valid = !number.trim() || !!normalizeIdentity(number, type);
  const save = () => run(async () => { await call("save", { ...body, number, type }); await refresh(); onClose(); });
  // Phones have no paste shortcut, so the clipboard is read on an explicit press.
  const paste = () => run(async () => {
    let image;
    try {
      for (const item of await navigator.clipboard.read()) {
        const kind = item.types.find((value) => value.startsWith("image/"));
        if (kind) image = new File([await item.getType(kind)], "clipboard", { type: kind });
      }
    } catch { throw new Error(t("הדפדפן לא אפשר גישה ללוח. אפשר להעלות קובץ או לצלם.")); }
    if (!image) throw new Error(t("אין תמונה בלוח"));
    await call("upload", { ...body, image: await compressIdImage(image) });
    setPhoto("");
    await refresh();
    setMessage(t("הצילום נשמר"));
  });
  const view = () => run(async () => setPhoto((await call("image", body)).image));
  const remove = () => { if (window.confirm(t("להסיר את צילום התעודה?"))) run(async () => { await call("remove_image", body); setPhoto(""); await refresh(); }); };
  const working = busy || transfer.busy;
  return (
    <Dialog open onOpenChange={(next) => { if (!next && !working) onClose(); }}>
      <DialogContent dir={dir} className="max-h-[90dvh] w-[calc(100%-1rem)] max-w-md overflow-y-auto" onPaste={transfer.onPaste}>
        <DialogHeader className="text-start">
          <DialogTitle>{t("תעודת זהות")}{contact.name ? ` · ${contact.name}` : ""}</DialogTitle>
          <DialogDescription>{t("מספר הזהות והצילום גלויים למנהלים בלבד.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <label className="block text-sm font-medium">{t(type === "passport" ? "מספר דרכון / מזהה זר" : "מספר זהות")}
              <Input dir="ltr" autoComplete="off" inputMode={type === "passport" ? "text" : "numeric"} maxLength={24} value={number} aria-invalid={!valid} disabled={working}
                onChange={(event) => setNumber(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (valid) save(); } }} /></label>
            <label className="flex items-center gap-2 text-sm"><Checkbox checked={type === "passport"} disabled={working} onCheckedChange={(checked) => setType(checked === true ? "passport" : "il")} />{t("דרכון / מזהה זר")}</label>
            {!valid && <p className="text-xs text-red-700">{t("המספר אינו תקין. יש לבדוק את הספרות.")}</p>}
            {identity?.signed_id_number && <p className="text-xs text-gray-600">{t("בחתימה על ההסכם הוזן:")} <bdi>{identity.signed_id_number}</bdi> ({identity.signed_name})</p>}
          </div>
          <div className="space-y-2">
            <p className="text-sm font-medium">{t("צילום התעודה")}</p>
            {identity?.has_image && <div className="flex flex-wrap gap-2">
              <Button type="button" variant="outline" size="sm" disabled={working} onClick={view}>{t("הצג צילום")}</Button>
              <Button type="button" variant="ghost" size="sm" className="text-red-700" disabled={working} onClick={remove}>{t("הסר צילום")}</Button>
            </div>}
            {photo && <img src={photo} alt={t("צילום התעודה")} className="w-full rounded border" />}
            <p className="text-xs text-gray-600">{t("לא חובה. הצילום נמחק אוטומטית שנה אחרי האירוע.")}</p>
            <ImageUploadField transfer={transfer} label={t("צילום התעודה")} />
            <div className="flex flex-wrap gap-2">
              <input ref={camera} type="file" accept="image/*" capture="environment" className="sr-only" tabIndex={-1} aria-label={t("צלם עכשיו")} disabled={working} onChange={transfer.onChange} />
              <Button type="button" variant="outline" size="sm" disabled={working} onClick={() => camera.current?.click()}><Camera aria-hidden="true" className="h-4 w-4" />{t("צלם עכשיו")}</Button>
              <Button type="button" variant="outline" size="sm" disabled={working} onClick={paste}><ClipboardPaste aria-hidden="true" className="h-4 w-4" />{t("הדבק מהלוח")}</Button>
            </div>
          </div>
          {error && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">{error}</p>}
          {message && <p role="status" className="text-sm text-green-700">{message}</p>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={working} onClick={onClose}>{t("סגור")}</Button>
            <Button type="button" disabled={working || !valid || (number === (identity?.id_number || "") && type === (identity?.id_type || "il"))} onClick={save}>{working && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin" />}{t("שמור מספר")}</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
