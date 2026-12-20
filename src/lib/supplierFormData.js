// The supplier tab and event assignment screens share one form data contract.
// Editing intentionally leaves unrelated rating, notes, active state, etc. alone.
const arrayToText = items => Array.isArray(items) ? items.join(', ') : '';
const split = value => String(value ?? '').split(',').map(item => item.trim()).filter(Boolean);

export function supplierFormData(supplier = null) {
  return {
    supplier_name: supplier?.supplier_name ?? '',
    contact_person: supplier?.contact_person ?? '',
    phone: supplier?.phone ?? '',
    contact_emails: arrayToText(supplier?.contact_emails),
    services_provided: arrayToText(supplier?.services_provided),
    categories: arrayToText(supplier?.categories),
    whatsapp_group_url: supplier?.whatsapp_group_url ?? '',
    whatsapp_enabled: supplier?.whatsapp_enabled ?? true,
    preferred_channel: supplier?.preferred_channel || 'phone',
    google_calendar_id: supplier?.google_calendar_id ?? ''
  };
}

export function supplierFormPayload(formData, creating = true) {
  return {
    ...formData,
    contact_emails: split(formData.contact_emails),
    services_provided: split(formData.services_provided),
    categories: split(formData.categories),
    google_calendar_id: formData.google_calendar_id || null,
    ...(creating ? { is_active: true } : {})
  };
}

export function supplierCategoryCatalog(services = [], suppliers = [], settings = [], selected = []) {
  let board = [];
  try {
    const parsed = JSON.parse(settings.find(row => row.setting_key === 'events_board_categories')?.setting_value || '[]');
    if (Array.isArray(parsed)) board = parsed.filter(item => typeof item === 'string');
  } catch { /* invalid existing configuration does not block supplier editing */ }
  const clean = value => typeof value === 'string' ? value.trim() : '';
  const boardSet = new Set(board.map(clean).filter(Boolean));
  const names = new Set([...boardSet, ...selected.map(clean).filter(Boolean)]);
  const byCategory = new Map();
  for (const service of services) {
    const category = clean(service.category);
    if (!category) continue;
    names.add(category);
    const serviceName = clean(service.service_name);
    if (serviceName) {
      if (!byCategory.has(category)) byCategory.set(category, new Set());
      byCategory.get(category).add(serviceName);
    }
  }
  for (const supplier of suppliers)
    for (const category of Array.isArray(supplier.categories) ? supplier.categories : []) {
      const name = clean(category); if (name) names.add(name);
    }
  return [...names].sort((a,b)=>a.localeCompare(b,'he')).map(name=>({
    name, onBoard: boardSet.has(name),
    services: [...(byCategory.get(name) || [])].sort((a,b)=>a.localeCompare(b,'he'))
  }));
}
