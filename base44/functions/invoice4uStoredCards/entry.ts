import { documentIdentity } from "../../shared/clientIdentity.ts";
import { amountNeedsIdentity, identityNote, normalizeIdentity } from "../../shared/clientIdentityRules.js";
import { completeSetup, recoverCardSetup } from "../../shared/storedCardCompletion.ts";
import { storeConsentEvidence } from "../../shared/consentEvidence.ts";
import { sendWhatsAppText } from "../../shared/whatsappSend.ts";
import {cardSetupWhatsAppOutcome} from "../../shared/cardSetupWhatsAppReceipt.ts";
import { chargeContext, authorizeCharge, createChargeNotice } from "../../shared/agreementCharge.ts";
import { beginSetup } from "../../shared/storedCardSetup.ts";
import { afterAgreementChange } from "../../shared/agreementLifecycle.ts";
import { createClientFromRequest } from "npm:@base44/sdk@0.8.48";
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { readAll } from "../../shared/eventReadiness.ts";
import { CardError, money, cardSettings, requireCards, claimCustomer, releaseCustomer, forceReleaseCustomer, safeCard, eventBalance, removeCard, customerEligibility, applyCleanup } from "../../shared/storedCards.ts";
import { cardAppUrl, providerAccess, providerCall, hasErrors, providerFailure, sha256, isTrue, verifyLog } from "../../shared/storedCardProvider.ts";
import { calculateProcessingFee, buildDocumentItems, itemsToPipedFields } from "../../shared/eventBilling.ts";

const safeCustomer = (c, linkedEventCount) => c ? {
  id: c.id, name: c.name, email: c.email || "", phone: c.phone || "",
  active_card_id: c.active_card_id || "", busy: !!c.busy_operation_id,
  ...(Number.isInteger(linkedEventCount) ? { linked_event_count: linkedEventCount } : {})
} : null;
const safeOperation = o => ({ id: o.id, state: o.state, amount: o.amount, total: o.total, currency: o.currency, paymentId: o.payment_id, message: o.state === "unknown" ? "תוצאת החיוב בבירור. אין לבצע חיוב נוסף." : undefined });
const text = (v, max = 200) => typeof v === "string" ? v.trim().slice(0, max) : "";
const currentCustomer = c => !!c && !c.deleted_at && !c.provisional;
const normalized = value => String(value || "").trim().toLocaleLowerCase("he-IL");
async function linkedEvents(client, customerId) {
  return readAll(client.entities.Event, { billing_customer_id: customerId });
}
async function discardProvisionalCustomer(client, customerId) {
  const customer = await client.entities.BillingCustomer.get(customerId);
  if (!customer?.provisional || customer.active_card_id) return;
  await client.entities.Event.updateMany({ billing_customer_id: customerId }, { $set: { billing_customer_id: "" } });
  await client.entities.BillingCustomer.delete(customerId);
}
async function deleteBillingCustomer(client, customer, actor, config) {
  if (!customer || customer.deleted_at) throw new CardError("הלקוח כבר נמחק", 409);
  if (customer.busy_operation_id) throw new CardError("קיימת פעולה בטיפול. יש לבטל או להשלים אותה לפני מחיקת הלקוח.", 409);
  const events = await linkedEvents(client, customer.id);
  const removedCard = !!customer.active_card_id;
  if (removedCard) await removeCard(client, customer.id, customer.active_card_id, actor, config, false);
  await client.entities.Event.updateMany({ billing_customer_id: customer.id }, { $set: { billing_customer_id: "" } });
  await client.entities.BillingCustomer.update(customer.id, {
    active_card_id: "", busy_operation_id: "", deleted_at: new Date().toISOString(), deleted_by: actor
  });
  return { deleted: true, unlinkedEvents: events.length, removedCard };
}
async function activeCard(client, customer, config, expectedId) {
  if (!customer.active_card_id || (expectedId && expectedId !== customer.active_card_id)) throw new CardError("אין כרטיס פעיל או שהכרטיס הוחלף", 409);
  const card = await client.entities.StoredCard.get(customer.active_card_id);
  if (card.customer_id !== customer.id || card.state !== "active" || !card.provider_customer_id || card.environment !== (config.stored_cards_env === "production" ? "production" : "qa"))
    throw new CardError("הכרטיס אינו זמין בסביבת הסליקה הנוכחית", 409);
  return card;
}
async function finishCharge(client, operation, customer, config) {
  const access = providerAccess(config, operation.environment);
  await verifyLog(access, { paymentId: operation.provider_payment_id, traceId: operation.provider_trace_id,
    type: 3, amount: operation.total, currency: operation.currency }, operation.created_date);
  let payment = await client.entities.Payment.get(operation.payment_id);
  // Operation stays locked until ALL local writes finish; retry only completes local accounting.
  if (operation.provider_document_id && !payment.financial_document_id) {
    const found = await client.entities.FinancialDocument.filter({ linked_payment_id: payment.id }, "id", 2);
    if (found.length > 1) throw new CardError("נדרש בירור מסמכים לעסקה", 409);
    const chargedCard = await client.entities.StoredCard.get(operation.card_id);
    const doc = found[0] || await client.entities.FinancialDocument.create({
      document_type: "invoice_receipt", document_number: operation.provider_document_number || "",
      invoice4u_id: operation.provider_document_id, status: "open", total: operation.total,
      currency: operation.currency, issue_date: new Date().toISOString(), linked_event_id: operation.event_id,
      linked_payment_id: payment.id, customer_name: customer.name,
      customer_identifier: String(chargedCard.provider_customer_id || ""),
      customer_tax_id: payment.payer_identifier || "",
      cipher_text: operation.provider_cipher || "",
      pdf_original_url: operation.provider_cipher_original ? "https://newview.invoice4u.co.il/Views/PDF.aspx?cipher=" + encodeURIComponent(operation.provider_cipher_original) : ""
    });
    payment = await client.entities.Payment.update(payment.id, { financial_document_id: doc.id });
  }
  await client.entities.Payment.update(payment.id, { payment_status: "completed", ...(payment.payment_status!=="completed"?{closing_followup_recorded_at:new Date().toISOString(),closing_followup_seen:false}:{}), ...(operation.agreement_id ? {agreement_verified:true} : {}), invoice4u_clearing_status: "approved",
    invoice4u_payment_id: operation.provider_payment_id, invoice4u_document_number: operation.provider_document_number || "",
    auth_number: operation.provider_auth_number || "" });
  await client.entities.StoredCardOperation.update(operation.id, { state: "completed" });
  await releaseCustomer(client, customer.id, operation.id);
  if(operation.agreement_id)await client.entities.EventAgreement.updateMany({id:operation.agreement_id,busy_operation:"charge:"+operation.id},{$set:{busy_operation:""}});
  await afterAgreementChange(client, operation.event_id);
  try { await applyCleanup(client, customer.id, config); } catch { console.warn("[stored-cards] cleanup pending"); }
  return safeOperation({ ...operation, state: "completed" });
}
async function callback(req, base44) {
  const client = base44.asServiceRole;
  const url = new URL(req.url);
  const id = url.searchParams.get("setup");
  const secret = url.searchParams.get("token");
  if (!id || !secret || secret.length > 100) throw new CardError("Invalid callback", 403);
  const setup = await client.entities.CardSetupRequest.get(id).catch(() => null);
  if (!setup || !setup.callback_hash || await sha256(secret) !== setup.callback_hash) throw new CardError("Invalid callback", 403);
  if (setup.state === "verified" || setup.state === "cancelled") return { received: true };
  if (setup.state !== "pending" || new Date(setup.expires_at).getTime() <= Date.now()) throw new CardError("Setup expired", 409);
  if (Number(req.headers.get("content-length")) > 24000) throw new CardError("Invalid callback", 413);
  let outer;
  if (req.headers.get("content-type")?.includes("multipart/form-data")) outer = Object.fromEntries(await req.formData());
  else {
    const raw = await req.text();
    if (raw.length > 24000) throw new CardError("Invalid callback", 413);
    outer = req.headers.get("content-type")?.includes("json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
  }
  const data = typeof outer.Data === "string" ? JSON.parse(outer.Data) : (outer.Data || outer);
  if (String(data.OrderIdClientUsage) !== id || (data.CustomerId !== undefined && String(data.CustomerId) !== setup.provider_customer_id) ||
      !isTrue(data.Success) || (data.TokenCaptureOnly !== undefined && !isTrue(data.TokenCaptureOnly)) || isTrue(data.TokenCaptureAndCharge))
    throw new CardError("Callback does not match card setup", 409);
  if (!data.PaymentId && !data.ClearingTraceId) throw new CardError("Callback missing transaction identity",409);
  if ((setup.provider_payment_id && String(data.PaymentId||"") !== setup.provider_payment_id) ||
      (setup.provider_trace_id && String(data.ClearingTraceId||"") !== setup.provider_trace_id))
    throw new CardError("Callback transaction mismatch",409);
  // Persist correlated identifiers before log lookup, which can lag behind the callback.
  await client.entities.CardSetupRequest.update(setup.id,{
    provider_payment_id:String(data.PaymentId||""),provider_trace_id:String(data.ClearingTraceId||"")
  });
  const config = await cardSettings(client);
  requireCards(config);
  const card = await client.entities.StoredCard.get(setup.card_id);
  const access = providerAccess(config, card.environment, "capture");
  let log;
  try { log = await verifyLog(access, { paymentId: data.PaymentId, traceId: data.ClearingTraceId, type: 1, amount: 0 }, setup.created_date); }
  catch (e) { console.warn("[stored-cards] callback log unavailable; using authenticated callback suffix", e?.status || "error"); }
  const suffix = String(log?.CreditNumber || data.CardSuffix || "").slice(-4);
  if (!/^\d{4}$/.test(suffix)) {
    console.warn("[stored-cards] callback suffix unavailable; setup remains pending", setup.id);
    return { received: true };
  }
  const customer = await client.entities.BillingCustomer.get(setup.customer_id);
  if (customer.active_card_id === card.id && !customer.busy_operation_id) {
    await client.entities.CardSetupRequest.update(setup.id, { state: "verified", redirect_url: "" });
    return { received: true };
  }
  if (customer.busy_operation_id !== "setup:" + setup.id) return { received: true };
  const accepted = await client.entities.CardSetupRequest.updateMany({ id, state: "pending" }, { $set: { state: "verifying",
    provider_payment_id: String(data.PaymentId || ""), provider_trace_id: String(data.ClearingTraceId || "") } });
  if (accepted.updated !== 1) throw new CardError("Setup confirmation in progress", 409);
  try {
    await completeSetup(client, setup, card, suffix, text(data.CardBrandName, 30), text(data.CardExpirationDate, 4));
  } catch (e) {
    await client.entities.CardSetupRequest.updateMany({ id, state: "verifying" }, { $set: { state: "pending" } });
    throw e;
  }
  return { received: true };
}
export default Deno.serve(async req => {
  try {
    if (req.method !== "POST") return Response.json({ error: "Method not allowed" }, { status: 405 });
    const base44 = withRateLimitRetry(createClientFromRequest(req));
    if (new URL(req.url).searchParams.has("setup")) return Response.json(await callback(req, base44));
    let user;
    try { user = await base44.auth.me(); } catch { return Response.json({ error: "נדרשת התחברות" }, { status: 401 }); }
    if (user?.role !== "admin") return Response.json({ error: "נדרשת הרשאת מנהל" }, { status: 403 });
    const body = await req.json();
    const client = base44.asServiceRole;
    const config = await cardSettings(client);
    requireCards(config);
    const action = body.action;
    if (action === "list") {
      const skip = Math.max(0, Math.floor(Number(body.skip) || 0));
      const search = normalized(text(body.search, 120));
      const all = (await readAll(client.entities.BillingCustomer))
        .filter(currentCustomer)
        .filter(c => !search || [c.name, c.phone, c.email, c.identifier].some(value => normalized(value).includes(search)))
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "he"));
      const customers = all.slice(skip, skip + 20);
      const rows = [];
      for (const c of customers) {
        const card = c.active_card_id ? await client.entities.StoredCard.get(c.active_card_id) : null;
        const events = await linkedEvents(client, c.id);
        const eligibility = card ? await customerEligibility(client, c.id, config) : { eligible: false, reason: "אין כרטיס שמור" };
        rows.push({
          customer: safeCustomer(c, events.length), card: safeCard(card),
          eligible: !!card && !c.busy_operation_id && eligibility.eligible,
          reason: c.busy_operation_id ? "פעולה בטיפול" : eligibility.reason
        });
      }
      return Response.json({ rows, hasMore: skip + customers.length < all.length });
    }
    if (action === "customers") {
      const skip = Math.max(0, Math.floor(Number(body.skip) || 0));
      const search = normalized(text(body.search, 120));
      const all = (await readAll(client.entities.BillingCustomer))
        .filter(c => currentCustomer(c) && !!c.active_card_id)
        .filter(c => !search || [c.name, c.phone, c.email, c.identifier].some(value => normalized(value).includes(search)))
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "he"));
      const rows = all.slice(skip, skip + 50);
      return Response.json({ customers: rows.map(c => safeCustomer(c)), hasMore: skip + rows.length < all.length });
    }
    if (action === "create_customer")
      throw new CardError("לקוח חדש נוצר יחד עם בקשת שמירת הכרטיס, כדי שלא יישמר לקוח ללא כרטיס.", 409);
    if (action === "create_customer_and_setup") {
      if (body.consentConfirmed !== true || (!text(body.consentReference, 500) && !body.consentImage))
        throw new CardError("נדרשת הסכמת הלקוח ותיעוד ההסכמה לשמירת הכרטיס ולחיובים בהתאם להסכם");
      // Validate capture configuration before creating the provisional customer.
      providerAccess(config, undefined, "capture");
      const event = body.eventId ? await client.entities.Event.get(body.eventId) : null;
      if (!event) throw new CardError("חסר אירוע");
      if (event.billing_customer_id) throw new CardError("כבר מקושר לקוח משלם לאירוע. יש לנתק או למחוק אותו תחילה.", 409);
      const name = text(body.name), phone = text(body.phone, 30), email = text(body.email, 254);
      if (!name || !phone || (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)))
        throw new CardError("נדרשים שם, טלפון ואימייל תקין אם הוזן");
      const phoneKey = phone.replace(/\D/g, "");
      const duplicate = (await readAll(client.entities.BillingCustomer))
        .find(c => !c.deleted_at && c.phone && c.phone.replace(/\D/g, "") === phoneKey);
      if (duplicate) throw new CardError(duplicate.active_card_id
        ? "כבר קיים לקוח משלם עם מספר הטלפון הזה. יש לחפש ולבחור אותו."
        : "כבר קיים לקוח ללא כרטיס עם מספר הטלפון הזה. ניתן למחוק אותו מהרשימה המרוכזת ולנסות שוב.", 409);
      const evidence = body.consentImage ? await storeConsentEvidence(client, body.consentImage) : null;
      const customer = await client.entities.BillingCustomer.create({
        name, phone, email, identifier: text(body.identifier, 30), revision: 0,
        busy_operation_id: "", active_card_id: "", provisional: true
      });
      const linked = await client.entities.Event.updateMany(
        { id: event.id, updated_date: event.updated_date },
        { $set: { billing_customer_id: customer.id } }
      );
      if (linked.updated !== 1) {
        await client.entities.BillingCustomer.delete(customer.id);
        throw new CardError("פרטי האירוע השתנו; יש לרענן", 409);
      }
      const result = await beginSetup(client, user, config, customer, body.consentReference, event.id, true, null, evidence);
      return Response.json({ ...result, customer: safeCustomer(customer, 1) });
    }
    if (action === "bulk_remove") {
      if (!Array.isArray(body.items) || body.items.length > 20) throw new CardError("ניתן להסיר עד 20 כרטיסים בכל מנה");
      const results = [];
      for (const item of body.items) {
        try { await removeCard(client, item.customerId, item.cardId, user.id, config, true); results.push({ customerId: item.customerId, status: "removed" }); }
        catch (e) { results.push({ customerId: item.customerId, status: e.status === 409 ? "skipped" : "error", reason: (e instanceof CardError || ["AgreementError", "IdentityError"].includes(e?.name)) ? e.message : "הפעולה לא הושלמה" }); }
      }
      return Response.json({ results });
    }
    if (action === "bulk_delete_customers") {
      if (!Array.isArray(body.items) || body.items.length > 20) throw new CardError("ניתן למחוק עד 20 לקוחות בכל מנה");
      const results = [];
      for (const item of body.items) {
        try {
          const customer = await client.entities.BillingCustomer.get(item.customerId);
          const result = await deleteBillingCustomer(client, customer, user.id, config);
          results.push({ customerId: item.customerId, status: "deleted", ...result });
        } catch (e) {
          results.push({ customerId: item.customerId, status: e.status === 409 ? "skipped" : "error",
            reason: (e instanceof CardError || ["AgreementError", "IdentityError"].includes(e?.name)) ? e.message : "הפעולה לא הושלמה" });
        }
      }
      return Response.json({ results });
    }
    const event = body.eventId ? await client.entities.Event.get(body.eventId) : null;
    const customerId = body.customerId || event?.billing_customer_id;
    if (action === "status" && !customerId) return Response.json({ customer: null, card: null, pending: null });
    if (!customerId) throw new CardError("יש לבחור לקוח משלם");
    let customer = await client.entities.BillingCustomer.get(customerId);
    if (!customer || customer.deleted_at) {
      if (action === "status") return Response.json({ customer: null, card: null, pending: null });
      throw new CardError("הלקוח לא נמצא", 404);
    }
    if (["status", "setup", "recover_setup", "cancel_setup", "force_release"].includes(action) && customer.busy_operation_id) {
      if (await forceReleaseCustomer(client, customer)) customer = await client.entities.BillingCustomer.get(customerId);
    }
    if (event && action !== "bind" && event.billing_customer_id !== customer.id)
      throw new CardError("שיוך הלקוח באירוע השתנה", 409);
    if (action === "bind") {
      if (!event) throw new CardError("חסר אירוע");
      if (!currentCustomer(customer)) throw new CardError("לא ניתן לקשר לקוח זמני או מחוק", 409);
      await activeCard(client, customer, config);
      const owner = "bind:" + crypto.randomUUID();
      const ids = [...new Set([customer.id, event.billing_customer_id].filter(Boolean))].sort();
      const locked = [];
      try {
        for (const id of ids) {
          const current = await client.entities.BillingCustomer.get(id);
          if (!current || current.deleted_at) continue;
          await claimCustomer(client, current, owner); locked.push(id);
        }
        const saved = await client.entities.Event.updateMany(
          { id: event.id, updated_date: event.updated_date },
          { $set: { billing_customer_id: customer.id } }
        );
        if (saved.updated !== 1) throw new CardError("פרטי האירוע השתנו; יש לרענן", 409);
      } finally {
        for (const id of locked.reverse()) await releaseCustomer(client, id, owner);
      }
      if (event.billing_customer_id && event.billing_customer_id !== customer.id) await applyCleanup(client, event.billing_customer_id, config);
      await applyCleanup(client, customer.id, config);
      return Response.json({ success: true });
    }
    if (action === "unbind") {
      if (!event || event.billing_customer_id !== customer.id) throw new CardError("הלקוח אינו מקושר לאירוע", 409);
      if (customer.busy_operation_id) throw new CardError("קיימת פעולה בטיפול. יש להשלים או לבטל אותה לפני הניתוק.", 409);
      const saved = await client.entities.Event.updateMany(
        { id: event.id, updated_date: event.updated_date, billing_customer_id: customer.id },
        { $set: { billing_customer_id: "" } }
      );
      if (saved.updated !== 1) throw new CardError("פרטי האירוע השתנו; יש לרענן", 409);
      await applyCleanup(client, customer.id, config);
      return Response.json({ success: true });
    }
    if (action === "status") {
      const card = customer.active_card_id ? await client.entities.StoredCard.get(customer.active_card_id) : null;
      let pending = null;
      if (customer.busy_operation_id?.startsWith("setup:")) {
        const [s] = await client.entities.CardSetupRequest.filter({ id: customer.busy_operation_id.slice(6) }, "id", 1);
        if (s) pending = { kind: "setup", id: s.id, state: s.state, canRecover: ["pending", "verifying"].includes(s.state),
          canCancel: s.state !== "verifying" || (Number.isFinite(Date.parse(s.updated_date)) && Date.now() - Date.parse(s.updated_date) > 300000),
          expiresAt: s.expires_at, messageState:s.link_message_state||"", url: s.state === "pending" ? s.redirect_url : "" };
      } else if (customer.busy_operation_id && !customer.busy_operation_id.includes(":")) {
        const operation = await client.entities.StoredCardOperation.get(customer.busy_operation_id);
        if (operation) pending = { kind: "charge", ...safeOperation(operation) };
      }
      const events = await linkedEvents(client, customer.id);
      return Response.json({ customer: safeCustomer(customer, events.length), card: safeCard(card), pending });
    }
    if (action === "delete_customer")
      return Response.json(await deleteBillingCustomer(client, customer, user.id, config));
    if (action === "evaluate") { await applyCleanup(client, customer.id, config); return Response.json({ success: true }); }
    if (action === "remove") return Response.json(await removeCard(client, customer.id, body.cardId, user.id, config, body.eligibleOnly === true));
    if (action === "force_release") {
      if (!customer.busy_operation_id) return Response.json({ success: true });
      if (!await forceReleaseCustomer(client, customer)) throw new CardError("הפעולה עדיין בטיפול; אין לשחרר נעילה פעילה", 409);
      return Response.json({ success: true });
    }
    if (action === "recover_setup") {
      if (!customer.busy_operation_id) return Response.json({ received: true, released: true });
      if (!customer.busy_operation_id.startsWith("setup:")) throw new CardError("אין בקשת שמירה בטיפול");
      const [setup] = await client.entities.CardSetupRequest.filter({ id: customer.busy_operation_id.slice(6) }, "id", 1);
      if (!setup) { await releaseCustomer(client, customer.id, customer.busy_operation_id); return Response.json({ received: true, released: true }); }
      return Response.json(await recoverCardSetup(client,setup,config));
    }
    if (action === "cancel_setup") {
      if (!customer.busy_operation_id) return Response.json({ success: true, released: true });
      if (!customer.busy_operation_id.startsWith("setup:")) throw new CardError("אין בקשת שמירה פתוחה");
      const id = customer.busy_operation_id.slice(6);
      const [setup] = await client.entities.CardSetupRequest.filter({ id }, "id", 1);
      if (!setup) { await releaseCustomer(client, customer.id, customer.busy_operation_id); return Response.json({ success: true, released: true }); }
      if (customer.active_card_id === setup.card_id || setup.state === "verified" ||
          (setup.state === "verifying" && (!Number.isFinite(Date.parse(setup.updated_date)) || Date.now() - Date.parse(setup.updated_date) <= 300000)))
        throw new CardError("השמירה אומתה או בטיפול; יש לרענן", 409);
      const cancelled = await client.entities.CardSetupRequest.updateMany(
        { id, state: setup.state, updated_date: setup.updated_date }, { $set: { state: "cancelled", callback_hash: "", redirect_url: "" } }
      );
      if (cancelled.updated !== 1) throw new CardError("מצב השמירה השתנה", 409);
      await client.entities.StoredCard.update(setup.card_id, { state: "cancelled", provider_customer_id: "" });
      await releaseCustomer(client, customer.id, customer.busy_operation_id);
      if (customer.provisional || setup.provisional_customer) await discardProvisionalCustomer(client, customer.id);
      return Response.json({ success: true });
    }
    if (action === "consent_document") {
      const card=await client.entities.StoredCard.get(customer.active_card_id);
      if(!card||card.customer_id!==customer.id||!card.consent_image_uri)throw new CardError("אין תמונת אסמכתא");
      return Response.json(await client.integrations.Core.CreateFileSignedUrl({file_uri:card.consent_image_uri,expires_in:600}));
    }
    if (action === "send_setup_link") {
      if(!customer.busy_operation_id?.startsWith("setup:"))throw new CardError("אין בקשת שמירה פתוחה");
      const s=await client.entities.CardSetupRequest.get(customer.busy_operation_id.slice(6));
      if(s.state!=="pending"||Date.parse(s.expires_at)<Date.now()||!s.redirect_url)throw new CardError("קישור שמירת הכרטיס אינו זמין");
      const claim=await client.entities.CardSetupRequest.updateMany({id:s.id,state:"pending",link_message_state:{$nin:["dispatching","accepted","unknown"]}},{$set:{link_message_state:"dispatching",link_send_started_at:new Date().toISOString()}});
      if(claim.updated!==1)throw new CardError("הקישור כבר נשלח או שהשליחה בבירור",409);
      // An enqueue and its source-status update are different failure domains.
      // A DB error AFTER enqueue cannot prove that WhatsApp did not receive it.
      let receipt;
      try{
        receipt=await sendWhatsAppText(customer.phone,"שלום "+customer.name+", לשמירת כרטיס באופן מאובטח אצל Invoice4U, ללא חיוב:\n"+s.redirect_url,base44,{sourceType:'card_setup',sourceId:s.id,cardSetupRequestId:s.id,idempotencyKey:'card-setup:'+s.id,expiresAt:s.expires_at||''});
      }catch(error){
        const definite=error?.errorCode===400 && error?.deliveryUncertain===false;
        const state=definite?"rejected":"unknown";
        try{
          await client.entities.CardSetupRequest.updateMany({id:s.id,link_message_state:"dispatching"},
            {$set:{link_message_state:state}});
        }catch{console.error('[CardSetup] WhatsApp source outcome could not be persisted');}
        return Response.json({sent:false,queued:false,manual_review_required:!definite,
          delivery_state:state,jobId:"",
          warning:definite?"בקשת WhatsApp נדחתה לפני שליחה. יש לבדוק את פרטי היעד."
            :"קליטת הודעת WhatsApp אינה ודאית. בדוק את התור לפני ניסיון נוסף."});
      }
      let outcome=cardSetupWhatsAppOutcome(receipt);
      let sourceUpdated=false;
      try{
        const updated=await client.entities.CardSetupRequest.updateMany({
          id:s.id,link_message_state:"dispatching"
        },{$set:{
          link_message_state:outcome.linkState,
          link_message_id:outcome.sent?(outcome.messageId||outcome.jobId):outcome.jobId
        }});
        sourceUpdated=updated?.updated===1;
        if(!sourceUpdated){
          // The Worker might have already stored an ACCEPTED result. Do not
          // regress that record back to QUEUED just because enqueue returned late.
          const fresh=await client.entities.CardSetupRequest.get(s.id);
          if(fresh?.link_message_state==="accepted"){
            outcome={...outcome,linkState:"accepted",deliveryState:"accepted",
              sent:true,queued:false,manualReviewRequired:false};
            sourceUpdated=true;
          }else if(fresh?.link_message_state==="queued"&&outcome.queued)
            sourceUpdated=true;
        }
      }catch{console.error('[CardSetup] WhatsApp receipt mirror temporarily unavailable');}
      const needsReview=outcome.manualReviewRequired||!sourceUpdated;
      return Response.json({sent:outcome.sent,queued:outcome.queued,jobId:outcome.jobId,
        delivery_state:outcome.deliveryState,manual_review_required:needsReview,
        ...(needsReview?{warning:"נדרש לבדוק את רישום הודעת WhatsApp לפני שליחה חוזרת."}:{})});
    }
    if (action === "setup") {
      if (body.consentConfirmed !== true) throw new CardError("נדרשת הסכמת הלקוח לשמירת הכרטיס ולחיובים בהתאם להסכם");
      const evidence = body.consentImage ? await storeConsentEvidence(client, body.consentImage) : null;
      return Response.json(await beginSetup(client, user, config, customer, body.consentReference, event?.id || "", false, null, evidence));
    }
    if (action === "attach_provider_result") {
      // Operator-supplied exact provider payment reference; this never dispatches a charge.
      const op = await client.entities.StoredCardOperation.get(text(body.operationId, 100));
      const paymentId = text(body.providerPaymentId, 80);
      if (body.confirmed !== true || !/^[a-zA-Z0-9-]{4,80}$/.test(paymentId)) throw new CardError("יש לאשר את מזהה העסקה המדויק שמופיע אצל הספק");
      if (!op || op.customer_id !== customer.id || op.kind !== "charge" || op.state !== "unknown" ||
          op.environment !== "production" || op.provider_payment_id || customer.busy_operation_id !== op.id || !op.payment_id)
        throw new CardError("הפעולה השתנתה או אינה ממתינה לבירור", 409);
      const payment = await client.entities.Payment.get(op.payment_id);
      if (!payment || payment.stored_card_operation_id !== op.id || payment.payment_status !== "pending" ||
          payment.event_id !== op.event_id || money(payment.amount) !== money(op.amount))
        throw new CardError("התשלום אינו תואם לפעולה", 409);
      const already = await client.entities.StoredCardOperation.filter({ provider_payment_id: paymentId }, "id", 2);
      if (already.some(item => item.id !== op.id)) throw new CardError("העסקה כבר שויכה לפעולה אחרת", 409);
      const log = await verifyLog(providerAccess(config, op.environment), {
        paymentId, type: 3, amount: op.total, currency: op.currency
      }, op.created_date);
      const providerTime = Number(String(log.Date || "").match(/\/Date\((\d+)/)?.[1]);
      if (!Number.isFinite(providerTime) || Math.abs(providerTime - Date.parse(op.created_date)) > 600000 ||
          log.IsToken !== true || log.IsCredit === true || log.CreditedTransaction === true ||
          (log.OrderIdClientUsage && String(log.OrderIdClientUsage) !== op.id))
        throw new CardError("לא ניתן לקשור בבטחה את העסקה לפעולה זו", 409);
      const matched = await client.entities.StoredCardOperation.updateMany(
        { id: op.id, state: "unknown" },
        { $set: { state: "approved", provider_payment_id: paymentId, provider_trace_id: String(log.ClearingTraceId || ""),
          provider_auth_number: String(log.ClearingConfirmationNumber || ""), provider_document_id: String(log.DocId || "") } }
      );
      if (matched.updated !== 1) throw new CardError("מצב הפעולה השתנה; יש לרענן", 409);
      const saved = await client.entities.StoredCardOperation.get(op.id);
      try { return Response.json(await finishCharge(client, saved, customer, config)); }
      catch (e) { await client.entities.StoredCardOperation.update(op.id, { state: "unknown" }); throw e; }
    }
    if (action === "reconcile") {
      const op = await client.entities.StoredCardOperation.get(body.operationId);
      if (!op || op.customer_id !== customer.id || customer.busy_operation_id !== op.id) throw new CardError("הפעולה אינה שייכת ללקוח", 409);
      if (op.state === "completed") {
        await releaseCustomer(client, customer.id, op.id);
        return Response.json(safeOperation(op));
      }
      if (!["unknown", "dispatched"].includes(op.state)) throw new CardError("הפעולה בטיפול. אין לבצע חיוב נוסף.", 409);
      if (!op.provider_payment_id || !op.payment_id) throw new CardError("אין מזהה עסקה מאומת. נדרש בירור מול הספק; אין לשלוח חיוב חוזר.", 409);
      // Serialize reconciliation independently; approved -> unknown on failure makes a later retry possible.
      const locked = await client.entities.StoredCardOperation.updateMany({ id: op.id, state: op.state },
        { $set: { state: "approved" } });
      if (locked.updated !== 1) throw new CardError("הפעולה כבר בטיפול", 409);
      try { return Response.json(await finishCharge(client, op, customer, config)); }
      catch (e) { await client.entities.StoredCardOperation.update(op.id, { state: "unknown" }); throw e; }
    }
    if (action === "charge_context") {
      const {a,milestones,notices}=await chargeContext(client,event,customer);
      return Response.json({agreementId:a.id,hash:a.content_hash,version:a.version,signedAt:a.signed_at,name:a.signature.name,snapshot:a.snapshot,milestones,notices});
    }
    // The shared authorization rejects notices when the signed snapshot opts out of exceptional charges.
    if (action === "charge_notice") return Response.json(await createChargeNotice(client,event,customer,body,user));
    if (action === "quote" || action === "charge") {
      if (action === "charge" && text(body.requestKey)) {
        const previous = await client.entities.StoredCardOperation.filter({ customer_id: customer.id, request_key: text(body.requestKey, 80) }, "id", 10);
        const existing = previous.find(o => o.failure_code !== "concurrent_operation");
        if (existing) {
          if (existing.event_id !== body.eventId || existing.card_id !== body.cardId ||
              existing.amount !== money(body.amount) || existing.total !== money(body.confirmedTotal) ||
              existing.currency !== body.currency || existing.description !== text(body.description, 300) || existing.agreement_hash !== body.agreementHash || existing.charge_kind !== (body.chargeKind === "exceptional" ? "exceptional" : "regular") || (existing.milestone_id || "") !== (body.milestoneId || "") || (existing.notice_id || "") !== (body.noticeId || ""))
            throw new CardError("מזהה הפעולה כבר שימש לחיוב אחר", 409);
          return Response.json(safeOperation(existing));
        }
      }
      if (!event) throw new CardError("חסר אירוע לחיוב");
      const card = await activeCard(client, customer, config, body.cardId);
      if (card.environment === "qa" && event.stored_card_qa_only !== true)
        throw new CardError("חיוב QA מותר רק באירוע בדיקה ייעודי; לא ניתן לרשום תשלום בדיקה באירוע אמיתי", 409);
      const amount = money(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) throw new CardError("סכום לא תקין");
      const financials = await eventBalance(client, event, config);
      const authorization = await authorizeCharge(client,event,customer,body,financials);
      if (authorization.kind === "regular" && amount > financials.balance) throw new CardError("הסכום גבוה מהיתרה העדכנית");
      if (financials.payments.some(p => p.payment_status === "pending")) throw new CardError("קיים תשלום ממתין באירוע. יש לברר אותו לפני חיוב נוסף.", 409);
      const fee = calculateProcessingFee(authorization.a.snapshot.fee_config, amount);
      const total = money(amount + fee.amount);
      // Invoice4U issues this invoice together with the charge, so check before quoting or charging.
      const identity = await documentIdentity(client.entities, { event, payer: customer,
        number: normalizeIdentity(customer.identifier) ? customer.identifier : "",
        required: amountNeedsIdentity(total, financials.currency, config) });
      if (action === "quote") return Response.json({ amount, fee: fee.amount, total, currency: financials.currency, card: safeCard(card) });
      if (money(body.confirmedTotal) !== total || body.currency !== financials.currency) throw new CardError("סכום החיוב השתנה; נדרש אישור מחדש", 409);
      const requestKey = text(body.requestKey, 80);
      if (!/^[a-zA-Z0-9-]{20,80}$/.test(requestKey) || !text(body.description, 300)) throw new CardError("חסר מזהה פעולה או תיאור חיוב");
      const access = providerAccess(config, card.environment);
      const op = await client.entities.StoredCardOperation.create({ customer_id: customer.id, card_id: card.id,
        event_id: event.id, environment: access.environment, kind: "charge", state: "prepared", request_key: requestKey, amount, fee: fee.amount, total,
        agreement_id:authorization.a.id, agreement_hash:authorization.a.content_hash, charge_kind:authorization.kind, milestone_id:body.milestoneId||"", notice_id:body.noticeId||"",
        currency: financials.currency, description: text(body.description, 300), performed_by: user.id });
      try { await claimCustomer(client, customer, op.id); }
      catch (e) { await client.entities.StoredCardOperation.update(op.id, { state: "failed", failure_code: "concurrent_operation" }); throw e; }
      let agreementLocked = false;
      let dispatched = false;
      let payment;
      try {
        const a=authorization.a;
        const consentLock=await client.entities.EventAgreement.updateMany({id:a.id,revision:a.revision,busy_operation:"",active:true},{$set:{busy_operation:"charge:"+op.id,revision:a.revision+1}});
        if(consentLock.updated!==1)throw new CardError("ההסכם השתנה או בטיפול; יש לרענן",409);
        agreementLocked=true;
        // Re-read after acquiring the lock; a stale browser cannot authorize an obsolete balance/card.
        const freshEvent = await client.entities.Event.get(event.id);
        const freshCustomer = await client.entities.BillingCustomer.get(customer.id);
        await activeCard(client, freshCustomer, config, card.id);
        const latest = await eventBalance(client, freshEvent, config);
        await authorizeCharge(client,freshEvent,freshCustomer,body,latest,op.id);
        if (freshEvent.billing_customer_id !== customer.id || latest.currency !== financials.currency || (authorization.kind === "regular" && amount > latest.balance) ||
          latest.payments.some(p => p.payment_status === "pending")) throw new CardError("היתרה או שיוך האירוע השתנו", 409);
        payment = await client.entities.Payment.create({ event_id: event.id, billing_customer_id: customer.id,
          stored_card_operation_id: op.id, agreement_id:authorization.a.id, agreement_verified:false, agreement_environment:card.environment, agreement_notice_id:body.noticeId||"", amount, currency: financials.currency, payment_date: new Date().toISOString().slice(0, 10),
          payment_method: "credit_card", payment_status: "pending", clearing_method: "stored_card", charge_type: authorization.kind,
          processing_fee_amount: fee.amount, payer_name: customer.name, ...(identity ? { payer_identifier: identity.number, payer_identifier_type: identity.type } : {}), card_suffix: card.card_suffix, notes: op.description });
        await client.entities.StoredCardOperation.update(op.id, { payment_id: payment.id, state: "dispatched" });
        dispatched = true;
        const items = buildDocumentItems({ event: authorization.kind === "exceptional" ? {...freshEvent,event_name:op.description} : freshEvent, services: latest.services, amount, fee, itemized: false, financials: latest,
          vatRate: (Number(config.vat_rate) || 18) / 100, usdIlsRate: Number(config.usd_ils_exchange_rate) || 3.6 });
        const result = await providerCall(access, "ProcessApiRequestV2", { request: {
          Invoice4UUserApiKey: access.key, CreditCardCompanyType: access.company, ChargeWithToken: true,
          CustomerId: Number(card.provider_customer_id), Sum: total, Currency: financials.currency === "ILS" ? "NIS" : financials.currency,
          Type: 1, FullName: customer.name, Phone: customer.phone, Email: customer.email || "", Description: op.description,
          OrderIdClientUsage: op.id, IsDocCreate: true, IsManualDocCreationsWithParams: true,
          ...itemsToPipedFields(items, Number(config.vat_rate) || 18, total), DocHeadline: op.description, ...(identity ? { DocComments: identityNote(identity) } : {}),
          DocBranchId: config.invoice4u_branch_id || undefined, Language: "he", IsQaMode: access.environment === "qa", Platform: "Pulse"
        } });
        if (hasErrors(result) && !result.PaymentId) {
          await client.entities.Payment.update(payment.id, { payment_status: "failed", invoice4u_clearing_status: "declined" });
          await client.entities.StoredCardOperation.update(op.id, { state: "failed", failure_code: providerFailure(result).code });
          await releaseCustomer(client, customer.id, op.id);
          return Response.json({ ...safeOperation({ ...op, state: "failed" }), message: providerFailure(result).message });
        }
        if (!result.PaymentId || result.ClearingRedirectUrl) throw new CardError("תוצאת החיוב מחייבת בירור", 409);
        const saved = await client.entities.StoredCardOperation.update(op.id, { state: "approved",
          provider_payment_id: String(result.PaymentId), provider_trace_id: String(result.ClearingTraceId || ""),
          provider_document_id: String(result.DocumentId || ""), provider_document_number: String(result.DocumentNumber || ""),
          provider_auth_number: String(result.AuthNumber || ""), provider_cipher: String(result.CipherText || ""),
          provider_cipher_original: String(result.CipherTextOriginal || "") });
        return Response.json(await finishCharge(client, { ...op, ...saved, payment_id: payment.id }, customer, config));
      } catch (e) {
        await client.entities.StoredCardOperation.update(op.id, { state: dispatched ? "unknown" : "failed", failure_code: dispatched ? "result_requires_review" : "validation_failed" });
        if (!dispatched) {
          if (payment) await client.entities.Payment.update(payment.id, { payment_status: "failed" });
          await releaseCustomer(client, customer.id, op.id);
          throw e;
        }
        return Response.json({ ...safeOperation({ ...op, state: "unknown", payment_id: payment?.id }), message: "התוצאה בבירור. אין לבצע חיוב נוסף." });
      } finally {
        if(agreementLocked)await client.entities.EventAgreement.updateMany({id:authorization.a.id,busy_operation:"charge:"+op.id},{$set:{busy_operation:""}});
      }
    }
    throw new CardError("פעולה לא נתמכת");
  } catch (e) {
    return Response.json({ error: (e instanceof CardError || ["AgreementError", "IdentityError"].includes(e?.name)) ? e.message : "הפעולה לא הושלמה. יש לרענן ולבדוק את מצבה לפני ניסיון נוסף." },
      { status: (e instanceof CardError || ["AgreementError", "IdentityError"].includes(e?.name)) ? e.status : 500 });
  }
});