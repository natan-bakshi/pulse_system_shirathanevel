import { supplierEventLocation } from '../../shared/supplierLocation.ts';
import { sendOneSignalOrDefer, drainDeferredOutbound } from '../../shared/outboundDelivery.ts';
import { loadEventReadiness,readAll } from '../../shared/eventReadiness.ts';
import {eventReminderWhatsAppKey} from '../../shared/whatsappBusinessKeys.ts';
import {ownerHeldReminderIncident} from '../../shared/eventReminderIncidentHold.ts';
import { isMissingAssignmentAlertDue, renderMissingAssignmentAlert } from '../../shared/missingAssignmentAlert.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { formatEventContacts } from '../../shared/eventContacts.ts';
import { sendWhatsAppText, sendWhatsAppToChat, toChatId } from '../../shared/whatsappSend.ts';
import { whatsappEnqueueReceiptState, isWhatsAppEnqueueConfirmed } from '../../shared/whatsappReceipt.ts';
import { parseAssignmentMap } from '../../shared/supplierCancellation.ts';
import { isShabbat, getShabbatEndTime, resolveNotificationDelay } from '../../shared/quietHours.ts';

const ONESIGNAL_APP_ID = Deno.env.get('ONESIGNAL_APP_ID');
const ONESIGNAL_API_KEY = Deno.env.get('ONESIGNAL_API_KEY');

/**
 * Processes pending push notifications that were delayed due to quiet hours
 * Should be run periodically (e.g., every 15 minutes) via scheduled automation
 * Uses OneSignal REST API directly
 */
Deno.serve(async (req) => {
    try {
        const base44 = withRateLimitRetry(createClientFromRequest(req));
        const user = await base44.auth.me();
        
        if (user?.role !== 'admin') {
            return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
        }
        
        console.log('[ScheduledPush] Processing pending push notifications...');
        try { await drainDeferredOutbound(base44); } catch { console.error('[ScheduledPush] Deferred outbound queue processing failed'); }
        
        const now = new Date().toISOString();
        
        // Get only pending notifications that are due now.
        // This prevents loading the full unsent queue into memory on every scheduled run.
        const dueNotifications = await readAll(base44.asServiceRole.entities.PendingPushNotification,{
            is_sent: false,
            scheduled_for: { "$lte": now }
        });
        
        console.log(`[ScheduledPush] Found ${dueNotifications.length} due notifications`);

        if (dueNotifications.length === 0) {
            return Response.json({
                success: true,
                skipped: true,
                reason: 'No due notifications',
                processed: 0,
                sent: 0,
                errors: 0,
                cleaned_up: 0
            });
        }
        
        let successCount = 0;
        let errorCount = 0;

        const shabbatActive = isShabbat();
        const shabbatEndTime = shabbatActive ? getShabbatEndTime() : null;

        const allUsers = await base44.asServiceRole.entities.User.list();
        const usersById = new Map(allUsers.map(u => [u.id, u]));
        const conditionCache = new Map();
        
        for (const pending of dueNotifications) {
            try {
                // --- EVENT REMINDER FAN-OUT ---
                // תזכורת אירוע אחת לאירוע, שמתפצלת בעת השליחה לכל הספקים
                // המאושרים + המנהלים. מטופלת בנפרד מלוגיקת המשתמש-הבודד.
                if (pending.condition_type === 'event_reminder_fanout') {
                    // בדיקת שבת: אם שבת - דחה ליציאת השבת
                    if (shabbatActive) {
                        await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, {
                            scheduled_for: shabbatEndTime.toISOString()
                        });
                        continue;
                    }
                    const fanoutResult = await processEventReminderFanout(base44, pending, ONESIGNAL_APP_ID, ONESIGNAL_API_KEY, allUsers);
                    // An individual WhatsApp enqueue failure must NOT mark the
                    // entire event reminder as processed. Next scheduled run
                    // resumes safely using the same per-recipient outbox keys.
                    if(fanoutResult.enqueueFailures > 0){
                        errorCount += fanoutResult.enqueueFailures;
                        console.error('[ScheduledPush] Event reminder enqueue incomplete; kept pending for safe reconciliation');
                        continue;
                    }
                    await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, { is_sent: true });
                    successCount += fanoutResult.sent;
                    console.log(`[ScheduledPush] Fan-out for event ${pending.related_event_id}: sent ${fanoutResult.sent}`);
                    continue;
                }

                // --- CONDITION RE-CHECK (lazy evaluation) ---
                // לפני שליחה בפועל: אם להתראה יש תנאי עסקי, בדוק שהוא עדיין מתקיים.
                // אם התנאי כבר לא רלוונטי (הספק הגיב / השיבוץ הושלם / החוב שולם) -
                // סמן כנשלח (ביטול שקט) ואל תשלח.
                if (pending.condition_type && pending.condition_type !== 'none') {
                    const stillRelevant = await isConditionStillMet(base44, pending, conditionCache);
                    if (!stillRelevant) {
                        await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, { is_sent: true });
                        console.log(`[ScheduledPush] Condition '${pending.condition_type}' no longer met for ${pending.id} - skipping (silent)`);
                        continue;
                    }
                }

                const targetUser = usersById.get(pending.user_id) || null;

                // --- ערוצים ודגלים שנשמרו ברשומה ---
                let pendingData = {};
                try {
                    pendingData = pending.data ? (JSON.parse(pending.data) || {}) : {};
                } catch (e) { pendingData = {}; }

                if (pending.condition_type === 'event_still_missing_assignments') {
                    const templates = await getCached(conditionCache, 'missingAssignment:template', () =>
                        base44.asServiceRole.entities.NotificationTemplate.filter({ type: 'ADMIN_MISSING_ASSIGNMENT', is_active: true }));
                    const template = templates[0];
                    const recipients = template?.admin_recipient_ids;
                    if (!template || targetUser?.role !== 'admin' || (Array.isArray(recipients) && recipients.length && !recipients.includes(targetUser.id))) {
                        await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, { is_sent: true });
                        continue;
                    }
                    const readiness = await getCached(conditionCache, `readiness:${pending.related_event_id}`,
                        () => loadEventReadiness(base44.asServiceRole, pending.related_event_id));
                    const content = renderMissingAssignmentAlert(template, readiness);
                    const channels = template.allowed_channels || ['push'];
                    pending.title = content.title;
                    pending.message = content.message;
                    pendingData = { ...pendingData,
                        send_push: channels.includes('push') && pendingData.send_push !== false,
                        send_whatsapp: channels.includes('whatsapp') && pendingData.send_whatsapp !== false,
                        whatsapp_message: content.whatsapp_message, phone: targetUser.phone || ''
                    };
                }

                // שבת ושעות שקט - אותה לוגיקה בדיוק כמו ביוצר ההתראות (shared/quietHours.ts),
                // לפי העדפות המשתמש: quiet_hours_start/end, quiet_hours_enabled, respect_shabbat.
                // דגל check_quiet_hours נשמר ברשומה ומכובד גם כאן (תאימות לאחור: חסר = true).
                const delayDecision = resolveNotificationDelay(targetUser, {
                    checkQuietHours: pendingData.check_quiet_hours !== false
                });
                if (delayDecision.shouldDelay && delayDecision.scheduledFor) {
                    await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, {
                        scheduled_for: delayDecision.scheduledFor.toISOString()
                    });
                    console.log(`[ScheduledPush] Delayed (${delayDecision.reason}) for ${pending.id}. Rescheduled for ${delayDecision.scheduledFor.toISOString()}`);
                    continue;
                }
                
                // תאימות לאחור: רשומה ישנה ללא send_push נחשבת כבקשת Push.
                let remainingPush = pendingData.send_push !== false;
                let remainingWhatsApp = pendingData.send_whatsapp === true;

                // Retry only when the provider definitely rejected the request. An uncertain outcome must not auto-retry.
                const finalize = async () => {
                    if (remainingPush || remainingWhatsApp) {
                        await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, {
                            data: JSON.stringify({ ...pendingData, send_push: remainingPush, send_whatsapp: remainingWhatsApp })
                        });
                        errorCount++;
                    } else {
                        const terminalWhatsAppState=['unknown','failed','cancelled','expired','resolved']
                            .includes(pendingData.whatsapp_delivery_state);
                        const finalPatch = terminalWhatsAppState
                            ? { is_sent: true, data: JSON.stringify({ ...pendingData, send_push: false, send_whatsapp: false }) }
                            : { is_sent: true };
                        await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, finalPatch);
                    }
                };

                // --- WhatsApp ---
                if (remainingWhatsApp) {
                    const phoneToUse = pendingData.phone || targetUser?.phone || '';
                    if (!phoneToUse && !pendingData.chat_id) {
                        // אין יעד - כשל סופי, לא מנסים שוב.
                        remainingWhatsApp = false;
                        console.log(`[ScheduledPush] No phone for pending ${pending.id} - WhatsApp skipped`);
                    } else {
                        try {
                            const context={sourceType:pendingData.source_type||'scheduled_notification',sourceId:pending.id,idempotencyKey:pendingData.idempotency_key||'scheduled-wa:'+pending.id,inAppNotificationId:pending.in_app_notification_id||'',eventServiceId:pending.related_event_service_id||'',supplierId:pending.related_supplier_id||pendingData.related_supplier_id||'',
                              notificationTemplateId:pendingData.notification_template_id||'',
                              quoteServiceIds:pending.template_type==='SUPPLIER_PENDING_REMINDER'?[pending.related_event_service_id]:[]};
                            const receipt=pendingData.chat_id && String(pendingData.chat_id).endsWith('@g.us')
                                ? await sendWhatsAppToChat(pendingData.chat_id,pendingData.whatsapp_message || pending.message,base44,context)
                                : await sendWhatsAppText(phoneToUse,pendingData.whatsapp_message || pending.message,base44,context);
                            const receiptState=whatsappEnqueueReceiptState(receipt);
                            if(isWhatsAppEnqueueConfirmed(receipt)){
                                remainingWhatsApp=false;
                                successCount++; // Queued/accepted by API, NEVER proof of delivery.
                            }else if(receiptState==='unknown' ||
                                ['failed','cancelled','expired','resolved'].includes(receiptState)){
                                // An idempotent Outbox lookup may find a past terminal
                                // failure/unknown. Never claim it queued or trigger another
                                // automatic send (the same business key cannot be replayed).
                                remainingWhatsApp=false;
                                pendingData.whatsapp_delivery_state=receiptState;
                                pendingData.whatsapp_job_id=String(receipt?.jobId||'');
                                pendingData.whatsapp_last_attempt_at=new Date().toISOString();
                                await base44.asServiceRole.entities.PendingPushNotification.update(pending.id,{
                                    data:JSON.stringify({...pendingData,send_whatsapp:false})
                                });
                                if(receiptState!=='unknown')errorCount++;
                                console.warn('[ScheduledPush] Existing WhatsApp outbox requires review, state='+receiptState);
                            }else{
                                throw new Error('WhatsApp outbox did not confirm queue acceptance');
                            }
                        } catch (waErr) {
                            if (waErr?.deliveryUncertain) {
                                remainingWhatsApp = false;
                                pendingData.whatsapp_delivery_state = 'unknown';
                                pendingData.whatsapp_last_attempt_at = new Date().toISOString();
                                // Persist immediately, even if the subsequent Push phase fails.
                                await base44.asServiceRole.entities.PendingPushNotification.update(pending.id, {
                                    data: JSON.stringify({ ...pendingData, send_whatsapp: false })
                                });
                                console.warn('[ScheduledPush] WhatsApp outcome unknown; automated resend suppressed');
                            } else {
                                console.error('[ScheduledPush] WhatsApp rejected; eligible for existing retry flow');
                            }
                        }
                    }
                }

                // --- Push ---
                if (!remainingPush) {
                    await finalize();
                    continue;
                }

                // Check if user has push enabled
                if (!targetUser?.push_enabled || !targetUser?.onesignal_subscription_id) {
                    console.log(`[ScheduledPush] User ${pending.user_id} has no push subscription - push skipped`);
                    remainingPush = false;
                    await finalize();
                    continue;
                }
                
                // Send the push notification via OneSignal REST API
                const oneSignalPayload = {
                    app_id: ONESIGNAL_APP_ID,
                    include_subscription_ids: [targetUser.onesignal_subscription_id],
                    contents: { 
                        en: pending.message,
                        he: pending.message
                    },
                    headings: { 
                        en: pending.title,
                        he: pending.title
                    },
                    data: {
                        notification_id: pending.in_app_notification_id,
                        link: pending.link || '',
                        delayed: true
                    }
                };
                
                if (pending.link) {
                    oneSignalPayload.url = pending.link;
                }
                
                let pushResponse;
                try {
                    pushResponse = await sendOneSignalOrDefer(base44, oneSignalPayload, pending.in_app_notification_id ? [pending.in_app_notification_id] : []);
                } catch (netErr) {
                    // שגיאת רשת - לא מסמנים כנשלח, נשמר לניסיון חוזר.
                    console.error(`[ScheduledPush] Push transport failure for ${pending.id} (will retry)`);
                    await finalize();
                    continue;
                }

                if (!pushResponse.ok) {
                    console.error(`[ScheduledPush] Push rejected with status ${pushResponse.status} (will retry)`);
                    await finalize();
                    continue;
                }

                let pushResult = null;
                try { pushResult = await pushResponse.json(); } catch (e) { pushResult = null; }

                // כשל סופי (אין נמען) - לא מסמנים push_sent אך גם לא מנסים שוב.
                remainingPush = false;

                if (pushResult?.scheduled) {
                    if(pending.in_app_notification_id)await base44.asServiceRole.entities.InAppNotification.update(pending.in_app_notification_id,{push_scheduled_for:pushResult.scheduled_for});
                } else if (pushResult?.id && pushResult?.recipients > 0) {
                    if (pending.in_app_notification_id) {
                        try {
                            await base44.asServiceRole.entities.InAppNotification.update(pending.in_app_notification_id, {
                                push_sent: true
                            });
                        } catch (e) {
                            console.warn('[ScheduledPush] Could not update in-app notification');
                        }
                    }
                    successCount++;
                    console.log(`[ScheduledPush] Push delivered for ${pending.id} (recipients: ${pushResult.recipients})`);
                } else {
                    console.log(`[ScheduledPush] Push had no recipients for ${pending.id}`);
                }

                await finalize();
                
            } catch (error) {
                errorCount++;
                console.error(`[ScheduledPush] Error processing notification ${pending.id}:`, error);
            }
        }
        
        // Clean up old sent notifications (older than 7 days)
        const sevenDaysAgo = new Date();
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
        
        const cleanupResult = await base44.asServiceRole.entities.PendingPushNotification.deleteMany({
            is_sent: true,
            created_date: { "$lt": sevenDaysAgo.toISOString() }
        });
        const cleanedUpCount = cleanupResult?.deleted_count || cleanupResult?.deletedCount || cleanupResult?.count || 0;
        
        return Response.json({
            success: true,
            processed: dueNotifications.length,
            sent: successCount,
            errors: errorCount,
            cleaned_up: cleanedUpCount
        });
        
    } catch (error) {
        console.error('[ScheduledPush] Error:', error);
        return Response.json({ error: error.message }, { status: 500 });
    }
});

// חישובי שבת/שעות שקט מיובאים מ-shared/quietHours.ts (מקור אמת אחד עם יוצר ההתראות).

async function getCached(cache, key, loader) {
    if (!cache) return await loader();
    if (!cache.has(key)) cache.set(key, loader());
    return await cache.get(key);
}

// ============================================================
// בדיקת תנאי עסקי לפני שליחה (Lazy Evaluation)
// מחזיר true אם ההתראה עדיין רלוונטית וצריך לשלוח, אחרת false.
// ============================================================
async function isConditionStillMet(base44, pending, cache) {
    try {
        switch (pending.condition_type) {
            case 'supplier_still_pending': {
                // פאזה 4: שלח רק אם הספק עדיין במצב 'pending' באותו שירות.
                if (!pending.related_event_service_id || !pending.related_supplier_id) return false;
                const es = await getCached(cache, `eventService:${pending.related_event_service_id}`, () => base44.asServiceRole.entities.EventService.get(pending.related_event_service_id));
                if (!es) return false;
                let statuses = {};
                let supplierIds = [];
                try { statuses = JSON.parse(es.supplier_statuses || '{}'); } catch { statuses = {}; }
                try { supplierIds = JSON.parse(es.supplier_ids || '[]'); } catch { supplierIds = []; }
                if (!Array.isArray(supplierIds) || !supplierIds.includes(pending.related_supplier_id)) return false;
                return (statuses[pending.related_supplier_id] || 'pending') === 'pending';
            }
            case 'event_still_missing_assignments': {
                if (!pending.related_event_id) return false;
                const readiness = await getCached(cache, `readiness:${pending.related_event_id}`,
                    () => loadEventReadiness(base44.asServiceRole, pending.related_event_id));
                return isMissingAssignmentAlertDue(readiness);
            }
            case 'event_still_has_balance': {
                // פאזה 6: שלח רק אם עדיין יש יתרת תשלום לאירוע.
                if (!pending.related_event_id) return false;
                const event = await getCached(cache, `event:${pending.related_event_id}`, () => base44.asServiceRole.entities.Event.get(pending.related_event_id));
                if (!event || event.status === 'cancelled') return false;
                const [eventServices, allPayments, appSettings] = await Promise.all([
                    getCached(cache, `eventServices:${pending.related_event_id}`, () => base44.asServiceRole.entities.EventService.filter({ event_id: pending.related_event_id })),
                    getCached(cache, `payments:${pending.related_event_id}`, () => base44.asServiceRole.entities.Payment.filter({ event_id: pending.related_event_id })),
                    getCached(cache, 'appSettings:all', () => base44.asServiceRole.entities.AppSettings.list())
                ]);
                const vatSetting = appSettings.find(s => s.setting_key === 'vat_rate');
                const vatRate = vatSetting ? parseFloat(vatSetting.setting_value) / 100 : 0.17;
                let totalCost = 0;
                if (event.all_inclusive && event.all_inclusive_price) {
                    totalCost = event.all_inclusive_price;
                    if (!event.all_inclusive_includes_vat) totalCost *= (1 + vatRate);
                } else if (event.total_override) {
                    totalCost = event.total_override;
                    if (!event.total_override_includes_vat) totalCost *= (1 + vatRate);
                } else {
                    for (const es of eventServices) {
                        const price = es.custom_price || es.total_price || 0;
                        const quantity = es.quantity || 1;
                        let serviceCost = price * quantity;
                        if (!es.includes_vat) serviceCost *= (1 + vatRate);
                        totalCost += serviceCost;
                    }
                }
                if (event.discount_amount) totalCost = Math.max(0, totalCost - event.discount_amount);
                const totalPaid = allPayments
                    .filter(p => p.payment_status === 'completed')
                    .reduce((sum, p) => sum + (p.amount || 0), 0);
                return (totalCost - totalPaid) > 0;
            }
            case 'event_still_open_quote': {
                // הצעות מחיר: שלח רק אם האירוע עדיין בסטטוס 'quote'.
                if (!pending.related_event_id) return false;
                const event = await getCached(cache, `event:${pending.related_event_id}`, () => base44.asServiceRole.entities.Event.get(pending.related_event_id));
                if (!event) return false;
                return event.status === 'quote';
            }
            case 'task_still_pending': {
                // משימות: שלח רק אם המשימה עדיין קיימת ולא הושלמה.
                if (!pending.related_task_id) return false;
                let task = null;
                try { task = await getCached(cache, `task:${pending.related_task_id}`, () => base44.asServiceRole.entities.Task.get(pending.related_task_id)); } catch (e) { if (e?.status === 404) return false; throw e; }
                if (!task) return false;
                return !task.is_completed;
            }
            default:
                return true;
        }
    } catch (e) {
        console.warn(`[ScheduledPush] Condition check error for ${pending.id}:`, e.message);
        // הרשומה שהתנאי תלוי בה נמחקה - אין על מה להזכיר.
        if (e?.status === 404 && pending.condition_type !== 'event_still_missing_assignments') return false;
        // תקלה זמנית בקריאה אינה הוכחה שהתזכורת מיותרת: משאירים אותה ממתינה
        // לריצה הבאה. בעבר היא סומנה כנשלחה והלכה לאיבוד.
        throw e;
    }
}

// ============================================================
// Event Reminder Fan-out
// תזכורת אירוע אחת מתפצלת לכל הספקים המאושרים + מנהלים בעת השליחה.
// מחשב את קבוצת הנמענים הדינמית כרגע (מקור אמת חי), בונה את התוכן
// מתוך תבניות SUPPLIER_EVENT_REMINDER / ADMIN_EVENT_REMINDER, ושולח
// push (למשתמשים רשומים) + whatsapp (ישירות לטלפון).
// ============================================================
async function processEventReminderFanout(base44, pending, oneSignalAppId, oneSignalApiKey, preloadedUsers = null) {
    const result = { sent: 0, enqueueFailures: 0 };
    const eventId = pending.related_event_id;
    if (!eventId) return result;

    const event = await base44.asServiceRole.entities.Event.get(eventId);
    if (!event || event.status === 'cancelled') return result;
    if(ownerHeldReminderIncident(event.event_date,new Date()))return result;
    // לא שולחים אם האירוע כבר עבר
    if (new Date(event.event_date) < new Date()) return result;
    // שולחים רק לאירוע פעיל (confirmed / in_progress)
    if (!['confirmed', 'in_progress'].includes(event.status)) return result;

    const [eventServices, allSuppliers, templates] = await Promise.all([
        readAll(base44.asServiceRole.entities.EventService,{ event_id: eventId }),
        readAll(base44.asServiceRole.entities.Supplier),
        base44.asServiceRole.entities.NotificationTemplate.filter({ is_active: true })
    ]);
    const allUsers = preloadedUsers || await base44.asServiceRole.entities.User.list();

    const suppliersMap = new Map(allSuppliers.map(s => [s.id, s]));
    const usersByEmail = new Map(allUsers.filter(u => u.email).map(u => [u.email.toLowerCase(), u]));
    const adminUsers = allUsers.filter(u => u.role === 'admin');

    const supplierTemplate = templates.find(t => t.type === 'SUPPLIER_EVENT_REMINDER');
    const adminTemplate = templates.find(t => t.type === 'ADMIN_EVENT_REMINDER');

    // תורים לשליחה
    const whatsappQueue = []; // { phone, message }
    const pushQueue = []; // { subscriptionId, title, message, link, userId }

    // ---- ספקים מאושרים ----
    if (supplierTemplate) {
        const allowedChannels = supplierTemplate.allowed_channels || ['push'];
        const seenSuppliers = new Set();
        for (const es of eventServices) {
            if (!es.supplier_ids || !es.supplier_statuses) continue;
            let ids = [], sts = {};
            try { ids = JSON.parse(es.supplier_ids); sts = JSON.parse(es.supplier_statuses); } catch { continue; }
            for (const supplierId of ids) {
                const status = sts[supplierId];
                if (status !== 'approved' && status !== 'confirmed') continue;
                const dedupeKey = String(supplierId);
                if (seenSuppliers.has(dedupeKey)) continue;
                seenSuppliers.add(dedupeKey);

                const supplier = suppliersMap.get(supplierId);
                if (!supplier) continue;

                const ctx = buildEventCtx(event, supplier, null, es);
                const title = replacePH(supplierTemplate.title_template, ctx);
                const message = replacePH(supplierTemplate.body_template, ctx);
                const waMessage = replacePH(supplierTemplate.whatsapp_body_template || supplierTemplate.body_template, ctx);
                const link = buildDL(supplierTemplate.deep_link_base, supplierTemplate.deep_link_params_map, ctx);

                if (allowedChannels.includes('whatsapp') && supplier.whatsapp_enabled !== false) {
                  const whatsappTarget = getSupplierWhatsAppTarget(supplier);
                  if (whatsappTarget.chatId) whatsappQueue.push({chatId:whatsappTarget.chatId,
                    phone:supplier.phone,message:waMessage,supplierId,
                    quoteServiceIds:eventServices.filter(s=>['approved','confirmed'].includes(
                      parseAssignmentMap(s.supplier_statuses)[supplierId])).map(s=>s.id),
                    idempotencyKey:eventReminderWhatsAppKey(event,supplierTemplate,'supplier',supplierId)});
                  else {
                    // Never silently mark a configured recipient as reminded
                    // just because their contact contained an invalid phone.
                    // Retain the fan-out for an owner to fix the contact;
                    // already accepted recipients are protected by Outbox keys.
                    result.enqueueFailures++;
                    console.warn('[ScheduledPush] Supplier reminder destination invalid; event:',event.id,
                      'supplier:',supplierId);
                  }
                }
                if (allowedChannels.includes('push')) {
                    const supplierUser = (supplier.contact_emails || [])
                        .map(email => usersByEmail.get(String(email).toLowerCase()))
                        .find(Boolean);
                    if (supplierUser?.push_enabled && supplierUser?.onesignal_subscription_id) {
                        pushQueue.push({ subscriptionId: supplierUser.onesignal_subscription_id, title, message, link, userId: supplierUser.id });
                    }
                }
            }
        }
    }

    // ---- מנהלים ----
    if (adminTemplate) {
        const allowedChannels = adminTemplate.allowed_channels || ['push'];
        const ids = adminTemplate.admin_recipient_ids;
        const targetedAdmins = (Array.isArray(ids) && ids.length > 0)
            ? adminUsers.filter(a => ids.includes(a.id))
            : adminUsers;
        for (const admin of targetedAdmins) {
            const ctx = buildEventCtx(event, null, admin, null);
            const title = replacePH(adminTemplate.title_template, ctx);
            const message = replacePH(adminTemplate.body_template, ctx);
            const waMessage = replacePH(adminTemplate.whatsapp_body_template || adminTemplate.body_template, ctx);
            const link = buildDL(adminTemplate.deep_link_base, adminTemplate.deep_link_params_map, ctx);

            if (allowedChannels.includes('whatsapp') && admin.phone) {
                whatsappQueue.push({phone:admin.phone,message:waMessage,
                  idempotencyKey:eventReminderWhatsAppKey(event,adminTemplate,'admin',admin.id)});
            }
            if (allowedChannels.includes('push') && admin.push_enabled && admin.onesignal_subscription_id) {
                pushQueue.push({ subscriptionId: admin.onesignal_subscription_id, title, message, link, userId: admin.id });
            }
        }
    }

    // ---- שליחת WhatsApp (דרך המודול המשותף) ----
    for (const wa of whatsappQueue) {
        try {
            const chatId = wa.chatId || toChatId(wa.phone);
            if (!chatId) {
                result.enqueueFailures++;
                console.warn('[ScheduledPush] Event reminder target is missing a valid WhatsApp chat');
                continue;
            }
            // The daily and fan-out producers share the same business key.
            // Keep the legacy transport kind intact; no new buttons or sends
            // are enabled by this idempotency change.
            const receipt=await sendWhatsAppToChat(chatId, wa.message, base44,
              {sourceType:'scheduled_fanout',sourceId:pending.id||'',supplierId:wa.supplierId||'',
               quoteServiceIds:wa.quoteServiceIds||[],
               idempotencyKey:wa.idempotencyKey});
            if(isWhatsAppEnqueueConfirmed(receipt)){
                result.sent++;
            }else{
                // A previous unknown/rejected outbox record is not safe to
                // replay automatically. Leave the source open for review.
                result.enqueueFailures++;
            }
        } catch (e) {
            result.enqueueFailures++;
            console.warn('[ScheduledPush] Fan-out WhatsApp enqueue failed for one recipient');
        }
    }
    // Never send Push then retry it a second time simply because a sibling
    // WhatsApp failed to enter the durable queue. Retry only missing WA next run.
    if(result.enqueueFailures>0)return result;

    // ---- שליחת Push ----
    if (oneSignalAppId && oneSignalApiKey && pushQueue.length > 0) {
        const FORCED_BASE_URL = 'https://pulse-system.base44.app';
        // איגוד לפי הודעה זהה לשליחה יעילה
        const groups = new Map();
        for (const p of pushQueue) {
            const key = `${p.title}|||${p.message}|||${p.link}`;
            if (!groups.has(key)) groups.set(key, { ...p, subscriptionIds: [] });
            groups.get(key).subscriptionIds.push(p.subscriptionId);
        }
        for (const [, group] of groups) {
            try {
                let pushLink = '';
                if (group.link) pushLink = group.link.startsWith('http') ? group.link : `${FORCED_BASE_URL}${group.link.startsWith('/') ? group.link : '/' + group.link}`;
                const resp = await sendOneSignalOrDefer(base44, {
                        app_id: oneSignalAppId,
                        include_subscription_ids: group.subscriptionIds,
                        contents: { en: group.message, he: group.message },
                        headings: { en: group.title, he: group.title },
                        url: pushLink || undefined,
                        data: { link: pushLink, delayed: true }
                    });
                const r = await resp.json();
                if (r.id && r.recipients > 0) result.sent += r.recipients;
            } catch (e) {
                console.warn('[ScheduledPush] Fan-out push error:', e.message);
            }
        }
    }

    return result;
}

// בונה הקשר משתנים לתזכורת אירוע (זהה ל-buildEventContext ב-dailyScheduledNotifications)
function buildEventCtx(event, supplier, userOrAdmin, eventService) {
    let effectiveTime = event.event_time || '';
    if (supplier && eventService) {
        const at = eventService.supplier_arrival_time;
        if (at && typeof at === 'string' && at.trim() !== '') effectiveTime = at.trim();
    }
    return {
        event_name: event.event_name || '',
        family_name: event.family_name || event.event_name || '',
        event_date: fmtDate(event.event_date),
        event_time: effectiveTime,
        event_location: supplier ? supplierEventLocation(event, eventService) : (event.location || ''),
        supplier_name: supplier ? (supplier.contact_person || supplier.supplier_name) : '',
        supplier_phone: supplier?.phone || '',
        service_name: '',
        event_id: event.id,
        event_contacts: formatEventContacts(event),
        admin_name: userOrAdmin?.full_name || '',
        user_name: userOrAdmin?.full_name || '',
        client_name: userOrAdmin?.full_name || ''
    };
}

function replacePH(template, data) {
    if (!template) return '';
    return template.replace(/\{\{?([\w_]+)\}?}/g, (match, key) => {
        const value = data[key];
        return value !== undefined && value !== null ? String(value) : match;
    });
}

function buildDL(basePage, paramsMapJson, data) {
    if (!basePage) return '/';
    let url = `/${basePage}`;
    if (paramsMapJson) {
        try {
            const paramsMap = JSON.parse(paramsMapJson);
            const params = new URLSearchParams();
            for (const [key, valueTemplate] of Object.entries(paramsMap)) {
                const value = replacePH(valueTemplate, data);
                if (value && !value.includes('{{')) params.append(key, value);
            }
            const paramString = params.toString();
            if (paramString) url += (url.includes('?')?'&':'?')+paramString;
        } catch (e) {}
    }
    return url;
}

function normalizeGroupChatId(groupValue) {
    if (!groupValue) return '';
    const raw = String(groupValue).trim();
    const existingMatch = raw.match(/[A-Za-z0-9_-]+@g\.us/);
    if (existingMatch) return existingMatch[0];
    const bareGroupId = raw.replace(/\s/g, '');
    if (/^[0-9-]{8,}$/.test(bareGroupId)) return `${bareGroupId}@g.us`;
    return '';
}

function getSupplierWhatsAppTarget(supplier) {
    const preferredChannel = supplier?.preferred_channel || supplier?.preferredchannel || 'phone';
    const groupChatId = normalizeGroupChatId(supplier?.whatsapp_group_url || supplier?.whatsappgroupurl);
    if (preferredChannel === 'group' && groupChatId) {
        return { chatId: groupChatId, phone: supplier?.phone || '' };
    }
    return { chatId: toChatId(supplier?.phone), phone: supplier?.phone || '' };
}

function fmtDate(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return '';
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = date.getFullYear();
    return `\u200E${dd}/${mm}/${yyyy}`;
}
