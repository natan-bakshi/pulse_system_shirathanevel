import { ownServiceLocation, supplierEventLocation } from '../../shared/supplierLocation.ts';
import { getClientContacts } from '../../shared/eventFields.js';
import { recalculateEventStatus } from '../../shared/eventReadiness.ts';
import {withLegacySupplierReplyRevisions} from '../../shared/legacySupplierReplyRevisions.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.46';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { formatEventContacts } from '../../shared/eventContacts.ts';
import { getEventDisplayName } from '../../shared/eventName.ts';
import { createNotificationCore } from '../../shared/notificationCore.ts';
import { enqueueAssignmentTransitionWhatsApp } from '../../shared/assignmentTransitionWhatsApp.ts';
import { arrivalFingerprint,planEventChangeReconfirmation,closeSupersededAssignmentIntents } from '../../shared/eventChangeReconfirmation.ts';

/**
 * Handles a change to supplier_arrival_time or supplier_location on a specific EventService.
 * Called by the admin AFTER they updated the field, to choose what to do with the assigned suppliers.
 *
 * Modes (sent in payload.mode):
 *  - 'notify'  -> send the supplier_assignment_update template ONLY to suppliers of this service
 *  - 'cancel'  -> remove all suppliers from this service and send them a cancellation notification
 *  - 'nothing' -> do nothing (no notifications, no cancellations). Only used to keep the API symmetrical.
 *
 * Note: This function operates on a single EventService (not the whole event). It uses the
 * 'event_critical_update' template for notifications (same one used after a date change),
 * and 'supplier_assignment_delete' for cancellations.
 */
Deno.serve(async (req) => {
    try {
        const base44 = withRateLimitRetry(createClientFromRequest(req));

        const user = await base44.auth.me();
        if (!user || user.role !== 'admin') {
            return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
        }

        const payload = await req.json();
        const { event_service_id, mode } = payload;

        if (!event_service_id) {
            return Response.json({ error: 'event_service_id is required' }, { status: 400 });
        }
        if (!mode || !['notify', 'cancel', 'nothing'].includes(mode)) {
            return Response.json({ error: 'mode must be one of: notify, cancel, nothing' }, { status: 400 });
        }

        // 'nothing' is a no-op (we just acknowledge)
        if (mode === 'nothing') {
            return Response.json({ success: true, mode: 'nothing' });
        }

        const eventService = await base44.asServiceRole.entities.EventService.get(event_service_id);
        if (!eventService) {
            return Response.json({ error: 'EventService not found' }, { status: 404 });
        }

        const event = await base44.asServiceRole.entities.Event.get(eventService.event_id);
        if (!event) {
            return Response.json({ error: 'Event not found' }, { status: 404 });
        }

        // Resolve service name (for {{service_name}})
        let resolvedServiceName = '';
        if (eventService.service_id) {
            try {
                const svc = await base44.asServiceRole.entities.Service.get(eventService.service_id);
                if (svc) resolvedServiceName = svc.service_name || '';
            } catch (e) {}
        }

        // Parse supplier ids on this service
        let supplierIds = [];
        try {
            supplierIds = typeof eventService.supplier_ids === 'string'
                ? JSON.parse(eventService.supplier_ids || '[]')
                : (Array.isArray(eventService.supplier_ids) ? eventService.supplier_ids : []);
        } catch (e) { supplierIds = []; }

        if (!Array.isArray(supplierIds) || supplierIds.length === 0) {
            return Response.json({ success: true, notifications_sent: 0, reason: 'no suppliers on this service' });
        }

        // Parse supplier notes
        let supplierNotes = {};
        try {
            supplierNotes = typeof eventService.supplier_notes === 'string'
                ? JSON.parse(eventService.supplier_notes || '{}')
                : (eventService.supplier_notes || {});
        } catch (e) { supplierNotes = {}; }

        let notificationsSent = 0;
        let whatsappEnqueueFailures = 0;
        let notificationFailures = 0;
        let confirmedWhatsApp = 0;

        if (mode === 'notify') {
            // Use 'event_critical_update' template (same as the one used after event date/time change)
            const templates = await base44.asServiceRole.entities.NotificationTemplate.filter({
                is_active: true,
                trigger_type: 'event_critical_update'
            });

            // Reset statuses to pending for these suppliers (they need to re-confirm with the new arrival time)
            let supplierStatuses = {};
            try {
                supplierStatuses = typeof eventService.supplier_statuses === 'string'
                    ? JSON.parse(eventService.supplier_statuses || '{}')
                    : (eventService.supplier_statuses || {});
            } catch (e) { supplierStatuses = {}; }

            for (const supId of supplierIds) {
                supplierStatuses[supId] = 'pending';
            }
            // Only the explicit 'notify' dialog choice marks a reconfirmation.
            // Keep this metadata in the same update as the status reset.
            const reconfirm = planEventChangeReconfirmation(eventService, {
                kind: 'arrival_notify', supplierIds,
                fingerprint: arrivalFingerprint(eventService, event)
            });
            await base44.asServiceRole.entities.EventService.update(event_service_id,
                withLegacySupplierReplyRevisions(eventService,{
                    supplier_statuses: JSON.stringify(supplierStatuses),
                    supplier_reconfirmation_context: reconfirm.value,
                    ...closeSupersededAssignmentIntents(eventService,supplierIds)
                }));
            await recalculateEventStatus(base44.asServiceRole, eventService.event_id);

            for (const template of templates) {
                const audiences = template.target_audiences || [];
                if (!audiences.includes('supplier')) continue;

                for (const supId of supplierIds) {
                    try {
                        const supplier = await base44.asServiceRole.entities.Supplier.get(supId);
                        if (!supplier) continue;

                        const supplierNote = supplierNotes[supId] || '';

                        const allowedChannels = template.allowed_channels || ['push'];
                        const sendPush = allowedChannels.includes('push');
                        const sendWhatsApp = allowedChannels.includes('whatsapp');

                        let title = template.title_template || '';
                        let message = template.body_template || '';
                        let waMessage = template.whatsapp_body_template || message;

                        title = replaceVariables(title, event, supplier, eventService, null, resolvedServiceName, supplierNote);
                        message = replaceVariables(message, event, supplier, eventService, null, resolvedServiceName, supplierNote);
                        waMessage = replaceVariables(waMessage, event, supplier, eventService, null, resolvedServiceName, supplierNote);

                        waMessage = waMessage.replace(/~\s*~/g, '').replace(/\n\s*\n\s*\n/g, '\n\n').trim();

                        if (sendWhatsApp && supplier.whatsapp_enabled !== false && supplier.phone) {
                            await sendWhatsAppNotification(base44,supplier.phone,waMessage,{
                                kind:mode==='cancel'?'arrival_cancel':'arrival_notify',
                                eventId:event.id,eventServiceId:eventService.id,supplierId:supId,
                                templateId:template.id||template.type,
                                eventDate:event.event_date,eventTime:event.event_time,
                                supplierArrivalTime:eventService.supplier_arrival_time||'',
                                supplierLocation:ownServiceLocation(eventService),
                                revision:reconfirm.revision
                            });
                            confirmedWhatsApp++;
                        }

                        if (sendPush) {
                            const emails = supplier.contact_emails || [];
                            if (Array.isArray(emails)) {
                                for (const email of emails) {
                                    if (!email) continue;
                                    const users = await base44.asServiceRole.entities.User.filter({ email });
                                    for (const u of users) {
                                        try {
                                            await createNotificationCore(base44, {
                                                target_user_id: u.id,
                                                target_user_email: u.email,
                                                title,
                                                message,
                                                template_type: template.type,
                                                related_event_id: event.id,
                                                related_supplier_id: supplier.id,
                                                related_event_service_id: eventService.id,
                                                send_push: true
                                            });
                                        } catch (e) {
                                            console.error('createNotification failed', e);
                                        }
                                    }
                                }
                            }
                        }

                        notificationsSent++;
                    } catch (e) {
                        notificationFailures++;
                        if(e?.whatsappEnqueueError===true)whatsappEnqueueFailures++;
                        console.error(`[ArrivalChange] Supplier notification not confirmed: ${supId}`, e);
                    }
                }
            }

            if(notificationFailures>0){
                return Response.json({
                    success:false,mode:'notify',recovery_required:true,
                    error:'Some supplier WhatsApp messages were not confirmed in the queue',
                    whatsapp_confirmed:confirmedWhatsApp,whatsapp_failures:whatsappEnqueueFailures,
                    notification_failures:notificationFailures
                },{status:409});
            }
            return Response.json({success:true,mode:'notify',notifications_sent:notificationsSent,
                whatsapp_confirmed:confirmedWhatsApp});
        }

        if (mode === 'cancel') {
            // Send cancellation notifications via 'supplier_assignment_delete' template (CANCEL_SUPPLIER)
            const templates = await base44.asServiceRole.entities.NotificationTemplate.filter({
                is_active: true,
                trigger_type: 'supplier_assignment_delete'
            });

            for (const template of templates) {
                const audiences = template.target_audiences || [];
                if (!audiences.includes('supplier')) continue;

                for (const supId of supplierIds) {
                    try {
                        const supplier = await base44.asServiceRole.entities.Supplier.get(supId);
                        if (!supplier) continue;

                        const supplierNote = supplierNotes[supId] || '';

                        const allowedChannels = template.allowed_channels || ['push'];
                        const sendPush = allowedChannels.includes('push');
                        const sendWhatsApp = allowedChannels.includes('whatsapp');

                        let title = template.title_template || '';
                        let message = template.body_template || '';
                        let waMessage = template.whatsapp_body_template || message;

                        title = replaceVariables(title, event, supplier, eventService, null, resolvedServiceName, supplierNote);
                        message = replaceVariables(message, event, supplier, eventService, null, resolvedServiceName, supplierNote);
                        waMessage = replaceVariables(waMessage, event, supplier, eventService, null, resolvedServiceName, supplierNote);

                        waMessage = waMessage.replace(/~\s*~/g, '').replace(/\n\s*\n\s*\n/g, '\n\n').trim();

                        if (sendWhatsApp && supplier.whatsapp_enabled !== false && supplier.phone) {
                            await sendWhatsAppNotification(base44,supplier.phone,waMessage,{
                                kind:mode==='cancel'?'arrival_cancel':'arrival_notify',
                                eventId:event.id,eventServiceId:eventService.id,supplierId:supId,
                                templateId:template.id||template.type,
                                eventDate:event.event_date,eventTime:event.event_time,
                                supplierArrivalTime:eventService.supplier_arrival_time||'',
                                supplierLocation:ownServiceLocation(eventService)
                            });
                            confirmedWhatsApp++;
                        }

                        if (sendPush) {
                            const emails = supplier.contact_emails || [];
                            if (Array.isArray(emails)) {
                                for (const email of emails) {
                                    if (!email) continue;
                                    const users = await base44.asServiceRole.entities.User.filter({ email });
                                    for (const u of users) {
                                        try {
                                            await createNotificationCore(base44, {
                                                target_user_id: u.id,
                                                target_user_email: u.email,
                                                title,
                                                message,
                                                template_type: template.type,
                                                related_event_id: event.id,
                                                related_supplier_id: supplier.id,
                                                related_event_service_id: eventService.id,
                                                send_push: true
                                            });
                                        } catch (e) {
                                            console.error('createNotification failed', e);
                                        }
                                    }
                                }
                            }
                        }

                        notificationsSent++;
                    } catch (e) {
                        notificationFailures++;
                        if(e?.whatsappEnqueueError===true)whatsappEnqueueFailures++;
                        console.error(`[ArrivalChange] Supplier notification not confirmed: ${supId}`, e);
                    }
                }
            }

            if(notificationFailures>0){
                // Do not remove assigned suppliers if the required cancellation
                // message has not been durably queued. This preserves a safe
                // operator retry path without creating duplicate WhatsApps.
                return Response.json({
                    success:false,mode:'cancel',recovery_required:true,
                    error:'Supplier cancellations were not confirmed in WhatsApp queue; assignments remain unchanged',
                    whatsapp_confirmed:confirmedWhatsApp,whatsapp_failures:whatsappEnqueueFailures,
                    notification_failures:notificationFailures
                },{status:409});
            }

            // Remove all suppliers from this specific service (and their statuses/notes)
            await base44.asServiceRole.entities.EventService.update(event_service_id,
                withLegacySupplierReplyRevisions(eventService,{
                    supplier_ids: JSON.stringify([]),
                    supplier_statuses: JSON.stringify({}),
                    supplier_notes: JSON.stringify({})
                }));
            await recalculateEventStatus(base44.asServiceRole, eventService.event_id);

            return Response.json({ success: true, mode: 'cancel', notifications_sent: notificationsSent,
                whatsapp_confirmed:confirmedWhatsApp });
        }

        return Response.json({ success: true });

    } catch (error) {
        console.error('[handleSupplierArrivalTimeChange] Error:', error);
        return Response.json({ error: error.message }, { status: 500 });
    }
});

async function sendWhatsAppNotification(base44,phone,message,identity){
    try{return await enqueueAssignmentTransitionWhatsApp(base44,phone,message,identity,'arrival_time_change');}
    catch(e){if(e && typeof e==='object')e.whatsappEnqueueError=true;throw e;}
}

function replaceVariables(text, eventObj, supplierObj, serviceObj, userObj, resolvedServiceName, supplierNote) {
    if (!text) return '';
    const getVal = (obj, keys) => {
        if (!obj) return '';
        for (const key of keys) {
            if (obj[key] !== undefined && obj[key] !== null) return obj[key];
        }
        return '';
    };

    const fmtDate = (raw) => {
        if (!raw) return '';
        const d = new Date(raw);
        if (isNaN(d.getTime())) return raw;
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const yyyy = d.getFullYear();
        return `\u200E${dd}/${mm}/${yyyy}`;
    };

    // Effective supplier time: prefer supplier_arrival_time on the EventService, fallback to event time.
    const supplierArrivalTime = serviceObj && supplierObj
        ? getVal(serviceObj, ['supplier_arrival_time', 'supplierarrivaltime'])
        : '';
    const arrivalTrimmed = typeof supplierArrivalTime === 'string' ? supplierArrivalTime.trim() : '';
    const baseEventTime = getVal(eventObj, ['event_time', 'eventtime']);
    const effectiveEventTime = arrivalTrimmed || baseEventTime;

    const eventDateRaw = getVal(eventObj, ['event_date']);

    const vars = {
        'event_name': getEventDisplayName(eventObj),
        'event_date': fmtDate(eventDateRaw),
        'event_time': effectiveEventTime,
        'event_location': supplierObj ? supplierEventLocation(eventObj, serviceObj) : getVal(eventObj, ['location']),
        'event_type': getVal(eventObj, ['event_type']),
        'guest_count': getVal(eventObj, ['guest_count']),
        'city': getVal(eventObj, ['city']),
        'family_name': getEventDisplayName(eventObj),
        'child_name': getVal(eventObj, ['child_name']),
        'event_id': getVal(eventObj, ['id']),
        'event_contacts': formatEventContacts(eventObj),
        'supplier_name': getVal(supplierObj, ['contact_person']) || getVal(supplierObj, ['supplier_name']),
        'supplier_phone': getVal(supplierObj, ['phone']),
        'service_name': resolvedServiceName || getVal(serviceObj, ['service_name']),
        'supplier_note': supplierNote ? `📝 הערה עבורך: ${supplierNote}` : '',
        'user_name': getVal(userObj, ['full_name', 'name'])
    };

    if (eventObj && getClientContacts(eventObj)) {
        try {
            const parents = typeof getClientContacts(eventObj) === 'string' ? JSON.parse(getClientContacts(eventObj)) : getClientContacts(eventObj);
            if (Array.isArray(parents) && parents.length > 0) {
                vars['client_name'] = parents[0].name;
                vars['client_phone'] = parents[0].phone;
            }
        } catch (e) {}
    }

    return text.replace(/\{\{?([\w_]+)\}?}/g, (match, key) => {
        return vars[key] !== undefined ? vars[key] : match;
    });
}
