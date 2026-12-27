import { supplierEventLocation } from '../../shared/supplierLocation.ts';
import { getClientContacts, getEventContacts } from '../../shared/eventFields.js';
import {isGreenButtonQaFixtureEventPayload,isGreenButtonQaFixtureServicePayload}
 from '../../shared/greenButtonQaFixture.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.38';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { formatEventContacts } from '../../shared/eventContacts.ts';
import { createNotificationCore } from '../../shared/notificationCore.ts';
import { sendWhatsAppToChat, toChatId } from '../../shared/whatsappSend.ts';
import {readWhatsAppQueueControl} from '../../shared/whatsappOutbox.ts';
import {resolveWhatsAppProvider} from '../../shared/whatsappProviderConfig.ts';
import {productionAssignmentPrivateTarget} from '../../shared/supplierPortalLink.ts';
import { assignmentWhatsAppKey, assignmentWhatsAppContext, cleanMissingAssignmentTime } from '../../shared/assignmentWhatsApp.ts';
import { resolveNotificationDelay } from '../../shared/quietHours.ts';
import { entityTriggerWhatsAppContext } from '../../shared/entityTriggerWhatsApp.ts';
import { isWhatsAppEnqueueConfirmed } from '../../shared/whatsappReceipt.ts';
import { shouldScheduleAssignmentReplyReminder, pendingApprovalReminderSupplierIds } from '../../shared/assignmentReminderTiming.ts';
import { isEventChangeStatusReset } from '../../shared/eventChangeReconfirmation.ts';
import { cancelledAssignments, parseAssignedIds, parseAssignmentMap, isUpcomingEvent, hasCancellationNotice, findCancellationJobs } from '../../shared/supplierCancellation.ts';
import { supplierEventChangeSnapshot, detectSupplierEventChanges } from '../../shared/supplierEventChange.ts';

/**
 * Handle Entity Events (Create/Update) for Notification Triggers
 * Triggered by Entity Automation: Event/EventService (create/update)
 * Purpose: Check 'entity_create' and 'entity_update' notification templates and send alerts.
 * Supports 'changed' operator to detect specific field updates.
 */
Deno.serve(async (req) => {
    try {
        const base44 = withRateLimitRetry(createClientFromRequest(req));

        // אימות קשיח: מנהל בלבד, לפני קריאת ה-payload ולפני שימוש ב-service role.
        let user = null;
        try {
            user = await base44.auth.me();
        } catch (e) {
            user = null;
        }
        if (!user) {
            return Response.json({ error: 'Unauthorized' }, { status: 401 });
        }
        if (user.role !== 'admin') {
            return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
        }

        const payload = await req.json();
        
        // Payload: { event: { type, entity_name, entity_id }, data: {...}, old_data: {...} }
        const { event, data, old_data } = payload;
        
        // Handle variations in payload keys
        const oldData = old_data || payload.olddata;

        if (!event || !data) {
            // console.error('[HandleEntityEvents] Invalid payload structure');
            return Response.json({ skipped: true, reason: 'Invalid payload' });
        }
        // Turning an assigned service into an external one cancels its suppliers.
        const becameExternal = Boolean(data.is_external && oldData && !oldData.is_external &&
            parseAssignedIds(oldData.supplier_ids).length);
        if ((event.entity_name || event.entityname) === 'EventService' && data.is_external && !becameExternal) {
            return Response.json({ skipped: true, reason: 'External services do not trigger assignments or notifications' });
        }

        // FIX: Handle both snake_case and lowercase variations from SDK
        const entityName = event.entity_name || event.entityname;
        
        if (!entityName) {
            return Response.json({ skipped: true, reason: 'Missing entity name' });
        }
        // A single owner-approved, customer-free fixture has ONE notification
        // owner: the signed QA Outbox. Never emit unrelated Push/Email/WhatsApp
        // or scheduled reminders from generic entity event automations.
        const qaEnv=(key)=>Deno.env.get(key);
        if ((entityName==='Event'&&isGreenButtonQaFixtureEventPayload(data,qaEnv,event.entity_id))||
            (entityName==='EventService'&&isGreenButtonQaFixtureServicePayload(data,qaEnv,event.entity_id)))
            return Response.json({skipped:true,reason:'qa_fixture_notifications_isolated'});

        const triggerType = event.type === 'create' ? 'entity_create' : 'entity_update';
        // console.log(`[HandleEntityEvents] Processing ${entityName} ${triggerType} (ID: ${event.entity_id})`);

        // 1. Fetch relevant templates
        let triggerTypesToFetch = [triggerType]; 

        // Helper for safe parsing
        const safeParse = (val) => {
            if (val === undefined || val === null) return [];
            if (Array.isArray(val) || typeof val === 'object') return val;
            try { return JSON.parse(val); } catch (e) { return []; }
        };

        // Special logic for EventService Supplier Assignments
        if (entityName === 'EventService' && triggerType === 'entity_update') {
            const oldIds = safeParse(oldData?.supplier_ids || oldData?.supplierids);
            const newIds = safeParse(data.supplier_ids || data.supplierids);

            // Check if supplier added
            const oldIdsStr = Array.isArray(oldIds) ? oldIds.map(String) : [];
            const newIdsStr = Array.isArray(newIds) ? newIds.map(String) : [];

            const added = newIdsStr.filter(id => !oldIdsStr.includes(id));
            if (added.length > 0) {
                triggerTypesToFetch.push('supplier_assignment_create');
                event.added_supplier_ids = added; 
                console.log(`[HandleEntityEvents] Detected supplier assignment creation. Added: ${added.join(', ')}`);
            }

            // Check if supplier removed
            const removed = oldIdsStr.filter(id => !newIdsStr.includes(id));
            if (removed.length > 0) {
                event.removed_supplier_ids = removed;
                console.log(`[HandleEntityEvents] Detected supplier assignment deletion. Removed: ${removed.join(', ')}`);
            }

            // Check if supplier status changed
            const oldStatuses = safeParse(oldData?.supplier_statuses || oldData?.supplierstatuses);
            const newStatuses = safeParse(data.supplier_statuses || data.supplierstatuses);
            
            event.changed_status_supplier_ids = [];

            if (newStatuses && typeof newStatuses === 'object') {
                for (const [supId, newStatus] of Object.entries(newStatuses)) {
                    // Safe access to old status
                    const oldStatus = oldStatuses && typeof oldStatuses === 'object' ? oldStatuses[supId] : undefined;
                    
                    if (oldStatus !== newStatus) {
                        triggerTypesToFetch.push('assignment_status_change');
                        event.changed_status_supplier_ids.push({ id: supId, status: newStatus, old_status: oldStatus });
                        // Reassigning a previously rejected/confirmed supplier to
                        // pending requires a NEW assignment request even if the
                        // supplier ID was already in supplier_ids.
                        const hadPreviousStatusData = oldData && (oldData.supplier_statuses !== undefined ||
                          oldData.supplierstatuses !== undefined);
                        if (hadPreviousStatusData && oldStatus && oldStatus !== 'pending' &&
                          newStatus === 'pending' && !event.added_supplier_ids?.includes(supId) &&
                          !isEventChangeStatusReset(oldData,data,supId)) {
                            event.added_supplier_ids = [...(event.added_supplier_ids || []), supId];
                            triggerTypesToFetch.push('supplier_assignment_create');
                        }
                        console.log(`[HandleEntityEvents] Detected status change for supplier ${supId}: ${oldStatus} -> ${newStatus}`);
                    }
                }
            }

            event.cancelled_suppliers = cancelledAssignments({
                removedIds: removed,
                changes: event.changed_status_supplier_ids.filter(change => newIdsStr.includes(change.id)),
                previousStatuses: parseAssignmentMap(oldData?.supplier_statuses || oldData?.supplierstatuses),
                declinedBySupplier: id => wasDeclinedBySupplier(data, oldData, id)
            });
            if (event.cancelled_suppliers.length > 0) triggerTypesToFetch.push('supplier_assignment_delete');
        }
        
        // Special logic for Event Critical Updates
        if (entityName === 'Event' && triggerType === 'entity_update' && oldData) {
             const changedFields = detectSupplierEventChanges(oldData, data);

             if (changedFields.length > 0) {
                 // All supplier-visible critical edits, including location and
                 // concept, must be decided by an administrator. No automatic
                 // WhatsApp send or status reset is allowed on an Event write.
                 try {
                     const services = await base44.asServiceRole.entities.EventService.filter({
                         event_id: data.id
                     });
                     let hasAssignedSuppliers = false;
                     for (const s of services) {
                         try {
                             const ids = typeof s.supplier_ids === 'string'
                                 ? JSON.parse(s.supplier_ids || '[]') : s.supplier_ids;
                             if (Array.isArray(ids) && ids.length > 0) {
                                 hasAssignedSuppliers = true;
                                 break;
                             }
                         } catch {}
                     }
                     if (hasAssignedSuppliers) {
                         const context = supplierEventChangeSnapshot(oldData, data);
                         if (context.fields.length === 0)
                             throw new Error('Changed event fields could not be recorded');
                         await base44.asServiceRole.entities.Event.update(data.id, {
                             date_change_pending_action: true,
                             supplier_event_change_context: JSON.stringify(context),
                             previous_event_date:
                                 context.before.event_date ?? oldData.previous_event_date ?? oldData.event_date ?? '',
                             previous_event_time:
                                 context.before.event_time ?? oldData.previous_event_time ?? oldData.event_time ?? ''
                         });
                         return Response.json({
                             success: true, notifications_sent: 0,
                             reason: 'Supplier event change awaits administrator decision'
                         });
                     }
                 } catch (error) {
                     // Fail closed. A temporary query/write failure must never
                     // make a real event edit silently notify suppliers.
                     console.error('[HandleEntityEvents] Event decision recording failed:', error);
                     return Response.json({
                         success: false, notifications_sent: 0,
                         error: 'Supplier change decision needs manual recovery'
                     }, { status: 503 });
                 }
                 // No assigned suppliers: no supplier update is necessary.
                 return Response.json({
                     success: true, notifications_sent: 0,
                     reason: 'No assigned suppliers require an update'
                 });
             }
        }

        // Enrich Data with Calculated Fields for Events
        let enrichedData = { ...data };
        if (entityName === 'Event') {
            try {
                // Fetch context
                const [payments, services] = await Promise.all([
                    base44.asServiceRole.entities.Payment.filter({ event_id: data.id }),
                    base44.asServiceRole.entities.EventService.filter({ event_id: data.id })
                ]);

                // Financials
                const totalPaid = payments.reduce((sum, p) => sum + (p.amount || 0), 0);
                const totalPrice = data.total_override || data.totaloverride || data.all_inclusive_price || data.allinclusiveprice || data.total_price || data.totalprice || 0;
                const balance = totalPrice - totalPaid;
                const paymentPercentage = totalPrice > 0 ? (totalPaid / totalPrice) * 100 : 0;

                // Suppliers
                const assignedSupplierIds = new Set();
                services.forEach(s => {
                    const sIds = s.supplier_ids || s.supplierids;
                    if (sIds) {
                        const ids = safeParse(sIds);
                        if (Array.isArray(ids)) ids.forEach(id => assignedSupplierIds.add(id));
                    }
                });

                // Dates
                const eventDateStr = data.event_date || data.eventdate;
                const createdDateStr = data.created_date || data.createddate;
                
                if (eventDateStr) {
                    const eventDate = new Date(eventDateStr);
                    const now = new Date();
                    const daysUntil = Math.ceil((eventDate - now) / (1000 * 60 * 60 * 24));
                    const daysSinceCreated = createdDateStr ? Math.ceil((now - new Date(createdDateStr)) / (1000 * 60 * 60 * 24)) : 0;
                    const month = eventDate.getMonth() + 1;
                    const dayOfWeek = eventDate.getDay(); // 0-6
                    const isWeekend = dayOfWeek === 5 || dayOfWeek === 6; // Fri/Sat

                    enrichedData = {
                        ...enrichedData,
                        total_paid: totalPaid,
                        balance: balance,
                        payment_percentage: paymentPercentage,
                        is_fully_paid: balance <= 0,
                        supplier_count: assignedSupplierIds.size,
                        days_until_event: daysUntil,
                        creation_date_age: daysSinceCreated,
                        event_month: month,
                        is_weekend: isWeekend
                    };
                }

            } catch (e) {
                console.error('[HandleEntityEvents] Error enriching event data', e);
            }
        }

        // Supplier reply reminders are secondary work. A single supplier can
        // be both "added" and "changed to pending" in this same event; do not
        // schedule twice. One malformed reminder must never prevent the
        // immediate assignment/other notification templates from running.
        let reminderScheduleErrors=0;
        // Request-local cache only; no cross-request or cross-user state.
        const notificationCache={};
        if (entityName === 'EventService' && triggerType === 'entity_update') {
            const candidates=pendingApprovalReminderSupplierIds(
                data.supplier_ids||data.supplierids,
                event.added_supplier_ids||[],
                event.changed_status_supplier_ids||[],
                data.supplier_statuses||data.supplierstatuses
            );
            for(const supId of candidates){
                try{await scheduleSupplierPendingReminder(base44,data,supId,notificationCache);}
                catch(error){
                    reminderScheduleErrors++;
                    console.error('[HandleEntityEvents] One pending-approval reminder could not be scheduled');
                }
            }
        }

        // Fetch all matching templates
        let templates = [];
        
        for (const type of new Set(triggerTypesToFetch)) {
            const res = await base44.asServiceRole.entities.NotificationTemplate.filter({ 
                is_active: true, 
                trigger_type: type, 
                entity_name: entityName 
            });
            templates = [...templates, ...res];
        }
        
        if (templates.length === 0) {
            // console.log(`[HandleEntityEvents] No templates found for ${entityName} (Types: ${triggerTypesToFetch.join(', ')})`);
            return Response.json({ success: reminderScheduleErrors===0, notifications_sent: 0,
                reminder_schedule_errors:reminderScheduleErrors });
        }

        console.log(`[HandleEntityEvents] Found ${templates.length} templates for ${entityName}`);

        let notificationsSent = 0;
        const notificationErrors = [];

        for (const template of templates) {
            let assignmentSupplierBeingProcessed = '';
            try {
                // Check Conditions
                const conditionsMet = await checkConditions(base44, template, enrichedData, oldData, event, triggerType);
                
                if (conditionsMet) {
                    // Smart Targeting Logic
                    
                    // Case 1 - New Supplier Assignment
                    if (template.trigger_type === 'supplier_assignment_create' && event.added_supplier_ids?.length > 0) {
                        for (const supId of event.added_supplier_ids) {
                            assignmentSupplierBeingProcessed = supId;
                            const specificEvent = { ...event, specific_recipient_id: supId };
                            await sendNotification(base44, template, enrichedData, specificEvent, entityName, notificationCache);
                            notificationsSent++;
                        }
                    }
                    // Case 2 - Supplier cancellation (removed, or a confirmed assignment rejected by an admin).
                    // One supplier's failure must never prevent the notices to the others.
                    else if (template.trigger_type === 'supplier_assignment_delete' && event.cancelled_suppliers?.length > 0) {
                        const eventRecord = await base44.asServiceRole.entities.Event.get(enrichedData.event_id).catch(() => null);
                        if (eventRecord) notificationCache.pendingReminderEvent = Promise.resolve(eventRecord);
                        for (const cancelled of event.cancelled_suppliers) {
                            // Tidying up a past event is not news to a supplier who never confirmed.
                            if (!cancelled.approved && !isUpcomingEvent(eventRecord)) continue;
                            try {
                                // Event-level cancellations queue their own notice before clearing the assignment.
                                const jobs = await findCancellationJobs(base44.asServiceRole.entities, enrichedData.event_id, cancelled.id).catch(() => []);
                                if (hasCancellationNotice(jobs, { id: enrichedData.id, updated_date: oldData?.updated_date })) continue;
                                const supplier = await base44.asServiceRole.entities.Supplier.get(cancelled.id);
                                notificationCache['supplier:' + cancelled.id] = Promise.resolve(supplier);
                                if ((template.allowed_channels || []).includes('whatsapp') && supplier?.whatsapp_enabled !== false &&
                                    !getSupplierWhatsAppTarget(supplier).chatId) throw new Error('Supplier has no valid WhatsApp destination');
                                const specificEvent = { ...event, specific_recipient_id: cancelled.id };
                                await sendNotification(base44, template, enrichedData, specificEvent, entityName, notificationCache);
                                notificationsSent++;
                            } catch (error) {
                                console.error(`[HandleEntityEvents] Cancellation notice not queued for supplier ${cancelled.id}`, error);
                                notificationErrors.push(String(template.type || 'unknown'));
                                await alertCancellationNotQueued(base44, enrichedData, cancelled.id);
                            }
                        }
                    }
                    // Case 3 - Status Change
                    else if (template.trigger_type === 'assignment_status_change' && event.changed_status_supplier_ids?.length > 0) {
                        for (const changeContext of event.changed_status_supplier_ids) {
                            // Re-evaluate template conditions with the supplier-status context exposed at top level
                            // so conditions like { field: 'assignment_status', operator: 'equals', value: 'rejected' } actually work.
                            const contextEnrichedData = {
                                ...enrichedData,
                                assignment_status: changeContext.status,
                                current_supplier_status: changeContext.status,
                                previous_supplier_status: changeContext.old_status,
                                changed_supplier_id: changeContext.id
                            };

                            const perSupplierConditionsMet = await checkConditions(base44, template, contextEnrichedData, oldData, event, triggerType);
                            if (!perSupplierConditionsMet) continue;

                            if (template.type === 'ADMIN_ASSIGNMENT_REJECTED' && !wasDeclinedBySupplier(data, oldData, changeContext.id)) {
                                console.log(`[HandleEntityEvents] Skipping admin rejection alert for supplier ${changeContext.id} - rejection was not made by supplier`);
                                continue;
                            }

                            const specificEvent = { 
                                ...event, 
                                specific_recipient_id: changeContext.id,
                                ...changeContext 
                            };
                            await sendNotification(base44, template, contextEnrichedData, specificEvent, entityName, notificationCache);
                            notificationsSent++;
                        }
                    } 
                    // Case 4 - Broadcast
                    else {
                        await sendNotification(base44, template, enrichedData, event, entityName, notificationCache);
                        notificationsSent++;
                    }
                }
            } catch (e) {
                console.error(`[HandleEntityEvents] Error processing template ${template.name}`, e);
                notificationErrors.push(String(template.type || 'unknown'));
                if (template.type === 'SUPPLIER_NEW_ASSIGNMENT' && assignmentSupplierBeingProcessed && enrichedData?.id) {
                    try {
                        const db=base44.asServiceRole.entities;
                        // A concurrent safeguard may already have enqueued the same
                        // notification. Never report "not queued" in that case.
                        const key=assignmentWhatsAppKey(enrichedData,assignmentSupplierBeingProcessed,template.type);
                        const receipts=await db.WhatsAppOutbox.filter({idempotency_key:key},'-created_date',2);
                        const queued=receipts.some(job=>['queued','retry_wait','sending','accepted'].includes(job.status));
                        if(!queued){
                            const openNotices=await db.InAppNotification.filter({
                                related_event_service_id:enrichedData.id,
                                template_type:'WHATSAPP_QUEUE_ERROR',
                                is_resolved:false
                            },'-created_date',1);
                            if(!openNotices.length){
                                const owners=await db.User.filter({email:'natib8000@gmail.com'},'-created_date',1);
                                if(owners[0]?.id){
                                    await db.InAppNotification.create({
                                        user_id:owners[0].id,user_email:owners[0].email,
                                        title:'תקלה ביצירת הודעת שיבוץ WhatsApp',
                                        message:'יצירת הודעת שיבוץ נכשלה. בדוק את התור ואת האירוע. לא מבוצעת שליחה חוזרת אוטומטית.',
                                        related_event_id:enrichedData.event_id||'',
                                        related_event_service_id:enrichedData.id,
                                        related_supplier_id:assignmentSupplierBeingProcessed,
                                        template_type:'WHATSAPP_QUEUE_ERROR',is_read:false,
                                        is_resolved:false,whatsapp_sent:false
                                    });
                                }
                            }
                        }
                    }catch(logError){console.error('[HandleEntityEvents] Could not verify assignment queue receipt');}
                }
            }
        }

        return Response.json({ success: notificationErrors.length===0 && reminderScheduleErrors===0,
          notifications_sent: notificationsSent,failed_templates:notificationErrors,
          reminder_schedule_errors:reminderScheduleErrors });

    } catch (error) {
        console.error('[HandleEntityEvents] Fatal Error:', error);
        return Response.json({ error: error.message }, { status: 500 });
    }
});


// The manager must know when a cancelled supplier was not told.
async function alertCancellationNotQueued(base44, eventService, supplierId) {
    try {
        const db = base44.asServiceRole.entities;
        const open = await db.InAppNotification.filter({ related_event_service_id: eventService.id,
            related_supplier_id: supplierId, template_type: 'WHATSAPP_QUEUE_ERROR', is_resolved: false }, '-created_date', 1);
        if (open.length) return;
        const owners = await db.User.filter({ email: 'natib8000@gmail.com' }, '-created_date', 1);
        if (!owners[0]?.id) return;
        await db.InAppNotification.create({
            user_id: owners[0].id, user_email: owners[0].email,
            title: 'הודעת ביטול לא נשלחה לספק',
            message: 'השיבוץ בוטל, אבל הודעת הביטול לספק לא נכנסה לתור. יש לעדכן את הספק ישירות ולבדוק את מספר ה־WhatsApp שלו.',
            related_event_id: eventService.event_id || '', related_event_service_id: eventService.id,
            related_supplier_id: supplierId, template_type: 'WHATSAPP_QUEUE_ERROR',
            is_read: false, is_resolved: false, whatsapp_sent: false
        });
    } catch { console.error('[HandleEntityEvents] Could not record the missing cancellation notice'); }
}

async function scheduleSupplierPendingReminder(base44, eventServiceData, supplierId, batchCache=null) {
    if (!eventServiceData?.id || !eventServiceData?.event_id || !supplierId) return false;

    const existing = await base44.asServiceRole.entities.PendingPushNotification.filter({
        related_event_service_id: eventServiceData.id,
        related_supplier_id: supplierId,
        template_type: 'SUPPLIER_PENDING_REMINDER',
        is_sent: false
    });
    if (existing.length > 0) return false;

    // Cache data shared by all suppliers in one EventService notification run.
    // Supplier-specific records, pending checks and resulting notifications
    // are still isolated per supplier.
    const cache=batchCache||{};
    const shared=(name,load)=>cache[name]||(cache[name]=load());
    const templates = await shared('pendingReminderTemplate',()=>
        base44.asServiceRole.entities.NotificationTemplate.filter({
            type:'SUPPLIER_PENDING_REMINDER',is_active:true
        }));
    const template = templates[0];
    if (!template) return false;

    const allowedChannels = template.allowed_channels || ['push'];
    // WhatsApp-only reminder templates do not require loading every system
    // user on every supplier assignment. This was an avoidable hot-path scan.
    const [eventObj, supplierObj, serviceObj, allUsers] = await Promise.all([
        shared('pendingReminderEvent',()=>base44.asServiceRole.entities.Event.get(eventServiceData.event_id)),
        shared('supplier:'+supplierId,()=>base44.asServiceRole.entities.Supplier.get(supplierId)),
        eventServiceData.service_id
          ? shared('serviceCatalog:'+eventServiceData.service_id,()=>base44.asServiceRole.entities.Service.get(eventServiceData.service_id).catch(()=>null))
          : Promise.resolve(null),
        allowedChannels.includes('push')
          ? shared('pendingReminderUsers',()=>base44.asServiceRole.entities.User.list())
          : Promise.resolve([])
    ]);

    if (!eventObj || !supplierObj) return false;

    const supplierUser = allUsers.find(u =>
        (u.email && Array.isArray(supplierObj.contact_emails) && supplierObj.contact_emails.includes(u.email)) ||
        (u.phone && supplierObj.phone && u.phone === supplierObj.phone)
    );

    const timingValue = template.timing_value || template.reminder_interval_value || 24;
    const timingUnit = template.timing_unit || template.reminder_interval_unit || 'hours';
    const scheduledFor = new Date();
    applyTimingOffset(scheduledFor, timingUnit, timingValue);
    // A 24-hour response reminder after the event starts is worse than no
    // reminder. The immediate assignment notice still goes through normally.
    // Never alter the event-day reminder system through this rule.
    if(!shouldScheduleAssignmentReplyReminder(eventObj,eventServiceData,scheduledFor))return false;

    const targetUserId = supplierUser?.id || `virtual_supplier_${supplierId}`;
    const targetEmail = supplierUser?.email || supplierObj.contact_emails?.[0] || '';
    const serviceName = serviceObj?.service_name || '';

    const title = replaceVariables(template.title_template || '', eventObj, supplierObj, eventServiceData, supplierUser, serviceName, '');
    const message = replaceVariables(template.body_template || '', eventObj, supplierObj, eventServiceData, supplierUser, serviceName, '');
    const waMessage = replaceVariables(template.whatsapp_body_template || template.body_template || '', eventObj, supplierObj, eventServiceData, supplierUser, serviceName, '');
    const link = buildDeepLink(template.deep_link_base, template.deep_link_params_map, { event_id: eventObj.id });
    const waTarget = getSupplierWhatsAppTarget(supplierObj);
    const waData = (allowedChannels.includes('whatsapp') && supplierObj.whatsapp_enabled !== false && waTarget.chatId)
        ? JSON.stringify({ send_whatsapp: true, whatsapp_message: waMessage, phone: supplierObj.phone || '', chat_id: waTarget.chatId })
        : JSON.stringify({});

    await base44.asServiceRole.entities.PendingPushNotification.create({
        user_id: targetUserId,
        user_email: targetEmail,
        title,
        message,
        link: link || '',
        scheduled_for: scheduledFor.toISOString(),
        template_type: 'SUPPLIER_PENDING_REMINDER',
        is_sent: false,
        condition_type: 'supplier_still_pending',
        related_event_id: eventObj.id,
        related_event_service_id: eventServiceData.id,
        related_supplier_id: supplierId,
        data: waData
    });

    return true;
}

function wasDeclinedBySupplier(eventServiceData, previousData, supplierId) {
    // Historical supplier declines survive reassignments. An admin may later
    // reject that same supplier, so the old flag alone proves nothing.
    // Only the new appearance of a supplier-originated decline is admitted.
    if (!previousData) return false;
    const read = data => {
        try {
            const raw = data?.declined_suppliers || data?.declinedsuppliers || '[]';
            const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
            return Array.isArray(parsed) ? parsed : [];
        } catch { return []; }
    };
    const active = record => record?.supplier_id === supplierId &&
        record?.declined_by_supplier === true;
    return read(eventServiceData).some(active) && !read(previousData).some(active);
}

function applyTimingOffset(date, unit, value) {
    switch (unit) {
        case 'minutes': date.setMinutes(date.getMinutes() + value); break;
        case 'hours': date.setHours(date.getHours() + value); break;
        case 'days': date.setDate(date.getDate() + value); break;
        case 'weeks': date.setDate(date.getDate() + (value * 7)); break;
        case 'months': date.setMonth(date.getMonth() + value); break;
    }
}

function buildDeepLink(basePage, paramsMapJson, data) {
    if (!basePage) return '';
    let url = `/${basePage}`;
    if (paramsMapJson) {
        try {
            const paramsMap = JSON.parse(paramsMapJson);
            const params = new URLSearchParams();
            for (const [key, valueTemplate] of Object.entries(paramsMap)) {
                const value = String(valueTemplate).replace(/\{\{?([\w_]+)\}?}/g, (match, field) => data[field] || '');
                if (value) params.append(key, value);
            }
            const paramString = params.toString();
            if (paramString) url += (url.includes('?')?'&':'?')+paramString;
        } catch (e) {}
    }
    return url;
}

async function checkConditions(base44, template, data, oldData, event, triggerType) {
    const logic = template.condition_logic || template.conditionlogic || 'and';
    
    let allConditions = [];
    const condField = template.condition_field || template.conditionfield;
    const condVal = template.condition_value || template.conditionvalue;
    const condOp = template.condition_operator || template.conditionoperator;

    if (condField && condVal) {
        allConditions.push({ field: condField, operator: condOp || 'equals', value: condVal });
    }
    
    const eventFilter = template.event_filter_condition || template.eventfiltercondition;
    if (eventFilter) {
        try {
            const parsed = JSON.parse(eventFilter);
            if (Array.isArray(parsed)) {
                allConditions = [...allConditions, ...parsed];
            }
        } catch (e) {}
    }
    
    if (allConditions.length === 0) return true;

    // Evaluate
    for (const cond of allConditions) {
        let met = false;
        
        if (cond.operator === 'changed') {
            if (triggerType === 'entity_create') {
                met = true;
            } else if (triggerType === 'entity_update' && oldData) {
                const newVal = data[cond.field];
                const oldVal = oldData[cond.field];
                met = newVal != oldVal && JSON.stringify(newVal) !== JSON.stringify(oldVal);
            }
        } else {
            met = await checkSingleCondition(data, cond);
        }

        if (logic === 'and' && !met) return false;
        if (logic === 'or' && met) return true;
    }
    
    return logic === 'and' ? true : false;
}

async function checkSingleCondition(entityData, condition) {
    let val = entityData[condition.field];
    const reqVal = condition.value;
    const op = condition.operator || 'equals';

    switch (op) {
        case 'equals': return String(val) == String(reqVal);
        case 'not_equals': 
        case 'notequals': return String(val) != String(reqVal);
        case 'greater_than':
        case 'greaterthan': return parseFloat(val) > parseFloat(reqVal);
        case 'less_than':
        case 'lessthan': return parseFloat(val) < parseFloat(reqVal);
        case 'contains': return String(val).includes(reqVal);
        case 'is_empty':
        case 'isempty': return !val || (Array.isArray(val) && val.length === 0);
        case 'is_not_empty':
        case 'isnotempty': return !!val && !(Array.isArray(val) && val.length === 0);
        default: return false;
    }
}

async function sendNotification(base44, template, entityData, event, entityName, batchCache=null) {
    let relatedEventId;
    let relatedSupplierId;
    let relatedServiceId;
    let eventObj = null;
    let supplierObj = null;
    let serviceObj = null;

    // Resolve IDs based on Entity Type
    if (entityName === 'Event') {
        relatedEventId = entityData.id;
        eventObj = entityData;
    } else if (entityName === 'EventService') {
        relatedEventId = entityData.event_id || entityData.eventid;
        relatedServiceId = entityData.id;
        serviceObj = entityData;
    } else if (entityName === 'Supplier') {
        relatedSupplierId = entityData.id;
        supplierObj = entityData;
    }

    // The reminder path may already have loaded this same event. Reuse its
    // promise instead of fetching once for every new supplier.
    if(!eventObj && relatedEventId && entityData?.event_id===relatedEventId && batchCache?.pendingReminderEvent){
        try{eventObj=await batchCache.pendingReminderEvent;}catch{}
    }
    // Fetch Missing Event with Error Handling
    if (!eventObj && relatedEventId) {
        try {
            const evs = await base44.asServiceRole.entities.Event.filter({ id: relatedEventId });
            eventObj = evs[0];
        } catch (e) {
            console.error(`[HandleEntityEvents] Failed to fetch event ${relatedEventId}: ${e.message}`);
        }
    }

    // Fetch Missing Service
    if (!serviceObj && relatedServiceId) {
        try { 
            const srvs = await base44.asServiceRole.entities.EventService.filter({ id: relatedServiceId });
            serviceObj = srvs[0];
        } catch(e){}
    }

    // Resolve Supplier from data if not main entity
    if (!relatedSupplierId && entityData.supplier_ids) {
        try { 
            const ids = typeof entityData.supplier_ids === 'string' ? JSON.parse(entityData.supplier_ids) : entityData.supplier_ids;
            if (Array.isArray(ids) && ids.length > 0) relatedSupplierId = ids[0];
        } catch(e){}
    }

    // Determine Channels
    const allowedChannels = template.allowed_channels || template.allowedchannels || ['push'];
    const sendPush = allowedChannels.includes('push');
    const sendWhatsApp = allowedChannels.includes('whatsapp');

    // Determine Audience
    const audiences = template.target_audiences || template.targetaudiences || [];
    
    // console.log(`[HandleEntityEvents] Sending notification. Channels: ${allowedChannels.join(',')}, Audiences: ${audiences.join(',')}`);

    // --- 1. Supplier Audience ---
    if (audiences.includes('supplier')) {
        let suppliersToSend = [];
        
        if (event.specific_recipient_id) {
            suppliersToSend.push(event.specific_recipient_id);
        } 
        else if (relatedSupplierId) {
            suppliersToSend.push(relatedSupplierId);
        } 
        else if (eventObj && entityName === 'Event') {
            // Broadcast to all suppliers of the event
            try {
                const services = await base44.asServiceRole.entities.EventService.filter({ event_id: eventObj.id });
                for (const s of services) {
                    let ids = [];
                    const sIds = s.supplier_ids || s.supplierids;
                    if (sIds) {
                        try { ids = typeof sIds === 'string' ? JSON.parse(sIds) : sIds; } catch(e){}
                        if (Array.isArray(ids)) suppliersToSend.push(...ids);
                    }
                }
            } catch(e) {}
        }
        
        suppliersToSend = [...new Set(suppliersToSend)];
        // console.log(`[HandleEntityEvents] Targeted Suppliers: ${suppliersToSend.join(',')}`);

        for (const supId of suppliersToSend) {
            let currentSupplierObj = (supplierObj && supplierObj.id === supId) ? supplierObj : null;
            if (!currentSupplierObj) {
                try { currentSupplierObj = batchCache?.['supplier:'+supId]
                    ? await batchCache['supplier:'+supId]
                    : await base44.asServiceRole.entities.Supplier.get(supId); } catch(e) {
                    console.error(`[HandleEntityEvents] Failed to fetch supplier ${supId}`);
                    continue;
                }
            }
            if (!currentSupplierObj) continue;

            // Resolve Service Context for this supplier if missing
            let currentServiceObj = serviceObj;
            if (!currentServiceObj && eventObj) {
                 try {
                     const services = await base44.asServiceRole.entities.EventService.filter({ event_id: eventObj.id });
                     currentServiceObj = services.find(s => {
                         const sIds = s.supplier_ids || s.supplierids;
                         if (!sIds) return false;
                         const ids = typeof sIds === 'string' ? JSON.parse(sIds) : sIds;
                         return Array.isArray(ids) && ids.includes(supId);
                     });
                 } catch(e) {}
            }

            // WhatsApp
            if (sendWhatsApp) {
                // Default to true if missing/null
                const isEnabled = currentSupplierObj.whatsapp_enabled !== false;
                const whatsappTarget = getSupplierWhatsAppTarget(currentSupplierObj);
                if (isEnabled && whatsappTarget.chatId) {
                    await triggerWhatsApp(base44, template, currentSupplierObj.phone, eventObj, currentSupplierObj, currentServiceObj, null, true, batchCache,
                      {entityName,origin:entityData,specificSupplierId:event.specific_recipient_id||supId});
                }
            }

            // Push
            if (sendPush) {
                const emails = currentSupplierObj.contact_emails || currentSupplierObj.contactemails;
                if (emails && Array.isArray(emails)) {
                    for (const email of emails) {
                        if (!email) continue;
                        const users = await base44.asServiceRole.entities.User.filter({ email: email });
                        for (const user of users) {
                            await triggerInApp(base44, template, user, eventObj, currentSupplierObj, currentServiceObj);
                        }
                    }
                }
            }
        }
    }

    // --- 2. Client Audience ---
    if (audiences.includes('client') && eventObj && getClientContacts(eventObj)) {
        const parents = typeof getClientContacts(eventObj) === 'string' ? JSON.parse(getClientContacts(eventObj)) : getClientContacts(eventObj);
        if (Array.isArray(parents)) {
            for (const p of parents) {
                if (sendWhatsApp && p.phone) {
                     await triggerWhatsApp(base44, template, p.phone, eventObj, null, null, p, false, batchCache,
                       {entityName,origin:entityData,specificSupplierId:event.specific_recipient_id||''});
                }
                if (sendPush && p.email) {
                    const users = await base44.asServiceRole.entities.User.filter({ email: p.email });
                    for (const user of users) {
                        await triggerInApp(base44, template, user, eventObj, null, null);
                    }
                }
            }
        }
    }

    // --- 3. Admin Audience ---
    if (audiences.includes('admin') || audiences.includes('system_creator')) {
        // For assignment-status events the admin needs to know WHICH supplier triggered the event.
        // Resolve supplier + service objects so {{supplier_name}}/{{service_name}} actually render.
        let adminSupplierObj = supplierObj;
        let adminServiceObj = serviceObj;
        if (event.specific_recipient_id && !adminSupplierObj) {
            try { adminSupplierObj = await base44.asServiceRole.entities.Supplier.get(event.specific_recipient_id); } catch (e) {}
        }
        if (!adminServiceObj && entityName === 'EventService') {
            adminServiceObj = entityData;
        }

        let admins = await base44.asServiceRole.entities.User.filter({ role: 'admin' });

        // סינון מנהלים לפי admin_recipient_ids של התבנית (אם הוגדר ולא ריק)
        const targetedAdminIds = template.admin_recipient_ids || template.adminrecipientids;
        if (Array.isArray(targetedAdminIds) && targetedAdminIds.length > 0) {
            admins = admins.filter(a => targetedAdminIds.includes(a.id));
            console.log(`[HandleEntityEvents] Filtered admins to ${admins.length} specific recipients per template setting`);
        }

        // Dedupe WhatsApp by normalized phone to avoid duplicate messages for admins sharing a phone.
        const sentWhatsAppPhones = new Set();
        for (const admin of admins) {
            if (audiences.includes('system_creator') && !audiences.includes('admin')) {
                if (admin.email !== 'natib8000@gmail.com') continue;
            }
            if (sendWhatsApp && admin.phone) {
                const normalizedPhone = String(admin.phone).replace(/[^0-9]/g, '');
                if (normalizedPhone && !sentWhatsAppPhones.has(normalizedPhone)) {
                    sentWhatsAppPhones.add(normalizedPhone);
                    await triggerWhatsApp(base44, template, admin.phone, eventObj, adminSupplierObj, adminServiceObj, admin, false, batchCache,
                      {entityName,origin:entityData,specificSupplierId:event.specific_recipient_id||''});
                }
            }
            if (sendPush) {
                await triggerInApp(base44, template, admin, eventObj, adminSupplierObj, adminServiceObj);
            }
        }
    }
}

function normalizePhoneChatId(phone) {
    return toChatId(phone);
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

function getPhoneWhatsAppTarget(phone) {
    return { chatId: normalizePhoneChatId(phone), phone, label: phone || '' };
}

function getSupplierWhatsAppTarget(supplierObj, fallbackPhone = null) {
    const preferredChannel = supplierObj?.preferred_channel || supplierObj?.preferredchannel || 'phone';
    const groupChatId = normalizeGroupChatId(supplierObj?.whatsapp_group_url || supplierObj?.whatsappgroupurl);
    if (preferredChannel === 'group' && groupChatId) {
        return { chatId: groupChatId, phone: fallbackPhone || supplierObj?.phone || '', label: groupChatId };
    }
    return getPhoneWhatsAppTarget(fallbackPhone || supplierObj?.phone);
}

async function triggerWhatsApp(base44, template, phone, eventObj, supplierObj, serviceObj, userObj, useSupplierTarget = false, batchCache=null, origin=null) {
    const whatsappTarget = useSupplierTarget && supplierObj ? getSupplierWhatsAppTarget(supplierObj, phone) : getPhoneWhatsAppTarget(phone);
    if (!whatsappTarget.chatId) return;
    
    // Resolve real Service name from Service entity (serviceObj is EventService, not Service)
    let resolvedServiceName = '';
    let supplierNote = '';
    if (serviceObj) {
        const svcId = serviceObj.service_id || serviceObj.serviceid;
        if (svcId) {
            try {
                const key='serviceCatalog:'+svcId;
                const svc=batchCache
                  ? await (batchCache[key]||(batchCache[key]=base44.asServiceRole.entities.Service.get(svcId)))
                  : await base44.asServiceRole.entities.Service.get(svcId);
                if (svc) resolvedServiceName = svc.service_name || '';
            } catch (e) {
                console.warn(`[triggerWhatsApp] Failed to fetch Service ${svcId}`);
            }
        }
        // Extract supplier-specific note from EventService.supplier_notes
        if (supplierObj && serviceObj.supplier_notes) {
            try {
                const notes = typeof serviceObj.supplier_notes === 'string' ? JSON.parse(serviceObj.supplier_notes) : serviceObj.supplier_notes;
                if (notes && typeof notes === 'object') {
                    supplierNote = notes[supplierObj.id] || '';
                }
            } catch (e) {}
        }
    }
    
    let message = template.whatsapp_body_template || template.body_template || template.body || '';
    message = replaceVariables(message, eventObj, supplierObj, serviceObj, userObj, resolvedServiceName, supplierNote);
    
    // Clean up empty supplier_note placeholders: remove lines with only ~~ or empty tildes
    message = message.replace(/~\s*~/g, '').replace(/\n\s*\n\s*\n/g, '\n\n').trim();
    if(template.type==='SUPPLIER_NEW_ASSIGNMENT'){
      message=cleanMissingAssignmentTime(message,Boolean(serviceObj?.supplier_arrival_time||eventObj?.event_time));
    }
    
    // One assignment enqueue path in both normal and quiet hours. Previously
    // the entity trigger scheduled a PendingPushNotification during quiet
    // hours, while the on-save safeguard used WhatsAppOutbox with a DIFFERENT
    // dedupe key. That could produce two messages for one assignment.
    if(template.type==='SUPPLIER_NEW_ASSIGNMENT' && serviceObj?.id && supplierObj?.id){
        const delay=resolveNotificationDelay(supplierObj);
        const control=await readWhatsAppQueueControl(base44);
        const selected=control.interactive_assignment_production_enabled===true
          ?await resolveWhatsAppProvider(base44):'disabled';
        const target=productionAssignmentPrivateTarget(supplierObj,
          whatsappTarget.chatId,control,selected,toChatId);
        const receipt=await sendWhatsAppToChat(target.chatId,message,base44,
            assignmentWhatsAppContext(serviceObj,supplierObj.id,template.type,delay));
        if(!isWhatsAppEnqueueConfirmed(receipt)){
            throw new Error('Assignment WhatsApp outbox is not in a sendable state');
        }
        console.log('[HandleEntityEvents] Assignment WhatsApp outbox receipt state:',receipt.status||'queued');
        return;
    }

    // Non-assignment notifications no longer create an independently timed
    // PendingPushNotification. The canonical Outbox carries both the business
    // identity and its availability time, even when the trigger is replayed.
    // An enqueue failure propagates to the existing template-error mechanism.
    const ctx=await entityTriggerWhatsAppContext({
      entityName:origin?.entityName||'',
      origin:origin?.origin||null,
      template,recipientChatId:whatsappTarget.chatId,
      specificSupplierId:origin?.specificSupplierId||supplierObj?.id||'',
      eventServiceId:serviceObj?.id||'',
      eventId:eventObj?.id||'',
      sourceType:template?.category||'notification'
    });
    // Only the notice to the supplier; admin copies go to another chat.
    if(useSupplierTarget&&template.type==='CANCEL_SUPPLIER'&&serviceObj?.id)
      ctx.quoteServiceIds=[serviceObj.id];
    const receipt=await sendWhatsAppToChat(whatsappTarget.chatId,message,base44,ctx);
    if(!isWhatsAppEnqueueConfirmed(receipt)){
      throw new Error('Automatic WhatsApp Outbox not confirmed: '+String(receipt?.status||'unverified'));
    }
    console.log('[HandleEntityEvents] Automatic WhatsApp receipt:',receipt.status||'queued');
}

async function triggerInApp(base44, template, user, eventObj, supplierObj, serviceObj) {
    if (!user || !user.id) return;

    // Resolve real Service name from Service entity (serviceObj is EventService, not Service)
    let resolvedServiceName = '';
    let supplierNote = '';
    if (serviceObj) {
        const svcId = serviceObj.service_id || serviceObj.serviceid;
        if (svcId) {
            try {
                const svc = await base44.asServiceRole.entities.Service.get(svcId);
                if (svc) resolvedServiceName = svc.service_name || '';
            } catch (e) {}
        }
        if (supplierObj && serviceObj.supplier_notes) {
            try {
                const notes = typeof serviceObj.supplier_notes === 'string' ? JSON.parse(serviceObj.supplier_notes) : serviceObj.supplier_notes;
                if (notes && typeof notes === 'object') {
                    supplierNote = notes[supplierObj.id] || '';
                }
            } catch (e) {}
        }
    }

    let title = template.title_template || template.title || '';
    let message = template.body_template || template.body || '';
    
    title = replaceVariables(title, eventObj, supplierObj, serviceObj, user, resolvedServiceName, supplierNote);
    message = replaceVariables(message, eventObj, supplierObj, serviceObj, user, resolvedServiceName, supplierNote);

    try {
         await createNotificationCore(base44, {
            target_user_id: user.id,
            target_user_email: user.email,
            title, 
            message, 
            template_type: template.type,
            related_event_id: eventObj ? eventObj.id : undefined,
            related_supplier_id: supplierObj ? supplierObj.id : undefined,
            related_event_service_id: serviceObj ? serviceObj.id : undefined,
            send_push: true
        });
    } catch (e) {
        console.error('InApp Trigger failed', e);
    }
}

function replaceVariables(text, eventObj, supplierObj, serviceObj, userObj, resolvedServiceName, supplierNote) {
    if (!text) return '';
    
    // Helper to safe access properties
    const getVal = (obj, keys) => {
        if (!obj) return '';
        for (const key of keys) {
            if (obj[key] !== undefined && obj[key] !== null) return obj[key];
        }
        return '';
    };

    // פורמט תאריך dd/mm/yyyy עם LRM (\u200E) להבטחת תצוגה LTR בהקשר RTL
    const fmtDate = (raw) => {
        if (!raw) return '';
        const d = new Date(raw);
        if (isNaN(d.getTime())) return raw;
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const yyyy = d.getFullYear();
        return `\u200E${dd}/${mm}/${yyyy}`;
    };
    const eventDateRaw = getVal(eventObj, ['event_date', 'eventdate']);

    // שעה אפקטיבית לספקים: אם יש שעת התייצבות ספציפית ב-EventService - משתמשים בה.
    // אחרת - שעת האירוע הרגילה.
    const supplierArrivalTime = serviceObj && supplierObj
        ? getVal(serviceObj, ['supplier_arrival_time', 'supplierarrivaltime'])
        : '';
    const arrivalTrimmed = typeof supplierArrivalTime === 'string' ? supplierArrivalTime.trim() : '';
    const baseEventTime = getVal(eventObj, ['event_time', 'eventtime']);
    const effectiveEventTime = arrivalTrimmed || baseEventTime;

    const vars = {
        'event_name': getVal(eventObj, ['event_name', 'eventname']),
        'eventname': getVal(eventObj, ['event_name', 'eventname']),
        'event_date': fmtDate(eventDateRaw),
        'eventdate': fmtDate(eventDateRaw),
        'event_time': effectiveEventTime,
        'eventtime': effectiveEventTime,
        'event_location': supplierObj ? supplierEventLocation(eventObj, serviceObj) : getVal(eventObj, ['location']),
        'eventlocation': supplierObj ? supplierEventLocation(eventObj, serviceObj) : getVal(eventObj, ['location']),
        'event_type': getVal(eventObj, ['event_type', 'eventtype']),
        'guest_count': getVal(eventObj, ['guest_count', 'guestcount']),
        'city': getVal(eventObj, ['city']),
        'family_name': getVal(eventObj, ['family_name', 'familyname']) || getVal(eventObj, ['event_name', 'eventname']),
        'familyname': getVal(eventObj, ['family_name', 'familyname']) || getVal(eventObj, ['event_name', 'eventname']),
        'child_name': getVal(eventObj, ['child_name', 'childname']),
        'event_id': getVal(eventObj, ['id']),
        'event_contacts': formatEventContacts(eventObj),
        'supplier_name': getVal(supplierObj, ['contact_person']) || getVal(supplierObj, ['supplier_name', 'suppliername']),
        'suppliername': getVal(supplierObj, ['contact_person']) || getVal(supplierObj, ['supplier_name', 'suppliername']),
        'supplier_phone': getVal(supplierObj, ['phone']),
        'service_name': resolvedServiceName || getVal(serviceObj, ['service_name', 'servicename']) || getVal(eventObj, ['service_name', 'serviceName']),
        'servicename': resolvedServiceName || getVal(serviceObj, ['service_name', 'servicename']),
        'supplier_note': supplierNote ? `📝 הערה עבורך: ${supplierNote}` : '',
        'total_price': getVal(eventObj, ['total_price', 'totalprice', 'total_override', 'totaloverride', 'all_inclusive_price', 'allinclusiveprice']),
        'balance': getVal(eventObj, ['balance']),
        'user_name': getVal(userObj, ['full_name', 'fullname', 'name']),
        'username': getVal(userObj, ['full_name', 'fullname', 'name'])
    };

    // Client Name/Phone Logic
    if (eventObj && getEventContacts(eventObj)) {
        const parents = typeof getEventContacts(eventObj) === 'string' ? JSON.parse(getEventContacts(eventObj)) : getEventContacts(eventObj);
        if (Array.isArray(parents) && parents.length > 0) {
            vars['client_name'] = parents[0].name;
            vars['clientname'] = parents[0].name;
            vars['client_phone'] = parents[0].phone;
        }
    }
    // Fallback to user obj if parents not found
    if (!vars['client_name']) vars['client_name'] = vars['user_name'];

    // Improved Regex Replacement to handle {{key}} and {key}
    return text.replace(/\{\{?([\w_]+)\}?}/g, (match, key) => {
        // key is the captured group inside {{...}} or {...}
        return vars[key] !== undefined ? vars[key] : match;
    });
}
