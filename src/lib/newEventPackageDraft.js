import {defaultServiceLocation} from './serviceArrival.js';

// Uses the already loaded service catalog; packages and external services
// must never be moved as a side effect of choosing a catalog service.
export function packageDraftOptions(catalog, eventServices) {
  const definitions = new Map(catalog.map(service => [service.id, service]));
  const occupied = new Set();
  const options = new Map();
  for (const row of eventServices) {
    // Main package rows use a service ID as a placeholder, not as a service.
    if (row.is_package_main_item || !row.service_id) continue;
    occupied.add(row.service_id);
    if (row.is_external || row.package_id || row.parent_package_event_service_id) continue;
    if (!options.has(row.service_id)) {
      options.set(row.service_id, {
        id: row.service_id,
        name: row.service_name || definitions.get(row.service_id)?.service_name || '',
        existing: row,
        definition: definitions.get(row.service_id)
      });
    }
  }
  for (const service of definitions.values()) {
    if (!service.id || occupied.has(service.id)) continue;
    options.set(service.id, { id: service.id, name: service.service_name || '', definition: service });
  }
  return [...options.values()];
}

// Create the same parent/child structure used by the existing package-template
// and bulk grouping flows. EventForm persists the parent first and maps the
// temporary ID to the real parent ID when saving the event.
export function buildNewEventPackageDraft(eventServices, options, form, packageId) {
  if (!form.package_name?.trim() || !packageId) return null;
  const byId = new Map(options.map(option => [option.id, option]));
  const chosen = [...new Set(form.selectedServices)].map(id => byId.get(id)).filter(Boolean);
  if (!chosen.length) return null;
  const maxOrder = eventServices.reduce((max, service) => Math.max(max, Number(service.order_index) || 0), 0);
  const baseOrder = Math.ceil(maxOrder / 1000) * 1000 + 1000;
  const price = parseFloat(form.package_price) || 0;
  const description = form.package_description || '';
  const vat = !!form.package_includes_vat;
  const parent = {
    id: packageId, service_id: chosen[0].id,
    service_name: form.package_name, package_name: form.package_name,
    package_description: description, service_description: description,
    custom_price: price, includes_vat: vat, quantity: 1,
    is_package_main_item: true, order_index: baseOrder,
    supplier_ids: [], supplier_statuses: {}, supplier_notes: {},
    admin_notes: '', client_notes: '', status: 'pending'
  };
  const moved = new Map();
  const added = [];
  // Preserve existing event-service identities, supplier assignments, and
  // customized values. Only add catalog entries which don't exist yet.
  chosen.forEach((option, index) => {
    const membership = {
      parent_package_event_service_id: packageId,
      is_package_main_item: false, package_id: null,
      order_index: baseOrder + index + 1
    };
    if (option.existing) {
      moved.set(option.existing, { ...option.existing, ...membership });
    } else {
      const service = option.definition;
      added.push({
        id: `temp_${packageId}_${index}`, service_id: option.id,
        service_name: service.service_name, service_description: service.service_description || '',
        ...defaultServiceLocation(service),
        custom_price: 0, quantity: 1, includes_vat: vat,
        min_suppliers: service.default_min_suppliers || 0,
        supplier_ids: [], supplier_statuses: {}, supplier_notes: {},
        admin_notes: '', client_notes: '', notes: '', status: 'pending',
        ...membership
      });
    }
  });
  return [...eventServices.map(row => moved.get(row) || row), parent, ...added];
}
