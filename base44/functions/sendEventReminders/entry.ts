import { supplierEventLocation } from '../../shared/supplierLocation.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { formatEventContacts } from '../../shared/eventContacts.ts';
import { sendWhatsAppText } from '../../shared/whatsappSend.ts';
import {whatsappEnqueueReceiptState} from '../../shared/whatsappReceipt.ts';
import {eventReminderWhatsAppKey} from '../../shared/whatsappBusinessKeys.ts';
import {indexEventServicesByEvent,indexEventReminderReceipts} from '../../shared/notificationLookup.ts';
import {readAll} from '../../shared/eventReadiness.ts';
import {loadEventReminderInventory} from '../../shared/eventReminderInventory.ts';
import {ownerHeldReminderIncident} from '../../shared/eventReminderIncidentHold.ts';
import { attachOutboxInAppReceipt } from '../../shared/whatsappOutbox.ts';

/**
 * Sends event reminders to suppliers and admins before events
 * Should be run periodically (e.g., every hour) via scheduled automation
 */
Deno.serve(async (req) => {
    try {
        const base44 = withRateLimitRetry(createClientFromRequest(req));
        const user = await base44.auth.me();
        
        if (user?.role !== 'admin') {
            return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
        }
        
        console.log('[EventReminders] Starting event reminder check...');
        
        // Get both reminder templates
        const allTemplates = await base44.asServiceRole.entities.NotificationTemplate.filter({
            is_active: true
        });
        
        const supplierTemplate = allTemplates.find(t => t.type === 'SUPPLIER_EVENT_REMINDER');
        const adminTemplate = allTemplates.find(t => t.type === 'ADMIN_EVENT_REMINDER');
        
        if (!supplierTemplate && !adminTemplate) {
            console.log('[EventReminders] No active event reminder templates found');
            return Response.json({ success: true, message: 'No active templates', processed: 0 });
        }
        
        const now = new Date();
        // Load complete supplier/event/service coverage for only due-date
        // windows; no first-page default list() and no year-long full scans.
        const inventory=await loadEventReminderInventory(base44.asServiceRole,now,
          [supplierTemplate,adminTemplate]);
        const allEvents=inventory.events;
        const allEventServices=inventory.services;
        const suppliers=inventory.suppliers;
        const suppliersMap = new Map(suppliers.map(s => [s.id, s]));
        
        // Get all users
        const allUsers = await readAll(base44.asServiceRole.entities.User);
        const adminUsers = allUsers.filter(u => u.role === 'admin');
        
        // Get existing notifications to avoid duplicates
        const existingNotifications = inventory.notifications;
        // Index once, preserving the event/service and reminder semantics.
        const servicesByEvent=indexEventServicesByEvent(allEventServices);
        const existingEventReminders=indexEventReminderReceipts(existingNotifications);
        
        // Secrets for WA
        const GREEN_API_INSTANCE_ID = Deno.env.get("GREEN_API_INSTANCE_ID");
        const GREEN_API_TOKEN = Deno.env.get("GREEN_API_TOKEN");
        
        // Check quiet hours (default 22:00-08:00 Israel time)
        const DEFAULT_QUIET_START = 22;
        const DEFAULT_QUIET_END = 8;
        const currentlyInQuietHours = isInQuietHours(DEFAULT_QUIET_START, DEFAULT_QUIET_END);
        const quietHoursEndTime = currentlyInQuietHours ? getQuietHoursEndTime(DEFAULT_QUIET_END) : null;
        
        if (currentlyInQuietHours) {
            console.log(`[EventReminders] Currently in quiet hours (${DEFAULT_QUIET_START}:00-${DEFAULT_QUIET_END}:00). WhatsApp messages will be queued.`);
        }
        
        let sentCount = 0;
        let skippedCount = 0;
        let queuedCount = 0;
        
        for (const event of allEvents) {
            if (ownerHeldReminderIncident(event.event_date,now))continue;
            if (event.status === 'cancelled') continue;
            
            const eventDate = new Date(event.event_date);
            if (eventDate < now) continue; // Skip past events
            
            // Check supplier reminders
            if (supplierTemplate) {
                const timingValue = supplierTemplate.timing_value || 1;
                const timingUnit = supplierTemplate.timing_unit || 'days';
                
                // Calculate Event Time in UTC (Assuming input is Israel Time)
                const eventDateTime = getIsraelEventDate(event.event_date, '00:00');
                
                const reminderCutoff = new Date(eventDateTime);
                switch (timingUnit) {
                    case 'minutes': reminderCutoff.setMinutes(reminderCutoff.getMinutes() - timingValue); break;
                    case 'hours': reminderCutoff.setHours(reminderCutoff.getHours() - timingValue); break;
                    case 'days': reminderCutoff.setDate(reminderCutoff.getDate() - timingValue); break;
                    case 'weeks': reminderCutoff.setDate(reminderCutoff.getDate() - (timingValue * 7)); break;
                }
                
                // Check if it's time to send reminder
                if (now >= reminderCutoff) {
                    // Get approved suppliers for this event
                    const eventServices = servicesByEvent.get(event.id)||[];
                    const seenSupplierIds=new Set();
                    for (const es of eventServices) {
                        if (!es.supplier_ids || !es.supplier_statuses) continue;
                        
                        let supplierIds = [];
                        let supplierStatuses = {};
                        
                        try {
                            supplierIds = JSON.parse(es.supplier_ids);
                            supplierStatuses = JSON.parse(es.supplier_statuses);
                        } catch (e) {
                            continue;
                        }
                        
                        for (const supplierId of supplierIds) {
                            // Only remind approved/confirmed suppliers
                            const status = supplierStatuses[supplierId];
                            if (status !== 'approved' && status !== 'confirmed') continue;
                            
                            if(seenSupplierIds.has(supplierId))continue;
                            seenSupplierIds.add(supplierId);
                            const supplier = suppliersMap.get(supplierId);
                            if (!supplier) continue;
                            
                            // Determine Target User ID (Virtual) - Decoupled from User entity
                            const targetUserId = `virtual_supplier_${supplierId}`;
                            const targetUserEmail = supplier.contact_emails?.[0] || '';

                            // Check for existing reminder in DB logs
                            const hasExisting=existingEventReminders.supplier.has(String(event.id)+':'+String(supplierId));

                            // An in-app reminder is not a WhatsApp receipt.
                            // The deterministic Outbox key prevents duplicates.
                            if(hasExisting)skippedCount++;

                            // Prepare Content
                            const contextData = {
                                event_name: event.event_name,
                                family_name: event.family_name || event.event_name,
                                event_date: formatDate(event.event_date),
                                event_time: event.event_time || '',
                                event_location: supplierEventLocation(event, es),
                                event_contacts: formatEventContacts(event),
                                supplier_name: supplier.contact_person || supplier.supplier_name,
                                supplier_phone: supplier.phone,
                                event_id: event.id
                            };

                            const title = replacePlaceholders(supplierTemplate.title_template, contextData);
                            let message = replacePlaceholders(supplierTemplate.body_template, contextData);
                            const whatsappMessage = replacePlaceholders(supplierTemplate.whatsapp_body_template || supplierTemplate.body_template, contextData);
                            const link = buildDeepLink(supplierTemplate.deep_link_base, supplierTemplate.deep_link_params_map, contextData);
                            const reminderKey=eventReminderWhatsAppKey(event,supplierTemplate,'supplier',supplierId);

                            // WHATSAPP SEND with quiet hours check
                            let whatsappSent = false;
                            let whatsappQueued = false;
                            let whatsAppResult = null;
                            let pendingQueueRow = null;
                            
                            // Match the daily scheduler: suppliers who disabled
                            // WhatsApp must not get the same reminder through
                            // the legacy event reminder producer.
                            if (supplier.phone && supplier.whatsapp_enabled !== false) {
                                if (currentlyInQuietHours) {
                                    // Queue for later
                                    try {
                                        pendingQueueRow = await base44.asServiceRole.entities.PendingPushNotification.create({
                                            user_id: targetUserId,
                                            user_email: targetUserEmail,
                                            title,
                                            message: whatsappMessage,
                                            link: link || '',
                                            scheduled_for: quietHoursEndTime.toISOString(),
                                            template_type: 'SUPPLIER_EVENT_REMINDER',
                                            related_event_id:event.id,
                                            related_supplier_id:supplierId,
                                            is_sent: false,
                                            data: JSON.stringify({ send_whatsapp: true, whatsapp_message: whatsappMessage, phone: supplier.phone,
                                              idempotency_key:reminderKey,source_type:'event_reminder',related_supplier_id:supplierId })
                                        });
                                        whatsappQueued = true;
                                        queuedCount++;
                                        console.log(`[EventReminders] WhatsApp QUEUED for ${supplier.supplier_name} until ${quietHoursEndTime.toISOString()}`);
                                    } catch (qErr) {
                                        console.error(`[EventReminders] Failed to queue WhatsApp for ${supplier.supplier_name}:`, qErr);
                                    }
                                } else {
                                    // Send immediately
                                    try {
                                        whatsAppResult = await sendWhatsAppText(supplier.phone, whatsappMessage, base44, {sourceType:'event_reminder',sourceId:event.id||'',idempotencyKey:reminderKey,supplierId});
                                        whatsappSent = whatsappEnqueueReceiptState(whatsAppResult)==='accepted';
                                    } catch (waError) {
                                        console.error('[EventReminders] WhatsApp send failed:', waError?.message || 'unknown');
                                    }
                                }
                            }

                            // THEN CREATE LOG (InAppNotification), once per recipient.
                            if(!hasExisting)try {
                                const reminderLog = await base44.asServiceRole.entities.InAppNotification.create({
                                    user_id: targetUserId,
                                    user_email: targetUserEmail,
                                    title,
                                    message,
                                    link,
                                    is_read: false,
                                    template_type: 'SUPPLIER_EVENT_REMINDER',
                                    related_event_id: event.id,
                                    related_event_service_id: es.id,
                                    related_supplier_id: supplierId,
                                    push_sent: false,
                                    whatsapp_sent: whatsappSent,
                                    reminder_count: 0,
                                    is_resolved: false
                                });
                                if(whatsAppResult?.jobId) await attachOutboxInAppReceipt(base44,whatsAppResult,reminderLog.id);
                                if(pendingQueueRow?.id) await base44.asServiceRole.entities.PendingPushNotification.update(pendingQueueRow.id,{in_app_notification_id:reminderLog.id});
                                sentCount++;
                            } catch (error) {
                                console.error(`[EventReminders] Error creating log for supplier ${supplier.supplier_name}:`, error);
                            }
                        }
                    }
                }
            }
            
            // Check admin reminders
            if (adminTemplate) {
                const timingValue = adminTemplate.timing_value || 1;
                const timingUnit = adminTemplate.timing_unit || 'days';
                
                const adminEventDateTime = getIsraelEventDate(event.event_date, '00:00');
                const reminderCutoff = new Date(adminEventDateTime);
                switch (timingUnit) {
                    case 'minutes': reminderCutoff.setMinutes(reminderCutoff.getMinutes() - timingValue); break;
                    case 'hours': reminderCutoff.setHours(reminderCutoff.getHours() - timingValue); break;
                    case 'days': reminderCutoff.setDate(reminderCutoff.getDate() - timingValue); break;
                    case 'weeks': reminderCutoff.setDate(reminderCutoff.getDate() - (timingValue * 7)); break;
                }
                
                if (now >= reminderCutoff) {
                    for (const admin of adminUsers) {
                        // Check for existing reminder
                        const hasExisting=existingEventReminders.admin.has(String(event.id)+':'+String(admin.id));
                        
                        if(hasExisting)skippedCount++;
                        
                        const contextData = {
                            event_name: event.event_name,
                            family_name: event.family_name || event.event_name,
                            event_date: formatDate(event.event_date),
                            event_time: event.event_time || '',
                            event_location: event.location || '',
                            event_contacts: formatEventContacts(event),
                            event_id: event.id,
                            admin_name: admin.full_name,
                            user_name: admin.full_name
                        };
                        
                        const title = replacePlaceholders(adminTemplate.title_template, contextData);
                        const message = replacePlaceholders(adminTemplate.body_template, contextData);
                        const whatsappMessage = replacePlaceholders(adminTemplate.whatsapp_body_template || adminTemplate.body_template, contextData);
                        const link = buildDeepLink(adminTemplate.deep_link_base, adminTemplate.deep_link_params_map, contextData);
                        const reminderKey=eventReminderWhatsAppKey(event,adminTemplate,'admin',admin.id);
                        
                        // WHATSAPP SEND with quiet hours check (Admin)
                        let whatsappSent = false;
                        let whatsAppResult = null;
                        let pendingQueueRow = null;
                        
                        if (admin.phone) {
                            if (currentlyInQuietHours) {
                                // Queue for later
                                try {
                                    pendingQueueRow = await base44.asServiceRole.entities.PendingPushNotification.create({
                                        user_id: admin.id,
                                        user_email: admin.email,
                                        title,
                                        message: whatsappMessage,
                                        link: link || '',
                                        scheduled_for: quietHoursEndTime.toISOString(),
                                        template_type: 'ADMIN_EVENT_REMINDER',
                                        related_event_id:event.id,
                                        is_sent: false,
                                        data: JSON.stringify({ send_whatsapp: true, whatsapp_message: whatsappMessage, phone: admin.phone,
                                          idempotency_key:reminderKey,source_type:'event_reminder' })
                                    });
                                    queuedCount++;
                                    console.log(`[EventReminders] WhatsApp QUEUED for admin ${admin.full_name} until ${quietHoursEndTime.toISOString()}`);
                                } catch (qErr) {
                                    console.error(`[EventReminders] Failed to queue WhatsApp for admin:`, qErr);
                                }
                            } else {
                                try {
                                    whatsAppResult = await sendWhatsAppText(admin.phone, whatsappMessage, base44, {sourceType:'event_reminder',sourceId:event.id||'',idempotencyKey:reminderKey});
                                    whatsappSent = whatsappEnqueueReceiptState(whatsAppResult)==='accepted';
                                } catch (waError) {
                                    console.error('[EventReminders] WhatsApp admin send failed:', waError?.message || 'unknown');
                                }
                            }
                        }

                        if(!hasExisting)try {
                            // Create in-app notification directly using service role
                            const reminderLog = await base44.asServiceRole.entities.InAppNotification.create({
                                user_id: admin.id,
                                user_email: admin.email,
                                title,
                                message,
                                link,
                                is_read: false,
                                template_type: 'ADMIN_EVENT_REMINDER',
                                related_event_id: event.id,
                                push_sent: false,
                                whatsapp_sent: whatsappSent,
                                reminder_count: 0,
                                is_resolved: false
                            });
                            if(whatsAppResult?.jobId) await attachOutboxInAppReceipt(base44,whatsAppResult,reminderLog.id);
                            if(pendingQueueRow?.id) await base44.asServiceRole.entities.PendingPushNotification.update(pendingQueueRow.id,{in_app_notification_id:reminderLog.id});
                            sentCount++;
                        } catch (error) {
                            console.error(`[EventReminders] Error sending to admin:`, error);
                        }
                    }
                }
            }
        }
        
        console.log(`[EventReminders] Completed. Sent: ${sentCount}, Skipped: ${skippedCount}, Queued: ${queuedCount}`);
        
        return Response.json({
            success: true,
            sent: sentCount,
            skipped: skippedCount,
            queued: queuedCount,
            was_quiet_hours: currentlyInQuietHours
        });
        
    } catch (error) {
        console.error('[EventReminders] Error:', error);
        return Response.json({ error: error.message }, { status: 500 });
    }
});

// Helper functions
function replacePlaceholders(template, data) {
    if (!template) return '';
    return template.replace(/\{\{(\w+)\}\}/g, (match, key) => {
        const value = data[key];
        return value !== undefined && value !== null ? String(value) : match;
    });
}

function buildDeepLink(basePage, paramsMapJson, data) {
    if (!basePage) return '/';
    let url = `/${basePage}`;
    
    if (paramsMapJson) {
        try {
            const paramsMap = JSON.parse(paramsMapJson);
            const params = new URLSearchParams();
            for (const [key, valueTemplate] of Object.entries(paramsMap)) {
                const value = replacePlaceholders(valueTemplate, data);
                if (value && !value.includes('{{')) {
                    params.append(key, value);
                }
            }
            const paramString = params.toString();
            if (paramString) url += (url.includes('?')?'&':'?')+paramString;
        } catch (e) {
            console.warn('Failed to parse deep_link_params_map:', e);
        }
    }
    return url;
}

function formatDate(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    return date.toLocaleDateString('he-IL');
}

function isInQuietHours(quietStart, quietEnd, timezone = 'Asia/Jerusalem') {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: timezone });
    const currentHour = parseInt(formatter.format(now), 10);
    if (quietStart > quietEnd) return currentHour >= quietStart || currentHour < quietEnd;
    return currentHour >= quietStart && currentHour < quietEnd;
}

function getQuietHoursEndTime(quietEnd, timezone = 'Asia/Jerusalem') {
    const now = new Date();
    const formatter = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: timezone });
    const currentHour = parseInt(formatter.format(now), 10);
    // Build a proper Israel-time date for quietEnd:00
    const israelDateFormatter = new Intl.DateTimeFormat('en-US', { 
        year: 'numeric', month: '2-digit', day: '2-digit', 
        hour: '2-digit', minute: '2-digit', hour12: false, 
        timeZone: timezone 
    });
    const parts = israelDateFormatter.formatToParts(now);
    const year = parts.find(p => p.type === 'year')?.value;
    const month = parts.find(p => p.type === 'month')?.value;
    const day = parts.find(p => p.type === 'day')?.value;
    
    // Create date in Israel timezone
    let endDate = new Date(`${year}-${month}-${day}T${String(quietEnd).padStart(2,'0')}:00:00`);
    // Adjust for Israel offset (UTC+2 winter, UTC+3 summer)
    const m = parseInt(month, 10);
    const isSummer = m >= 4 && m <= 10;
    const offsetHours = isSummer ? 3 : 2;
    endDate = new Date(endDate.getTime() - offsetHours * 60 * 60 * 1000);
    
    // If we're past the end time, schedule for tomorrow
    if (now >= endDate) {
        endDate.setDate(endDate.getDate() + 1);
    }
    return endDate;
}

function getIsraelEventDate(dateStr, timeStr) {
    let time = timeStr || '09:00';
    if (!time.match(/^\d{1,2}:\d{2}$/)) time = '09:00';
    
    // Create UTC date from string (e.g. 2026-02-16T09:00:00Z)
    const d = new Date(`${dateStr}T${time}:00Z`);
    
    // Israel is UTC+2 in Winter, UTC+3 in Summer
    // Simple heuristic: Summer clock is roughly Apr-Oct
    const month = d.getMonth() + 1;
    const isSummer = month >= 4 && month <= 10;
    const offsetHours = isSummer ? 3 : 2;
    
    // Subtract offset to get true UTC moment corresponding to Israel time
    d.setHours(d.getHours() - offsetHours);
    return d;
}