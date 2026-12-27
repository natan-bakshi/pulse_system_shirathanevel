import {leadMutationFields} from '../../shared/leadManagementServer.ts';
import { afterAgreementChange } from "../../shared/agreementLifecycle.ts";
import { afterCardRelevantChange } from '../../shared/storedCards.ts';
import { createClientFromRequest } from 'npm:@base44/sdk@0.8.46';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import { prepareEventCancellation } from '../../shared/eventCancellation.ts';
import { recalculateEventStatus, readAll, parseAssignmentValue } from '../../shared/eventReadiness.ts';

export default Deno.serve(async (req) => {
    try {
        const base44 = withRateLimitRetry(createClientFromRequest(req));
        
        // Handle OPTIONS for CORS
        if (req.method === 'OPTIONS') {
            return new Response(null, {
                headers: {
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
                },
            });
        }

        // Parse body
        let body;
        try {
            body = await req.json();
        } catch (e) {
            return Response.json({ error: 'Invalid JSON body' }, { status: 400 });
        }
        
        const { eventId, serviceId, supplierId, requestedStatus, mutation, approvedSupplierIds } = body;
        const user = await base44.auth.me();
        if (user?.role !== 'admin') {
            return Response.json({ error: 'Admin access required' }, { status: 403 });
        }
        if (!eventId && !serviceId && !supplierId && !mutation) {
            return Response.json({ error: 'Missing eventId, serviceId or supplierId' }, { status: 400 });
        }
        let supplierCancellation = null;
        if (requestedStatus !== undefined) {
            if (!eventId || !['quote', 'confirmed', 'completed', 'cancelled'].includes(requestedStatus)) {
                return Response.json({ error: 'Ready status is calculated from assignments' }, { status: 400 });
            }
            const current = await base44.entities.Event.get(eventId);
            if (current.status !== requestedStatus) {
                if (requestedStatus === 'cancelled') {
                    supplierCancellation = await prepareEventCancellation(base44, current, approvedSupplierIds);
                    if (!supplierCancellation.ok) return Response.json(supplierCancellation.response);
                }
                await base44.entities.Event.update(eventId, { status: requestedStatus, closing_manual_override:true, ...await leadMutationFields(base44.asServiceRole.entities,current,requestedStatus,user.id) });
            }
        }
        const eventIds = new Set(eventId ? [eventId] : []);
        let record = null;
        if (mutation) {
            const { entity, operation, id, data = {} } = mutation;
            const allowed = entity === 'Event' ? ['create', 'update'] : entity === 'EventService' ? ['create', 'update', 'delete'] : [];
            if (!allowed.includes(operation) || (operation !== 'create' && !id) || !data || typeof data !== 'object' || Array.isArray(data)) {
                return Response.json({ error: 'Invalid event mutation' }, { status: 400 });
            }
            if (entity === 'Event' && data.status === 'in_progress') {
                return Response.json({ error: 'Ready status is calculated from assignments' }, { status: 400 });
            }
            if(entity === 'Event' && data.status !== undefined) data.closing_manual_override = true;
            const api = base44.entities[entity];
            const previous = operation === 'create' ? null : await api.get(id);
            if (entity === 'Event' && operation === 'update' && data.status === 'cancelled' && previous.status !== 'cancelled') {
                supplierCancellation = await prepareEventCancellation(base44, previous, approvedSupplierIds);
                if (!supplierCancellation.ok) return Response.json(supplierCancellation.response);
            }
            if (entity==='Event'&&(operation==='create'||data.status!==undefined))Object.assign(data,await leadMutationFields(base44.asServiceRole.entities,previous,data.status||'quote',user.id));
            if (entity === 'EventService' && previous?.event_id) eventIds.add(previous.event_id);
            record = operation === 'create' ? await api.create(data)
                : operation === 'update' ? await api.update(id, data) : await api.delete(id);
            const affectedId = entity === 'Event' ? (record?.id || id) : (record?.event_id || previous?.event_id);
            if (affectedId) eventIds.add(affectedId);
        }
        if (serviceId || supplierId) {
            const rows = await readAll(base44.entities.EventService, serviceId ? { service_id: serviceId } : {});
            for (const row of rows) {
                const ids = parseAssignmentValue(row.supplier_ids, []);
                if ((serviceId && row.min_suppliers == null) || (supplierId && Array.isArray(ids) && ids.includes(supplierId))) {
                    if (row.event_id) eventIds.add(row.event_id);
                }
            }
        }
        const results = [];
        for (const id of eventIds) {
            await afterAgreementChange(base44.asServiceRole,id);
            const result = await recalculateEventStatus(base44, id);
            results.push({ eventId: id, newStatus: result.newStatus, statusChanged: result.statusChanged });
            if (result.event?.billing_customer_id) await afterCardRelevantChange(base44, [{ ...result.event, status: result.newStatus }]);
        }
        return Response.json({ success: true, ...(eventId ? results[0] : {}), results, ...(mutation ? { record } : {}),
            ...(supplierCancellation ? { supplierNotices: { queued: supplierCancellation.queued, notNotified: supplierCancellation.notNotified } } : {}) });

    } catch (error) {
        return Response.json({ error: error.message }, { status: 500 });
    }
});
