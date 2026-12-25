import {ownServiceLocation} from '../../base44/shared/supplierLocation.ts';

// Catalog default copied to a service when it is added to an event.
export const defaultServiceLocation = service => ({
  supplier_location: String(service?.default_supplier_location || '').trim()
});

const hasSuppliers = raw => {
  try {
    const ids = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    return Array.isArray(ids) && ids.length > 0;
  } catch { return false; }
};

// Only the fields the person actually changed in an assignment dialog, so a
// save there never overwrites a time or location edited elsewhere.
export function changedArrivalFields(saved, draft) {
  const patch = {}, time = draft.arrivalTime || '', location = (draft.location || '').trim();
  if (time !== (saved?.supplier_arrival_time || '')) patch.supplier_arrival_time = time;
  if (location !== ownServiceLocation(saved)) patch.supplier_location = location;
  return patch;
}

// What the assigned suppliers were told and is different now. Returns null
// when nobody has to hear about it, otherwise props for the decision dialog.
export function arrivalChangeForSuppliers(saved, patch, serviceName) {
  if (!saved || saved.is_external || !hasSuppliers(saved.supplier_ids)) return null;
  if ('supplier_ids' in patch && !hasSuppliers(patch.supplier_ids)) return null;
  const next = {...saved, ...patch};
  const time = [String(saved.supplier_arrival_time || '').trim(), String(next.supplier_arrival_time || '').trim()];
  const location = [ownServiceLocation(saved), ownServiceLocation(next)];
  const timeChanged = time[0] !== time[1], locationChanged = location[0] !== location[1];
  if (!timeChanged && !locationChanged) return null;
  const show = index => [timeChanged && time[index], locationChanged && location[index]].filter(Boolean).join(' · ');
  return {
    eventServiceId: saved.id, serviceName,
    kind: timeChanged && locationChanged ? 'both' : timeChanged ? 'time' : 'location',
    oldValue: show(0), newValue: show(1)
  };
}
