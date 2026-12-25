const emptyPoint = () => ({time: '', location: '', contact: {name: '', phone: ''}});

// Pickup data is a JSON list of vehicles; older rows kept one plain location.
export function readTransportUnits(service) {
  const raw = service.pickup_point || service.pickuppoint || '';
  let units = [];
  try {
    const parsed = JSON.parse(raw || '[]');
    units = Array.isArray(parsed) ? parsed.map(unit => ({...unit, pickupPoints: Array.isArray(unit?.pickupPoints) ? unit.pickupPoints : [emptyPoint()]})) : [];
  } catch {
    units = [{pickupPoints: [{
      time: service.standing_time || service.standingtime || '', location: raw,
      contact: service.on_site_contact_details || service.onsitecontactdetails || {name: '', phone: ''}
    }]}];
  }
  const quantity = parseInt(service.quantity) || 1;
  while (units.length < quantity) units.push({pickupPoints: [emptyPoint()]});
  return units;
}

export function withPoint(units, unitIndex, pointIndex, patch) {
  return units.map((unit, u) => u !== unitIndex ? unit : {...unit, pickupPoints: unit.pickupPoints.map((point, p) =>
    p !== pointIndex ? point : {...point, ...patch, contact: {...point.contact, ...patch.contact}})});
}
export const addPoint = (units, unitIndex) => units.map((unit, u) =>
  u !== unitIndex ? unit : {...unit, pickupPoints: [...unit.pickupPoints, emptyPoint()]});
export const removePoint = (units, unitIndex, pointIndex) => units.map((unit, u) =>
  u !== unitIndex ? unit : {...unit, pickupPoints: unit.pickupPoints.filter((_, p) => p !== pointIndex)});

// The first point is mirrored to the older fields that other screens read.
export function transportPatch(units) {
  const first = units[0]?.pickupPoints?.[0] || {};
  return {
    pickup_point: JSON.stringify(units),
    standing_time: first.time || '',
    on_site_contact_details: first.contact || {name: '', phone: ''}
  };
}
