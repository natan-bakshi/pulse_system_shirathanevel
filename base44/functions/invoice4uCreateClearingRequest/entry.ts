import { sendEmailOrDefer } from '../../shared/outboundDelivery.ts';
import { createClientFromRequest } from "npm:@base44/sdk@0.8.48";
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { invoice4uErrors, invoice4uRequest, invoice4uToken } from "../../shared/invoice4uClient.ts";
import { calculateEventBalance, calculateProcessingFee } from "../../shared/eventBilling.ts";
import { documentIdentity } from "../../shared/clientIdentity.ts";
import { amountNeedsIdentity } from "../../shared/clientIdentityRules.js";
import { HOSTED_INVOICE_MODE } from "../../shared/hostedPaymentInvoice.ts";
import { sendWhatsAppText } from "../../shared/whatsappSend.ts";
import {whatsappEnqueueReceiptState,isWhatsAppEnqueueConfirmed} from "../../shared/whatsappReceipt.ts";

import {canOpenClientEventCard} from "../../shared/clientEventLinkAccess.ts";
import {recordedPayment} from "../../shared/paymentHistory.js";
import {readAll} from "../../shared/eventReadiness.ts";
import {findStatementLink,statementServices,readStatementServices} from "../../shared/accountStatement.js";
import { reserveHostedPayment } from "../../shared/storedCards.ts";
import {customerMessageTemplate,formatCustomerMessage,customerBusinessName} from '../../shared/customerMessageTone.ts';

const appUrl = "https://pulse-system.base44.app";
const round2 = (value: number) => Math.round(value * 100) / 100;

// בונה את הודעת דרישת התשלום מתבנית ההגדרות (או מתבנית ברירת המחדל) לפי שפת הבקשה.
function renderLinkMessage(config, values, language = "he") {
  const configured = language === "en" ? config.payment_link_message_template_en : config.payment_link_message_template;
  return formatCustomerMessage(customerMessageTemplate('payment_link',language,configured),values);
}

export default async function(req) {
  let statementClaim=null,statementDb=null;
  try {
    const base44 = withRateLimitRetry(createClientFromRequest(req));
    const user = await base44.auth.me();
    if (!user) return Response.json({ error: "Unauthorized" }, { status: 401 });
    const { eventId, amount, chargeType, payer, description, mode, sendLink, language } = await req.json();
    // שפת הסליקה והמסמך שיופק - עברית כברירת מחדל.
    const docLanguage = language === "en" ? "en" : "he";
    // mode='link' - יצירת קישור לדף תשלום ושליחתו ללקוח, במקום הפניה מיידית.
    const statementMode=mode==="statement_link";
    if(statementMode&&(user.role!=="admin"||!eventId||chargeType!=="regular"))return Response.json({error:"Forbidden"},{status:403});
    const selfMode=mode==="statement_self";
    if(selfMode&&(!eventId||chargeType!=="regular"||(user.role!=="admin"&&user.user_type!=="client")))return Response.json({error:"Forbidden"},{status:403});
    const statementRequest=statementMode||selfMode;
    const isLinkMode = mode === "link"||statementRequest;
    const settings = statementRequest?await readAll(base44.asServiceRole.entities.AppSettings):await base44.asServiceRole.entities.AppSettings.list();
    const config = Object.fromEntries(settings.map((item) => [item.setting_key, item.setting_value]));
    if (config.billing_enabled !== "true") return Response.json({ error: "מודול החיוב אינו פעיל" }, { status: 403 });
    const isAdmin = user.role === "admin";
    // סליקה כללית (ללא אירוע) מותרת למנהלים בלבד.
    const isGeneral = !eventId;
    if (isGeneral && !isAdmin) return Response.json({ error: "סליקה כללית מותרת למנהלים בלבד" }, { status: 403 });
    if (!isAdmin && !(user.user_type === "client" && config.client_clearing_allowed === "true")) return Response.json({ error: "אין הרשאה לפתוח בקשת תשלום" }, { status: 403 });
    const requestedAmount = round2(Number(amount));
    if (!Number.isFinite(requestedAmount) || requestedAmount <= 0) return Response.json({ error: "חסרים פרטי תשלום תקינים" }, { status: 400 });
    if (!payer?.fullName || !payer?.phone) return Response.json({ error: "נדרשים שם מלא ומספר טלפון עבור הסליקה" }, { status: 400 });
    if (!config.invoice4u_clearing_company_type) return Response.json({ error: "יש להגדיר חברת סליקה בהגדרות התשלומים" }, { status: 400 });

    const linkChannels = isLinkMode ? (sendLink?.via === "both" ? ["whatsapp", "email"] : [sendLink?.via]).filter(Boolean) : [];
    const linkPhone = String(sendLink?.phone || payer?.phone || "").trim();
    const linkEmail = String(sendLink?.email || payer?.email || "").trim();
    if(selfMode&&config.client_clearing_allowed!=="true")return Response.json({error:"אין הרשאה לפתוח בקשת תשלום"},{status:403});
    if (statementRequest&&config.invoice4u_env!=="production")return Response.json({error:"קישור סיכום חשבון דורש סביבת סליקה פעילה"},{status:409});
    if (isLinkMode&&!statementRequest) {
      if (linkChannels.length === 0) return Response.json({ error: "יש לבחור ערוץ שליחה לקישור התשלום" }, { status: 400 });
      if (linkChannels.includes("whatsapp") && !linkPhone) return Response.json({ error: "נדרש מספר טלפון לשליחת הקישור בוואטסאפ" }, { status: 400 });
      if (linkChannels.includes("email") && !linkEmail) return Response.json({ error: "נדרשת כתובת אימייל לשליחת הקישור במייל" }, { status: 400 });
    }

    const vatRate = (Number(config.vat_rate) || 18) / 100;
    const usdIlsRate = Number(config.usd_ils_exchange_rate) || 3.6;
    const isInterested = payer.isInterestedInInvoice !== false;
    const fee = calculateProcessingFee(config, requestedAmount, docLanguage);
    const chargeTotal = round2(requestedAmount + fee.amount);
    const environment = config.invoice4u_env === "production" ? "production" : "qa";

    let event = null;
    let currency = "ILS";
    let isAdvance = false;
    let subject;

    if (isGeneral) {
      const itemName = String(description || "").trim();
      if (!itemName) return Response.json({ error: "נדרש תיאור לסליקה הכללית" }, { status: 400 });
      subject = itemName;
    } else {
      event = selfMode?await base44.asServiceRole.entities.Event.get(eventId):await base44.entities.Event.get(eventId);
      if(selfMode&&!canOpenClientEventCard(user,event))return Response.json({error:"Event not available"},{status:404});
      if (!event) return Response.json({ error: "האירוע לא נמצא" }, { status: 404 });
      if(statementRequest&&(event.stored_card_qa_only||event.whatsapp_buttons_qa_fixture))return Response.json({error:"לא ניתן להכין קישור סליקה אמיתי לאירוע בדיקה"},{status:409});
      if(!statementRequest&&event.statement_link_claim&&Date.now()-Number(event.statement_link_claim.split(":")[0])<600000)return Response.json({error:"הכנת קישור לתשלום כבר בטיפול. יש לרענן."},{status:409});
      if(statementRequest){
        // Token-scoped CAS serializes explicit statement link creation, even for
        // events without a linked stored-card customer. Never retry a pending attempt.
        statementDb=base44.asServiceRole.entities.Event;
        const old=event.statement_link_claim||"";
        const started=Number(old.split(":")[0]);
        if(old&&(!Number.isFinite(started)||Date.now()-started<600000))return Response.json({error:"הכנת קישור כבר בטיפול"},{status:409});
        const token=Date.now()+":"+crypto.randomUUID();
        const claim=await statementDb.updateMany({id:event.id,updated_date:event.updated_date,statement_link_claim:event.statement_link_claim??null},{$set:{statement_link_claim:token}});
        if(claim.updated!==1)return Response.json({error:"מצב האירוע השתנה. יש לרענן."},{status:409});
        statementClaim={id:event.id,token};
        event=await statementDb.get(eventId);
        if(selfMode&&!canOpenClientEventCard(user,event))return Response.json({error:"Event not available"},{status:404});
      }
      const [services, payments] = statementRequest?await Promise.all([
        readStatementServices(base44.asServiceRole.entities.EventService,eventId),
        readAll(base44.asServiceRole.entities.Payment,{event_id:eventId})
      ]):await Promise.all([
        base44.asServiceRole.entities.EventService.filter({ event_id: eventId }),
        base44.asServiceRole.entities.Payment.filter({ event_id: eventId })
      ]);
      const financials = calculateEventBalance(event,statementRequest?statementServices(services):services,statementRequest?payments.filter(recordedPayment):payments,vatRate,usdIlsRate);
      if(statementRequest){
        if(requestedAmount!==financials.balance)return Response.json({error:"יתרת החשבון השתנתה. יש לרענן."},{status:409});
        const current=findStatementLink(payments,financials,config,Date.now(),docLanguage);
        if(current.state==="ready")return Response.json({paymentLink:current.link.url,...(selfMode?{redirectUrl:current.link.url}:{}),reused:true,manual_only:true});
        if(current.state!=="create")return Response.json({error:"קיים תשלום בבירור או שקישור אינו זמין. יש לבדוק לפני יצירה נוספת."},{status:409});
      }
      currency = financials.currency;
      // אימות סכום בשרת: לא ניתן לסלוק יותר מהיתרה לתשלום.
      if (financials.balance <= 0) return Response.json({ error: "אין יתרה לתשלום באירוע זה" }, { status: 400 });
      if (requestedAmount > financials.balance + 0.01) return Response.json({ error: `לא ניתן לסלוק יותר מהיתרה לתשלום (${financials.balance.toLocaleString()})` }, { status: 400 });
      isAdvance = chargeType === "advance";
      if (isAdvance && financials.totalPaid > 0) return Response.json({ error: "מקדמה זמינה רק כאשר טרם התקבל תשלום באירוע" }, { status: 400 });
      subject = docLanguage === "en"
        ? (isAdvance ? `Advance payment for ${event.event_name}` : `Payment for ${event.event_name}`)
        : (isAdvance ? `מקדמה עבור ${event.event_name}` : `תשלום עבור ${event.event_name}`);
    }

    // The invoice is issued automatically after the charge, so the number must be known before it.
    const identity = await documentIdentity(base44.asServiceRole.entities, {
      event, payer: { name: payer.fullName, phone: payer.phone }, number: payer.identifier, type: payer.identifierType,
      required: amountNeedsIdentity(chargeTotal, currency, config)
    });
    const callbackToken = crypto.randomUUID();
    const payment = await reserveHostedPayment(base44.asServiceRole, event, config, requestedAmount, currency, () => base44.asServiceRole.entities.Payment.create({
      ...(isGeneral ? {} : { event_id: eventId }),
      amount: requestedAmount,
      currency,
      payment_date: new Date().toISOString().slice(0, 10),
      payment_method: "credit_card",
      payment_status: "pending",
      clearing_method: "hosted_page",
      charge_type: isGeneral ? "general" : (isAdvance ? "advance" : "regular"),
      processing_fee_amount: fee.amount,
      payer_name: payer.fullName,
      payer_phone: payer.phone,
      payer_email: payer.email || "",
      ...(identity ? { payer_identifier: identity.number, payer_identifier_type: identity.type } : {}),
      is_interested_in_invoice: isInterested,
      invoice4u_callback_token: callbackToken,
      document_language: docLanguage,
      is_payment_link: isLinkMode,
      ...(statementRequest?{statement_link_manual:true}:{}),
      notes: [isGeneral ? subject : (isAdvance ? "מקדמה" : ""), isLinkMode ? "דרישת תשלום בקישור" : ""].filter(Boolean).join(" - "),
      auto_invoice_mode:HOSTED_INVOICE_MODE,invoice_environment:environment,
      invoice_issuance_state:"pending",invoice_vat_percent:Number(config.vat_rate)||18,
      invoice_charge_label:subject,invoice_fee_label:fee.label|| (docLanguage === "en" ? "Processing fee" : "עמלת סליקה")
    }));
    const request = {
      Invoice4UUserApiKey: invoice4uToken(environment),
      Sum: chargeTotal,
      Currency: currency === "ILS" ? "NIS" : currency,
      Type: 1,
      CreditCardCompanyType: Number(config.invoice4u_clearing_company_type),
      FullName: payer.fullName,
      Phone: payer.phone,
      // כשהסולק אינו מעוניין בחשבונית - המסמך עדיין מופק, אך נשלח לבעל החשבון בלבד.
      Email: isInterested ? (payer.email || config.billing_fallback_email || config.owner_copy_email || "") : (config.owner_copy_email || config.billing_fallback_email || ""),
      Description: subject,
      OrderIdClientUsage: payment.id,
      // Invoice4U hosted auto-document issuance is disabled for NEW payments.
      // After the provider verifies the charge, the callback creates a
      // deduplicated two-line tax invoice / receipt in the DOCUMENT API.
      IsDocCreate: false,
      IsManualDocCreationsWithParams: false,
      DocHeadline: docLanguage === "en" ? (config.default_subject_en || subject) : (config.default_subject || subject),
      DocComments: docLanguage === "en" ? (config.default_email_comment_en || "") : (config.default_email_comment || ""),
      DocBranchId: config.invoice4u_branch_id || undefined,
      // Invoice4U מפיק את המסמך עם פרטי העסק בשפה שנבחרה כאן.
      Language: docLanguage,
      // בשליחת קישור הלקוח אינו בהכרח משתמש רשום - מפנים לדף הבית של המערכת.
      ReturnUrl: isLinkMode ? appUrl : (isGeneral ? `${appUrl}/BillingDashboard?payment=${payment.id}` : `${appUrl}/EventDetails?id=${eventId}&payment=${payment.id}`),
      CallBackUrl: `${appUrl}/functions/invoice4uClearingCallback?token=${callbackToken}`,
      IsQaMode: environment === "qa",
      Platform: "Pulse"
    };
    // תיעוד הבקשה והתגובה לאבחון תקלות סליקה. מפתח ה-API מוסתר כדי שלא ייחשף בלוגים.
    if(!statementRequest)console.log("[clearing] request", JSON.stringify({ ...request, Invoice4UUserApiKey: "***" }));
    const response = await invoice4uRequest(environment, "ProcessApiRequestV2", { request });
    const result = response.ProcessApiRequestV2Result || response;
    if(!statementRequest)console.log("[clearing] response", JSON.stringify(result));
    const errorMessage = invoice4uErrors(result);
    if (errorMessage || !result.ClearingRedirectUrl) {
      await base44.asServiceRole.entities.Payment.update(payment.id, { payment_status: "failed", invoice4u_clearing_status: errorMessage || "לא התקבל קישור לתשלום" });
      return Response.json({ error: errorMessage || "לא התקבל קישור לתשלום" }, { status: 400 });
    }
    const redirectUrl = result.ClearingRedirectUrl;

    if (!isLinkMode) return Response.json({ paymentId: payment.id, redirectUrl, chargedTotal: chargeTotal, fee: fee.amount });

    // שומרים את הקישור ומועד התפוגה - לתזכורת אוטומטית ולביטול דרישה שלא שולמה.
    const expiryDays = Number(config.payment_link_expiry_days);
    const expiresAt = Number.isFinite(expiryDays) && expiryDays > 0
      ? new Date(Date.now() + expiryDays * 86400000).toISOString()
      : null;
    await base44.asServiceRole.entities.Payment.update(payment.id, { payment_link_url: redirectUrl, ...(expiresAt ? { link_expires_at: expiresAt } : {}) });

    // The account statement is intentionally manual-only: no outbound job, email or WhatsApp.
    if(statementMode)return Response.json({paymentId:payment.id,paymentLink:redirectUrl,chargedTotal:chargeTotal,fee:fee.amount,manual_only:true});
    if(selfMode)return Response.json({paymentId:payment.id,redirectUrl,chargedTotal:chargeTotal,fee:fee.amount,manual_only:true});

    const businessName = customerBusinessName(config,docLanguage);
    const currencySymbol = currency === "USD" ? "$" : "₪";
    const messageBody = renderLinkMessage(config, {
      name: payer.fullName,
      business_name: businessName,
      description: subject,
      amount: `${currencySymbol}${chargeTotal.toLocaleString()}`,
      link: redirectUrl
    }, docLanguage);

    const failures: string[] = [];
    const queuedVia: string[] = [];
    const sentVia: string[] = [];
    const manualReviewVia: string[] = [];
    for (const channel of linkChannels) {
      try {
        if (channel === "whatsapp") {
          const receipt=await sendWhatsAppText(linkPhone,messageBody,base44,{sourceType:'payment_link',sourceId:payment.id||'',idempotencyKey:'payment-link:'+payment.id,expiresAt:expiresAt||''});
          const state=whatsappEnqueueReceiptState(receipt);
          if(isWhatsAppEnqueueConfirmed(receipt)){
            if(state==='accepted')sentVia.push('whatsapp');
            else queuedVia.push('whatsapp');
          }else if(state==='failed'||state==='cancelled'||state==='expired'||state==='resolved'){
            failures.push('וואטסאפ: ההודעה הקודמת נדחתה או הסתיימה, יש לבדוק לפני שליחה חוזרת.');
          }else{
            // An UNKNOWN dedup response is NEVER a fresh provider acceptance.
            manualReviewVia.push('whatsapp');
          }
        }else{
          const emailReceipt=await sendEmailOrDefer(base44, { to: linkEmail, subject: docLanguage === 'en' ? `Your payment details — ${subject}` : `פרטי התשלום שלכם — ${subject}`, body: messageBody.replaceAll("\n", "<br>"), from_name: businessName }, {expiresAt:expiresAt||''});
          if(emailReceipt?.scheduled)queuedVia.push('email');else sentVia.push('email');
        }
      } catch (sendError) {
        if(channel==='whatsapp' && !(sendError?.errorCode===400 && sendError?.deliveryUncertain===false)){
          // An SDK timeout may occur after an Outbox commit. No auto resend.
          manualReviewVia.push('whatsapp');
        }else{
          failures.push(channel === "whatsapp"
            ? "וואטסאפ: בקשת השליחה נדחתה לפני קליטה לתור."
            : "אימייל: שליחת ההודעה נכשלה.");
        }
      }
    }
    if (failures.length === linkChannels.length && !manualReviewVia.length) {
      await base44.asServiceRole.entities.Payment.update(payment.id, { notes: `${payment.notes || ""} (שליחת קישור נכשלה)`.trim() });
      return Response.json({ error: `הקישור נוצר אך השליחה נכשלה - ${failures.join(", ")}`, paymentId: payment.id, paymentLink: redirectUrl }, { status: 400 });
    }
    return Response.json({ paymentId: payment.id, paymentLink: redirectUrl,
      chargedTotal: chargeTotal, fee: fee.amount, sentVia, queuedVia, failures,
      manualReviewVia,manual_review_required:manualReviewVia.length>0 });
  } catch (error) { return Response.json({ error: error.message, ...(error.name === "IdentityError" ? { identity_required: true } : {}) }, { status: error.status || 500 }); }
  finally{
    if(statementClaim&&statementDb)try{
      await statementDb.updateMany({id:statementClaim.id,statement_link_claim:statementClaim.token},{$set:{statement_link_claim:""}});
    }catch{console.warn("[clearing] account statement claim release requires review");}
  }
}