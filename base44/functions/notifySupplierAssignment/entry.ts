import { createClientFromRequest } from 'npm:@base44/sdk@0.7.0';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { getEventDisplayName } from '../../shared/eventName.ts';

Deno.serve(async (req) => {
  try {
    const base44 = withRateLimitRetry(createClientFromRequest(req));
    // Ensure the call is coming from an authenticated admin
    const adminUser = await base44.auth.me();
    if (!adminUser || adminUser.role !== 'admin') {
      return new Response(JSON.stringify({ error: 'Unauthorized: Admin role required.' }), { status: 401, headers: { "Content-Type": "application/json" } });
    }

    const { supplierIds, eventId, serviceName, eventServiceId } = await req.json();

    if (!Array.isArray(supplierIds) || supplierIds.length === 0 || !eventId || !serviceName) {
      return new Response(JSON.stringify({ error: 'Missing required parameters: supplierIds, eventId, serviceName.' }), { status: 400, headers: { "Content-Type": "application/json" } });
    }

    // Use service role to fetch data across the system
    const event = await base44.asServiceRole.entities.Event.get(eventId);
    if (!event) {
      return new Response(JSON.stringify({ error: 'Event not found.' }), { status: 404, headers: { "Content-Type": "application/json" } });
    }

    // אופציונלי: שליפת ה-EventService כדי לקבל את שעת ההתייצבות הספציפית של הספק
    let arrivalTime = '';
    if (eventServiceId) {
      try {
        const eventService = await base44.asServiceRole.entities.EventService.get(eventServiceId);
        if (eventService?.is_external) {
          return Response.json({ success: true, skipped: true, reason: 'External services do not receive assignments' });
        }
        const at = eventService?.supplier_arrival_time;
        if (at && typeof at === 'string' && at.trim() !== '') {
          arrivalTime = at.trim();
        }
      } catch (e) {
        // ignore - fallback to event_time
      }
    }
    // שעה אפקטיבית: שעת התייצבות אם הוגדרה, אחרת שעת האירוע
    const effectiveTime = arrivalTime || event.event_time || '';

    // Get all users and suppliers in one go
    const allUsers = await base44.asServiceRole.entities.User.list();
    const allSuppliers = await base44.asServiceRole.entities.Supplier.list();

    const targetUserIds = [];
    
    // Find the user accounts corresponding to the supplied supplier IDs
    supplierIds.forEach(supplierId => {
        const supplier = allSuppliers.find(s => s.id === supplierId);
        if (!supplier) return;

        const supplierUser = allUsers.find(u => 
            (u.email && Array.isArray(supplier.contact_emails) && supplier.contact_emails.map(e => e.toLowerCase()).includes(u.email.toLowerCase())) ||
            (u.phone && supplier.phone === u.phone)
        );

        if (supplierUser) {
            targetUserIds.push(supplierUser.id);
        }
    });

    if (targetUserIds.length === 0) {
      return new Response(JSON.stringify({ success: true, message: 'No user accounts found for the given suppliers to notify.' }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    
    // פורמט תאריך dd/mm/yyyy עם LRM (\u200E) להבטחת תצוגה LTR בהקשר RTL
    const _d = new Date(event.event_date);
    const formattedDate = isNaN(_d.getTime()) ? '' :
      `\u200E${String(_d.getDate()).padStart(2,'0')}/${String(_d.getMonth()+1).padStart(2,'0')}/${_d.getFullYear()}`;
    const title = `שיבוץ חדש לאירוע`;
    const timeText = effectiveTime ? ` בשעה ${effectiveTime}` : '';
    const eventDisplayName = getEventDisplayName(event);
    const body = `שובצת לשירות '${serviceName}' באירוע ${eventDisplayName} בתאריך ${formattedDate}${timeText}.`;

    // Invoke the other backend function to send the actual push notification
    const notificationResult = await base44.asServiceRole.functions.invoke('sendPushNotification', {
      userIds: targetUserIds,
      title,
      body,
      sendWhatsApp: false, // The assignment outbox is the single WhatsApp producer.
      data: {
        click_action: `/EventDetails?id=${eventId}`,
        type: 'supplier_assignment'
      }
    });

    const outcome=notificationResult?.data||{};
    const pushFailed=outcome.success===false || outcome?.push?.noTokens===true || Number(outcome?.push?.failureCount||0)>0;
    // Function invocation can succeed at HTTP level while all FCM sends fail.
    // Never tell the assignment screen that the supplier Push succeeded in
    // that case. Assignment WhatsApp remains owned by its separate Outbox.
    return new Response(JSON.stringify({
      success:!pushFailed,partial_failure:pushFailed,
      message:pushFailed?'Supplier assignment Push incomplete; review required':'Notification process initiated.',
      details:outcome
    }), { status: 200, headers: { "Content-Type": "application/json" } });

  } catch (error) {
    console.error('Error in notifySupplierAssignment:', error);
    return new Response(JSON.stringify({ error: 'Failed to notify supplier.', details: error.message }), { status: 500, headers: { "Content-Type": "application/json" } });
  }
});