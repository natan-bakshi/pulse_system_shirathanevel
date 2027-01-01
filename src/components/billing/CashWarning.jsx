import React from "react";
import { billingText } from "@/components/billing/billingI18n";
import { cashWarning } from "../../../base44/shared/clientIdentityRules.js";

// A reminder only: it never blocks saving. Switched on and off in the billing settings.
export default function CashWarning({ payments, currency = "ILS", settings = {}, lang = "he" }) {
  const warning = cashWarning(payments, currency, settings);
  if (!warning) return null;
  return <p role="status" className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">{billingText(lang).cashWarning(warning.total.toLocaleString(), warning.minimum.toLocaleString())}</p>;
}
