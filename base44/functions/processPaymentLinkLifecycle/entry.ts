import { processAgreementMilestones } from "../../shared/agreementLifecycle.ts";
import { loadMilestonePaymentBalance } from "../../shared/milestonePaymentBalance.ts";
import { readAll } from "../../shared/eventReadiness.ts";
import { afterCardRelevantChange } from "../../shared/storedCards.ts";
import { createClientFromRequest } from "npm:@base44/sdk@0.8.48";
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { renderClientMessage, sendClientMessage } from "../../shared/clientBillingMessages.ts";
import {customerBusinessName} from '../../shared/customerMessageTone.ts';

// מריצה יומית על דרישות תשלום בקישור שטרם שולמו:
// 1. שולחת תזכורת ללקוח כמה ימים לפני תפוגת הקישור.
// 2. מבטלת אוטומטית דרישות שפג תוקפן, כדי שלא יצטברו תשלומים "ממתינים" לנצח.
export default async function(req) {
  try {
    const base44 = withRateLimitRetry(createClientFromRequest(req));
    const user = await base44.auth.me();
    if (user?.role !== "admin") return Response.json({ error: "Forbidden" }, { status: 403 });
    const input = await req.json().catch(() => ({}));
    const settings = await base44.asServiceRole.entities.AppSettings.list();
    const config = Object.fromEntries(settings.map((item) => [item.setting_key, item.setting_value]));
    // Read-only verification: no reminders, no charges, no record updates.
    if (input.dryRun === true) {
      if (!input.eventId) return Response.json({ error: "חסר מזהה אירוע לבדיקה" }, { status: 400 });
      const rows = await readAll(base44.asServiceRole.entities.PaymentMilestone, { event_id: input.eventId });
      const milestones = [];
      for (const row of rows) {
        const balance = await loadMilestonePaymentBalance(base44.asServiceRole, input.eventId, row.id, config);
        milestones.push({ id: row.id, position: row.position, cumulativeAmount: balance.cumulativeAmount, totalPaid: balance.totalPaid, outstanding: balance.outstanding, paid: balance.paid, shouldSend: balance.shouldSend && row.notification_enabled === true && row.message_state === "pending" && Number.isFinite(Date.parse(balance.milestone.notify_at)) && Date.parse(balance.milestone.notify_at) <= Date.now() });
      }
      return Response.json({ dryRun: true, milestones, sent: 0 });
    }
    if (config.billing_enabled !== "true") return Response.json({ skipped: "billing disabled" });

    const pending = await base44.asServiceRole.entities.Payment.filter({ payment_status: "pending", is_payment_link: true });
    const businessName = config.business_name || config.company_name || "שירת הנבל";
    const reminderDays = Number(config.payment_link_reminder_days) || 0;
    const now = Date.now();
    const result = { checked: pending.length, reminded: 0, expired: 0 };

    for (const payment of pending) {
      if (!payment.link_expires_at) continue;
      const expiresAt = new Date(payment.link_expires_at).getTime();
      const language = payment.document_language === "en" ? "en" : "he";
      const currencySymbol = payment.currency === "USD" ? "$" : "₪";
      const amountText = `${currencySymbol}${Number(payment.amount || 0).toLocaleString()}`;

      if (now >= expiresAt) {
        await base44.asServiceRole.entities.Payment.update(payment.id, {
          payment_status: "cancelled",
          invoice4u_clearing_status: language === "en" ? "Payment link expired" : "קישור התשלום פג תוקף"
        });
        if (config.stored_cards_enabled === "true" && payment.event_id) await afterCardRelevantChange(base44, [payment.event_id], config);
        result.expired += 1;
        continue;
      }

      // Account statement links are shared manually; keep expiry handling, never send a reminder.
      if(payment.statement_link_manual===true)continue;
      const reminderDue = reminderDays > 0 && now >= expiresAt - reminderDays * 86400000;
      if (!reminderDue || payment.link_reminder_sent || !payment.payment_link_url) continue;

      const body = renderClientMessage(config, "reminder", language, {
        name: payment.payer_name || "",
        business_name: customerBusinessName(config,language),
        amount: amountText,
        expiry_date: new Date(payment.link_expires_at).toLocaleDateString(language === "en" ? "en-GB" : "he-IL"),
        link: payment.payment_link_url
      });
      try {
        await sendClientMessage(base44, {
          phone: payment.payer_phone,
          email: payment.payer_email,
          subject: language === 'en' ? `A little payment reminder — ${customerBusinessName(config,'en')}` : `תזכורת קטנה לתשלום — ${businessName}`,
          body,
          businessName,
          // Retry of this scheduled task never creates a second WhatsApp for
          // the SAME payment request / expiration. A renewed link gets a new key.
          idempotencyKey:'payment-link-reminder:'+payment.id+':'+String(payment.link_expires_at||''),
          expiresAt:payment.link_expires_at
        });
        await base44.asServiceRole.entities.Payment.update(payment.id, { link_reminder_sent: true });
        result.reminded += 1;
      } catch (error) {
        console.warn(`[paymentLinkLifecycle] reminder failed for ${payment.id}: ${error.message}`);
      }
    }

    // The agreement lifecycle renders reminders against the signed authorization scope.
    const agreements=await processAgreementMilestones(base44.asServiceRole,config);
    return Response.json({...result,agreements});
  } catch (error) {
    return Response.json({ error: error.message }, { status: 500 });
  }
}