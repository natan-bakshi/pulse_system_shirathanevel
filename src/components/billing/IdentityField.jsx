import React, { useEffect, useId, useState } from "react";
import { base44 } from "@/api/base44Client";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { billingText } from "@/components/billing/billingI18n";
import { normalizeIdentity } from "../../../base44/shared/clientIdentityRules.js";

// Required above the threshold; below it any typed value is still accepted.
export const identityReady = (value, required) => !required || !!normalizeIdentity(value.identifier, value.identifierType);

// The number already on file for the event, offered until the office types another one.
export function useDefaultIdentity({ enabled, eventId, name = "", phone = "", value, onChange }) {
  const [owner, setOwner] = useState("");
  useEffect(() => {
    setOwner("");
    if (!enabled || !eventId) return;
    let active = true;
    base44.functions.invoke("clientIdentity", { action: "default", eventId, payer: { name, phone } }).then(({ data }) => {
      if (!active || !data?.identity) return;
      onChange((current) => current.identifier ? current : { ...current, identifier: data.identity.number, identifierType: data.identity.type });
      setOwner(data.identity.name);
    }).catch(() => {}); // The server applies the same default, or asks for a number.
    return () => { active = false; };
    // The payer is read once per opened dialog, not on every keystroke.
  }, [enabled, eventId]);
  return value.identifier ? owner : "";
}

export default function IdentityField({ value, onChange, required = false, owner = "", lang = "he" }) {
  const id = useId();
  const text = billingText(lang);
  const set = (patch) => onChange({ ...value, ...patch });
  const invalid = !!value.identifier && !normalizeIdentity(value.identifier, value.identifierType);
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-gray-500">{text.identifier}{required && <span className="text-red-700"> *</span>}</Label>
      <Input id={id} dir="ltr" autoComplete="off" maxLength={24} value={value.identifier || ""} aria-required={required} aria-invalid={required && invalid} onChange={(event) => set({ identifier: event.target.value })} />
      <label className="flex items-center gap-2 text-xs text-gray-600"><Checkbox checked={value.identifierType === "passport"} onCheckedChange={(checked) => set({ identifierType: checked === true ? "passport" : "il" })} />{text.foreignId}</label>
      {owner && <p className="text-xs text-gray-500">{text.identityOf} {owner}</p>}
      {required && !value.identifier && <p className="text-xs text-amber-700">{text.identityRequired}</p>}
      {required && invalid && <p className="text-xs text-red-700">{text.identityInvalid}</p>}
    </div>
  );
}
