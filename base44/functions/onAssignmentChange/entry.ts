import { supplierEventLocation } from '../../shared/supplierLocation.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.6';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { formatEventContacts } from '../../shared/eventContacts.ts';
import {isGreenButtonQaFixtureServicePayload} from '../../shared/greenButtonQaFixture.ts';
import { createNotificationCore } from '../../shared/notificationCore.ts';
import { isEventChangeStatusReset } from '../../shared/eventChangeReconfirmation.ts';

/**
 * Handles EventService changes and sends appropriate notifications
 * Called via entity automation on EventService create/update
 */
Deno.serve(async (req) => {
    try {
        const base44 = withRateLimitRetry(createClientFromRequest(req));
        const user = await base44.auth.me();
        
        if (user?.role !== 'admin') {
            return Response.json({ error: 'Forbidden: Admin access required' }, { status: 403 });
        }
        
        const payload = await req.json();
        const { event, data, old_data } = payload;
        // A metadata-only wake from an already committed supplier CAS must
        // reach the existing Calendar workflow, but MUST NOT generate another
        // Push/WhatsApp/reminder or rescan supplier notification templates.
        const changedFields=payload.changed_fields||event?.changed_fields;
        if(Array.isArray(changedFields)&&changedFields.includes('calendar_sync_wake_at')&&
          changedFields.every(f=>[
            'calendar_sync_wake_at','updated_date','created_by_id','is_sample'
          ].includes(f)))
          return Response.json({success:true,skipped:true,reason:'calendar_only_wake'});
        
        if (!data) {
            return Response.json({ success: true, message: 'No data provided' });
        }
        if (data.is_external) {
            return Response.json({ success: true, skipped: true, reason: 'External services do not create assignments' });
        }
        // Do not create a second Push notification for a single-chat QA
        // assignment. The separate durable V2 WhatsApp producer still runs.
        if(isGreenButtonQaFixtureServicePayload(data,key=>Deno.env.get(key),event?.entity_id))
            return Response.json({success:true,skipped:true,reason:'qa_fixture_push_isolated'});
        
        console.log(`[AssignmentChange] Processing EventService change: ${event?.type}`);
        
        // Get event details
        const events = await base44.asServiceRole.entities.Event.filter({ id: data.event_id });
        const eventData = events.length > 0 ? events[0] : null;
        
        if (!eventData) {
            console.log('[AssignmentChange] Event not found');
            return Response.json({ success: true, message: 'Event not found' });
        }
        
        // Get service details
        const services = await base44.asServiceRole.entities.Service.list();
        const servicesMap = new Map(services.map(s => [s.id, s]));
        const service = servicesMap.get(data.service_id);
        
        // Get suppliers
        const suppliers = await base44.asServiceRole.entities.Supplier.list();
        const suppliersMap = new Map(suppliers.map(s => [s.id, s]));
        
        // Get users
        const allUsers = await base44.asServiceRole.entities.User.list();
        const adminUsers = allUsers.filter(u => u.role === 'admin');
        
        // Get templates
        const templates = await base44.asServiceRole.entities.NotificationTemplate.filter({ is_active: true });
        
        // Parse supplier data
        let currentSupplierIds = [];
        let currentStatuses = {};
        let oldSupplierIds = [];
        let oldStatuses = {};
        
        try {
            if (data.supplier_ids) currentSupplierIds = JSON.parse(data.supplier_ids);
            if (data.supplier_statuses) currentStatuses = JSON.parse(data.supplier_statuses);
            if (old_data?.supplier_ids) oldSupplierIds = JSON.parse(old_data.supplier_ids);
            if (old_data?.supplier_statuses) oldStatuses = JSON.parse(old_data.supplier_statuses);
        } catch (e) {
            console.warn('[AssignmentChange] Error parsing supplier data:', e);
        }
        
        let notificationsSent = 0;
        
        // Check if this service type has notifications enabled
        const shouldNotifySuppliers = service?.send_supplier_notifications !== false;
        
        // Check for new assignments
        const newAssignmentTemplate = templates.find(t => t.type === 'SUPPLIER_NEW_ASSIGNMENT');
        if (newAssignmentTemplate && shouldNotifySuppliers) {
            for (const supplierId of currentSupplierIds) {
                const isNew = !oldSupplierIds.includes(supplierId);
                const statusChanged = oldStatuses[supplierId] !== currentStatuses[supplierId];
                
                // Notify if new assignment or status changed to pending/approved
                if (isNew || (statusChanged && ['pending', 'approved'].includes(currentStatuses[supplierId]) &&
                    !(currentStatuses[supplierId]==='pending' && isEventChangeStatusReset(old_data,data,supplierId)))) {
                    const supplier = suppliersMap.get(supplierId);
                    if (!supplier) continue;
                    
                    const supplierUser = allUsers.find(u => 
                        supplier.contact_emails?.includes(u.email)
                    );
                    
                    if (!supplierUser) continue;
                    
                    // Get supplier note for this assignment
                    let supplierNotes = {};
                    try {
                        if (data.supplier_notes) supplierNotes = JSON.parse(data.supplier_notes);
                    } catch (e) {}
                    const supplierNote = supplierNotes[supplierId] || '';
                    
                    const contextData = {
                        event_name: eventData.event_name,
                        family_name: eventData.family_name || eventData.event_name,
                        event_date: formatDate(eventData.event_date),
                        event_time: getEffectiveEventTimeForSupplier(eventData, data),
                        event_location: supplierEventLocation(eventData, data),
                        event_contacts: formatEventContacts(eventData),
                        supplier_name: supplier.supplier_name,
                        service_name: data.service_name || service?.service_name || '',
                        supplier_note: supplierNote,
                        event_id: eventData.id
                    };
                    
                    const title = replacePlaceholders(newAssignmentTemplate.title_template, contextData);
                    const message = replacePlaceholders(newAssignmentTemplate.body_template, contextData);
                    const link = buildDeepLink(newAssignmentTemplate.deep_link_base, newAssignmentTemplate.deep_link_params_map, contextData);
                    
                    try {
                        await createNotificationCore(base44, {
                            target_user_id: supplierUser.id,
                            target_user_email: supplierUser.email,
                            title,
                            message,
                            link,
                            template_type: 'SUPPLIER_NEW_ASSIGNMENT',
                            related_event_id: eventData.id,
                            related_event_service_id: data.id,
                            related_supplier_id: supplierId,
                            send_push: true,
                            check_quiet_hours: true
                        });
                        notificationsSent++;
                        console.log(`[AssignmentChange] Notified supplier ${supplier.supplier_name} of new assignment`);
                    } catch (error) {
                        console.error('[AssignmentChange] Error notifying supplier:', error);
                    }
                }
            }
        }
        
        // ============================================================
        // פאזה 4: תזכורת חוזרת לספק שעדיין לא הגיב (SUPPLIER_PENDING_REMINDER)
        // כשספק עובר ל-'pending', יוצרים PendingPushNotification מתוזמן ל-X זמן
        // אחרי השיבוץ (לפי timing בתבנית), עם condition_type='supplier_still_pending'.
        // הבדיקה הסופית (האם הספק עדיין pending) נעשית שוב בזמן השליחה.
        // ============================================================
        const pendingReminderTemplate = templates.find(t => t.type === 'SUPPLIER_PENDING_REMINDER');
        if (pendingReminderTemplate && shouldNotifySuppliers) {
            for (const supplierId of currentSupplierIds) {
                // רק ספקים שעברו עכשיו ל-'pending' (חדש או שינוי סטטוס ל-pending)
                const becamePending = currentStatuses[supplierId] === 'pending' &&
                    (oldStatuses[supplierId] !== 'pending');
                if (!becamePending) continue;

                const supplier = suppliersMap.get(supplierId);
                if (!supplier) continue;

                const supplierUser = allUsers.find(u =>
                    supplier.contact_emails?.includes(u.email) ||
                    (u.phone && supplier.phone === u.phone)
                );

                // מועד מתוזמן: timing אחרי השיבוץ (ברירת מחדל 24 שעות)
                const timingValue = pendingReminderTemplate.timing_value || 24;
                const timingUnit = pendingReminderTemplate.timing_unit || 'hours';
                const scheduledFor = new Date();
                applyTimingOffset(scheduledFor, timingUnit, timingValue);

                const allowedChannels = pendingReminderTemplate.allowed_channels || ['push'];

                const contextData = {
                    event_name: eventData.event_name || '',
                    family_name: eventData.family_name || eventData.event_name || '',
                    event_date: formatDate(eventData.event_date),
                    event_time: getEffectiveEventTimeForSupplier(eventData, data),
                    event_location: supplierEventLocation(eventData, data),
                    event_contacts: formatEventContacts(eventData),
                    supplier_name: supplier.contact_person || supplier.supplier_name || '',
                    service_name: data.service_name || service?.service_name || '',
                    event_id: eventData.id
                };

                const title = replacePlaceholders(pendingReminderTemplate.title_template, contextData);
                const message = replacePlaceholders(pendingReminderTemplate.body_template, contextData);
                const waMessage = replacePlaceholders(pendingReminderTemplate.whatsapp_body_template || pendingReminderTemplate.body_template, contextData);
                const link = buildDeepLink(pendingReminderTemplate.deep_link_base, pendingReminderTemplate.deep_link_params_map, contextData);

                // user_id: משתמש אמיתי אם קיים, אחרת וירטואלי (ל-push לא יישלח, אבל וואטסאפ כן)
                const targetUserId = supplierUser?.id || `virtual_supplier_${supplierId}`;
                const targetEmail = supplierUser?.email || supplier.contact_emails?.[0] || '';

                const waData = (allowedChannels.includes('whatsapp') && supplier.phone && supplier.whatsapp_enabled !== false)
                    ? JSON.stringify({ send_whatsapp: true, whatsapp_message: waMessage, phone: supplier.phone })
                    : JSON.stringify({});

                try {
                    await base44.asServiceRole.entities.PendingPushNotification.create({
                        user_id: targetUserId,
                        user_email: targetEmail,
                        title, message, link: link || '',
                        scheduled_for: scheduledFor.toISOString(),
                        template_type: 'SUPPLIER_PENDING_REMINDER',
                        is_sent: false,
                        condition_type: 'supplier_still_pending',
                        related_event_id: eventData.id,
                        related_event_service_id: data.id,
                        related_supplier_id: supplierId,
                        data: waData
                    });
                    notificationsSent++;
                    console.log(`[AssignmentChange] Scheduled pending reminder for supplier ${supplier.supplier_name} at ${scheduledFor.toISOString()}`);
                } catch (e) {
                    console.warn('[AssignmentChange] Failed to schedule pending reminder:', e.message);
                }
            }
        }

        // Check for rejections - notify admins ONLY if rejection was made by supplier (not admin)
        const rejectionTemplate = templates.find(t => t.type === 'ADMIN_ASSIGNMENT_REJECTED');
        if (rejectionTemplate) {
            // טוענים את declined_suppliers הנוכחי כדי לבדוק מי דחה
            let currentDeclinedRecords = [];
            let previousDeclinedRecords = [];
            try {
                currentDeclinedRecords = JSON.parse(data.declined_suppliers || '[]');
                if (!Array.isArray(currentDeclinedRecords)) currentDeclinedRecords = [];
            } catch (e) { currentDeclinedRecords = []; }
            try {
                previousDeclinedRecords = JSON.parse(old_data?.declined_suppliers || '[]');
                if (!Array.isArray(previousDeclinedRecords)) previousDeclinedRecords = [];
            } catch (e) { previousDeclinedRecords = []; }

            for (const supplierId of currentSupplierIds) {
                const wasRejected = oldStatuses[supplierId] !== 'rejected' && currentStatuses[supplierId] === 'rejected';

                if (!wasRejected) continue;

                // בדיקה: האם הדחייה בוצעה ע"י הספק עצמו? אם רשום declined_by_supplier=true ברשומה - כן.
                // אם המנהל דחה (דרך ה-UI) - הרשומה לא תיווצר ע"י updateSupplierStatus, ולכן לא יהיה flag כזה.
                const declinedRecord = currentDeclinedRecords.find(d => d.supplier_id === supplierId);
                // An old supplier rejection can remain in decline history even
                // after a manager reopens and later rejects the assignment.
                // Only a newly supplier-marked rejection is proof for this
                // legacy entity-update path (dashboard CAS uses its own path).
                const wasDeclinedBySupplier = Boolean(old_data) &&
                    declinedRecord?.declined_by_supplier === true &&
                    !previousDeclinedRecords.some(d =>
                        d?.supplier_id === supplierId && d?.declined_by_supplier === true);

                if (!wasDeclinedBySupplier) {
                    console.log(`[AssignmentChange] Skipping admin notification - rejection of supplier ${supplierId} was made by admin, not by supplier`);
                    continue;
                }

                const supplier = suppliersMap.get(supplierId);
                if (!supplier) continue;

                const contextData = {
                    event_name: eventData.event_name,
                    family_name: eventData.family_name || eventData.event_name,
                    event_date: formatDate(eventData.event_date),
                    event_contacts: formatEventContacts(eventData),
                    supplier_name: supplier.supplier_name,
                    service_name: data.service_name || service?.service_name || '',
                    event_id: eventData.id
                };

                const title = replacePlaceholders(rejectionTemplate.title_template, contextData);
                const message = replacePlaceholders(rejectionTemplate.body_template, contextData);
                const link = buildDeepLink(rejectionTemplate.deep_link_base, rejectionTemplate.deep_link_params_map, contextData);

                // סינון מנהלים לפי admin_recipient_ids של התבנית (אם הוגדר)
                const targetedAdmins = filterTargetedAdmins(rejectionTemplate, adminUsers);

                for (const admin of targetedAdmins) {
                    try {
                        await createNotificationCore(base44, {
                            target_user_id: admin.id,
                            target_user_email: admin.email,
                            title,
                            message,
                            link,
                            template_type: 'ADMIN_ASSIGNMENT_REJECTED',
                            related_event_id: eventData.id,
                            related_event_service_id: data.id,
                            related_supplier_id: supplierId,
                            send_push: true,
                            check_quiet_hours: true
                        });
                        notificationsSent++;
                    } catch (error) {
                        console.error('[AssignmentChange] Error notifying admin:', error);
                    }
                }

                console.log(`[AssignmentChange] Notified ${targetedAdmins.length} admins of rejection by supplier ${supplier.supplier_name}`);
            }
        }
        
        // Check for assignment updates (status changes other than rejection)
        const updateTemplate = templates.find(t => t.type === 'SUPPLIER_ASSIGNMENT_UPDATE');
        if (updateTemplate && shouldNotifySuppliers) {
            for (const supplierId of currentSupplierIds) {
                if (!oldSupplierIds.includes(supplierId)) continue; // Already handled as new
                
                const statusChanged = oldStatuses[supplierId] !== currentStatuses[supplierId];
                const wasRejected = currentStatuses[supplierId] === 'rejected';
                
                // Notify supplier of status updates (but not rejections - they already know)
                if (statusChanged && !wasRejected && currentStatuses[supplierId] === 'cancelled') {
                    const supplier = suppliersMap.get(supplierId);
                    if (!supplier) continue;
                    
                    const supplierUser = allUsers.find(u => 
                        supplier.contact_emails?.includes(u.email)
                    );
                    
                    if (!supplierUser) continue;
                    
                    const contextData = {
                        event_name: eventData.event_name,
                        family_name: eventData.family_name || eventData.event_name,
                        event_date: formatDate(eventData.event_date),
                        event_contacts: formatEventContacts(eventData),
                        supplier_name: supplier.supplier_name,
                        event_id: eventData.id
                    };
                    
                    const title = replacePlaceholders(updateTemplate.title_template, contextData);
                    const message = replacePlaceholders(updateTemplate.body_template, contextData);
                    const link = buildDeepLink(updateTemplate.deep_link_base, updateTemplate.deep_link_params_map, contextData);
                    
                    try {
                        await createNotificationCore(base44, {
                            target_user_id: supplierUser.id,
                            target_user_email: supplierUser.email,
                            title,
                            message,
                            link,
                            template_type: 'SUPPLIER_ASSIGNMENT_UPDATE',
                            related_event_id: eventData.id,
                            related_event_service_id: data.id,
                            related_supplier_id: supplierId,
                            send_push: true,
                            check_quiet_hours: true
                        });
                        notificationsSent++;
                    } catch (error) {
                        console.error('[AssignmentChange] Error notifying supplier of update:', error);
                    }
                }
            }
        }
        
        return Response.json({
            success: true,
            notifications_sent: notificationsSent
        });
        
    } catch (error) {
        console.error('[AssignmentChange] Error:', error);
        return Response.json({ error: error.message }, { status: 500 });
    }
});

// Helper functions
function applyTimingOffset(date, unit, value) {
    switch (unit) {
        case 'minutes': date.setMinutes(date.getMinutes() + value); break;
        case 'hours': date.setHours(date.getHours() + value); break;
        case 'days': date.setDate(date.getDate() + value); break;
        case 'weeks': date.setDate(date.getDate() + (value * 7)); break;
        case 'months': date.setMonth(date.getMonth() + value); break;
    }
}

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

/**
 * פורמט תאריך dd/mm/yyyy עם תווי LRM (Left-To-Right Mark) שמכריחים תצוגה משמאל לימין
 * גם כשההודעה נשלחת בהקשר RTL (כמו וואטסאפ בעברית).
 */
function formatDate(dateString) {
    if (!dateString) return '';
    const date = new Date(dateString);
    if (isNaN(date.getTime())) return '';
    const dd = String(date.getDate()).padStart(2, '0');
    const mm = String(date.getMonth() + 1).padStart(2, '0');
    const yyyy = date.getFullYear();
    // \u200E = LRM - מכריח תצוגה LTR בתוך הקשר RTL
    return `\u200E${dd}/${mm}/${yyyy}`;
}

/**
 * סינון רשימת מנהלים לפי admin_recipient_ids של התבנית.
 * אם השדה ריק או לא קיים - מחזיר את כל המנהלים (התנהגות ברירת מחדל).
 * אם יש רשימה - מחזיר רק מנהלים מתוכה.
 */
function filterTargetedAdmins(template, adminUsers) {
    const ids = template?.admin_recipient_ids;
    if (!Array.isArray(ids) || ids.length === 0) return adminUsers;
    return adminUsers.filter(a => ids.includes(a.id));
}

/**
 * מחזיר את שעת האירוע האפקטיבית עבור ספק:
 * אם הוגדרה שעת התייצבות ספציפית (supplier_arrival_time) ב-EventService - מחזיר אותה.
 * אחרת - מחזיר את שעת האירוע הרגילה (event.event_time).
 */
function getEffectiveEventTimeForSupplier(event, eventService) {
    const arrivalTime = eventService?.supplier_arrival_time;
    if (arrivalTime && typeof arrivalTime === 'string' && arrivalTime.trim() !== '') {
        return arrivalTime.trim();
    }
    return event?.event_time || '';
}