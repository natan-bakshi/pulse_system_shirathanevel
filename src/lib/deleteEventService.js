import { base44 } from '@/api/base44Client';
import { withLegacySupplierReplyRevisions } from '../../base44/shared/legacySupplierReplyRevisions.ts';

// A deleted row raises no assignment notification. Release its suppliers with a
// normal update first, so each one receives the usual cancellation message.
export async function deleteEventService(service) {
  let ids = service.supplier_ids;
  try { if (typeof ids === 'string') ids = JSON.parse(ids || '[]'); } catch { ids = []; }
  if (!service.is_external && Array.isArray(ids) && ids.length) {
    const released = { supplier_ids: '[]', supplier_statuses: '{}', supplier_notes: '{}' };
    let patch = released;
    try { patch = withLegacySupplierReplyRevisions(service, released); } catch { /* malformed legacy row */ }
    await base44.entities.EventService.update(service.id, patch);
  }
  return base44.entities.EventService.delete(service.id);
}
