import { supplierEventLocation } from '../../shared/supplierLocation.ts';
import { getClientContacts } from '../../shared/eventFields.js';
import { recalculateEventStatus } from '../../shared/eventReadiness.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.46';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { formatEventContacts } from '../../shared/eventContacts.ts';
import { createNotificationCore } from '../../shared/notificationCore.ts';
import { enqueueAssignmentTransitionWhatsApp } from '../../shared/assignmentTransitionWhatsApp.ts';
import { planEventChangeReconfirmation,closeSupersededAssignmentIntents } from '../../shared/eventChangeReconfirmation.ts';
import {parseSupplierEventChange,supplierEventAffectedService,eventChangeFingerprint,eventInformationNoticeKey} from '../../shared/supplierEventChange.ts';
import {sendWhatsAppText} from '../../shared/whatsappSend.ts';
import {isWhatsAppEnqueueConfirmed} from '../../shared/whatsappReceipt.ts';
import {withLegacySupplierReplyRevisions} from '../../shared/legacySupplierReplyRevisions.ts';
import {readWhatsAppQueueControl} from '../../shared/whatsappOutbox.ts';
import {resolveWhatsAppProvider} from '../../shared/whatsappProviderConfig.ts';

/**
 * Called when admin confirms to reassign the same suppliers to an event after a date change.
 * - Resets the supplier statuses to 'pending' for all assigned suppliers
 * - Sends the existing 'event_critical_update' notification (SUPPLIER_ASSIGNMENT_UPDATE) to each supplier
 * - Clears the date_change_pending_action flag on the Event
 */
Deno.serve(async (req) => {
    try {
        const base44 = withRateLimitRetry(createClientFromRequest(req));

        // Verify admin
        const user = await base44.auth.me();
        if (!user || user.role !== 'admin') {
            return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
        }

        const payload = await req.json();
        const { event_id } = payload;
        const notifyWithoutReset=payload?.mode==='notify_no_reset';
        if(payload?.mode && !['notify_no_reset','notify_reset'].includes(payload.mode))
            return Response.json({error:'Invalid decision mode'},{status:400});
        if (!event_id) {
            return Response.json({ error: 'event_id is required' }, { status: 400 });
        }

        const event = await base44.asServiceRole.entities.Event.get(event_id);
        if (!event) {
            return Response.json({ error: 'Event not found' }, { status: 404 });
        }
        if(event.date_change_pending_action!==true)
            return Response.json({error:'No supplier change awaits a decision'},{status:409});
        const change=parseSupplierEventChange(event.supplier_event_change_context)||{
            version:1,fields:['event_date','event_time'],
            before:{event_date:event.previous_event_date||'',event_time:event.previous_event_time||''},
            after:{event_date:event.event_date||'',event_time:event.event_time||''}
        };
        const changeSignature=eventChangeFingerprint(change);

        // 1. Reset supplier statuses to 'pending' ONLY for services WITHOUT supplier_arrival_time.
        // Services with supplier_arrival_time have a fixed supplier time that is unaffected by event time changes,
        // so their suppliers should not be re-pending and should not receive an update notification.
        const services = await base44.asServiceRole.entities.EventService.filter({ event_id });
        // No business mutation or first Outbox item before checking the
        // real interactive provider gate: the manager requested buttons.
        const control=await readWhatsAppQueueControl(base44);
        if(control.enabled!==true||control.paused===true||
           control.interactive_outbound_live_enabled!==true||
           control.interactive_assignment_production_enabled!==true||
           (await resolveWhatsAppProvider(base44))!=='green'){
            return Response.json({
                error:'Interactive Green WhatsApp is unavailable. Supplier confirmations and notices were not changed.'
            },{status:409});
        }
        const affectedServiceIds = new Set(); // services whose suppliers are affected by the date/time change
        const reconfirmByService = new Map(); // revision frozen with each status reset
        for (const service of services) {
            if(!supplierEventAffectedService(service,change))continue;

            let supplierIds = [];
            try {
                supplierIds = typeof service.supplier_ids === 'string' 
                    ? JSON.parse(service.supplier_ids || '[]') 
                    : (Array.isArray(service.supplier_ids) ? service.supplier_ids : []);
            } catch (e) {
                supplierIds = [];
            }

            if (!Array.isArray(supplierIds) || supplierIds.length === 0) continue;

            affectedServiceIds.add(service.id);
            if(notifyWithoutReset)continue; // No supplier status writes.
            // Preserve existing statuses for suppliers in OTHER services and only reset on this service
            let existingStatuses = {};
            try {
                existingStatuses = typeof service.supplier_statuses === 'string'
                    ? JSON.parse(service.supplier_statuses || '{}')
                    : (service.supplier_statuses || {});
            } catch (e) { existingStatuses = {}; }

            const newStatuses = { ...existingStatuses };
            for (const supId of supplierIds) {
                newStatuses[supId] = 'pending';
            }

            // Persist the administrator's explicit notify choice together with
            // the reset. Entity triggers must not interpret it as a new assignment.
            const reconfirm = planEventChangeReconfirmation(service, {
                kind: 'date_reconfirm', supplierIds,
                fingerprint: JSON.stringify([
                    event.previous_event_date || '', event.previous_event_time || '',
                    event.event_date || '', event.event_time || '', changeSignature
                ])
            });
            await base44.asServiceRole.entities.EventService.update(service.id,
                withLegacySupplierReplyRevisions(service,{
                    supplier_statuses: JSON.stringify(newStatuses),
                    supplier_reconfirmation_context: reconfirm.value,
                    ...closeSupersededAssignmentIntents(service,supplierIds)
                }));
            reconfirmByService.set(service.id, reconfirm.revision);
        }

        if(!notifyWithoutReset)await recalculateEventStatus(base44.asServiceRole, event_id);

        // 2. Send 'event_critical_update' notification (SUPPLIER_ASSIGNMENT_UPDATE) to each assigned supplier
        // We invoke handleEntityEvents-like logic by directly fetching templates and dispatching
        const templates = await base44.asServiceRole.entities.NotificationTemplate.filter({
            is_active: true,
            trigger_type: 'event_critical_update'
        });

        let notificationsSent = 0;
        let whatsappEnqueueFailures = 0;
        let notificationFailures = 0;
        let confirmedWhatsApp = 0;

        for (const template of templates) {
            const audiences = template.target_audiences || [];
            if (!audiences.includes('supplier')) continue;

            // Collect suppliers ONLY from affected services (those without supplier_arrival_time).
            // Suppliers in services with a fixed supplier_arrival_time are not impacted by the event time change.
            // One actionable update is bound to one exact EventService.
            // A supplier covering two affected services must confirm each
            // independently; unrelated services cannot be approved by a click.
            const affectedAssignments = [];
            for (const service of services) {
                if (!affectedServiceIds.has(service.id)) continue; // skip unaffected services
                let sIds = [];
                try {
                    sIds = typeof service.supplier_ids === 'string'
                        ? JSON.parse(service.supplier_ids || '[]')
                        : (Array.isArray(service.supplier_ids) ? service.supplier_ids : []);
                } catch (e) { sIds = []; }
                if (Array.isArray(sIds)) {
                    sIds.forEach(supId => affectedAssignments.push({ supId, supService: service }));
                }
            }

            const supplierNoticeSent=new Set();
            for (const {supId, supService} of affectedAssignments) {
                if(notifyWithoutReset&&supplierNoticeSent.has(supId))continue;
                if(notifyWithoutReset)supplierNoticeSent.add(supId);
                try {
                    const supplier = await base44.asServiceRole.entities.Supplier.get(supId);
                    if (!supplier) continue;

                    let resolvedServiceName = '';
                    let supplierNote = '';
                    if (supService) {
                        if (supService.service_id) {
                            try {
                                const svc = await base44.asServiceRole.entities.Service.get(supService.service_id);
                                if (svc) resolvedServiceName = svc.service_name || '';
                            } catch (e) {}
                        }
                        if (supService.supplier_notes) {
                            try {
                                const notes = typeof supService.supplier_notes === 'string' 
                                    ? JSON.parse(supService.supplier_notes) 
                                    : supService.supplier_notes;
                                if (notes && typeof notes === 'object') supplierNote = notes[supId] || '';
                            } catch (e) {}
                        }
                    }

                    const allowedChannels = template.allowed_channels || ['push'];
                    const sendPush = allowedChannels.includes('push');
                    const sendWhatsApp = allowedChannels.includes('whatsapp');

                    let title = template.title_template || '';
                    let message = template.body_template || '';
                    let waMessage = template.whatsapp_body_template || message;

                    title = replaceVariables(title, event, supplier, supService, null, resolvedServiceName, supplierNote);
                    message = replaceVariables(message, event, supplier, supService, null, resolvedServiceName, supplierNote);
                    waMessage = replaceVariables(waMessage, event, supplier, supService, null, resolvedServiceName, supplierNote);

                    // Clean empty placeholders
                    waMessage = waMessage.replace(/~\s*~/g, '').replace(/\n\s*\n\s*\n/g, '\n\n').trim();

                    // WhatsApp - send via Green API
                    if (sendWhatsApp && supplier.whatsapp_enabled !== false && supplier.phone) {
                        if(notifyWithoutReset){
                            const key=await eventInformationNoticeKey({
                                eventId:event.id,serviceId:supService.id,supplierId:supId,
                                templateId:template.id||template.type,changeFingerprint:changeSignature
                            });
                            const receipt=await sendWhatsAppText(supplier.phone,waMessage,base44,{
                                sourceType:'event_update',sourceId:event.id,
                                eventServiceId:supService.id,supplierId:supId,
                                notificationTemplateId:template.id||template.type,
                                quoteServiceIds:[supService.id],
                                idempotencyKey:key
                            });
                            if(!isWhatsAppEnqueueConfirmed(receipt))
                                throw Object.assign(Error('Supplier update notice not queued'),{
                                    whatsappEnqueueError:true
                                });
                        }else{
                            await sendWhatsAppNotification(base44,supplier.phone,waMessage,{
                                kind:'date_reconfirm',eventId:event.id,
                                eventServiceId:supService.id,supplierId:supId,
                                revision:reconfirmByService.get(supService.id),
                                templateId:template.id||template.type,
                                oldEventDate:event.previous_event_date||'',
                                oldEventTime:event.previous_event_time||'',
                                eventDate:event.event_date,eventTime:event.event_time,
                                changeFingerprint:changeSignature
                            });
                        }
                        confirmedWhatsApp++;
                    }

                    // Push - via createNotification (which handles in-app + push)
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
                                            related_event_service_id: supService?.id,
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
                    console.error(`[ReconfirmAssignments] Supplier notification not confirmed: ${supId}`, e);
                }
            }
        }

        if(notificationFailures>0){
            // Keep event.date_change_pending_action for an explicit safe
            // retry/review. Supplier statuses were already reset above; the
            // same event transition key makes retry idempotent.
            return Response.json({
                success:false,recovery_required:true,
                error:'Required supplier notifications incomplete; date-change follow-up remains pending',
                whatsapp_confirmed:confirmedWhatsApp,
                whatsapp_failures:whatsappEnqueueFailures,notification_failures:notificationFailures
            },{status:409});
        }

        // 3. Clear the pending flag
        await base44.asServiceRole.entities.Event.update(event_id, {
            date_change_pending_action: false,
            previous_event_date: '',
            previous_event_time: ''
        });

        return Response.json({ success: true, notifications_sent: notificationsSent, whatsapp_confirmed:confirmedWhatsApp });

    } catch (error) {
        console.error('[confirmReassignAfterDateChange] Error:', error);
        return Response.json({ error: error.message }, { status: 500 });
    }
});

async function sendWhatsAppNotification(base44,phone,message,identity){
    try{return await enqueueAssignmentTransitionWhatsApp(base44,phone,message,identity,'assignment_update');}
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

    const vars = {
        'event_name': getVal(eventObj, ['event_name']),
        'event_date': getVal(eventObj, ['event_date']),
        'event_time': getVal(eventObj, ['event_time']),
        'event_location': supplierObj ? supplierEventLocation(eventObj, serviceObj) : getVal(eventObj, ['location']),
        'event_type': getVal(eventObj, ['event_type']),
        'guest_count': getVal(eventObj, ['guest_count']),
        'city': getVal(eventObj, ['city']),
        'family_name': getVal(eventObj, ['family_name']) || getVal(eventObj, ['event_name']),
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
        const parents = typeof getClientContacts(eventObj) === 'string' ? JSON.parse(getClientContacts(eventObj)) : getClientContacts(eventObj);
        if (Array.isArray(parents) && parents.length > 0) {
            vars['client_name'] = parents[0].name;
            vars['client_phone'] = parents[0].phone;
        }
    }

    return text.replace(/\{\{?([\w_]+)\}?}/g, (match, key) => {
        return vars[key] !== undefined ? vars[key] : match;
    });
}
