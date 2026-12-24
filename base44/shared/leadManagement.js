export const leadManagementKey = 'lead_management_v1';
export const leadFields = ['lead_owner_id', 'lead_closed_by_id', 'lead_handler_id'];
// Israel calendar day (YYYY-MM-DD) of the closing credited to lead_closed_by_id.
export const leadClosedDateField = 'lead_closed_date';
export const emptyLeadConfig = {enabled:false, defaultOwner:'creator', defaultHandler:'owner'};

export function parseLeadConfig(rows) {
  if(!Array.isArray(rows)) return {...emptyLeadConfig};
  const values=rows.filter(row=>row.setting_key===leadManagementKey);
  if(values.length!==1) return {...emptyLeadConfig};
  try {
    const value=JSON.parse(values[0].setting_value);
    return {enabled:value.enabled===true,defaultOwner:typeof value.defaultOwner==='string'?value.defaultOwner:'creator',
      defaultHandler:typeof value.defaultHandler==='string'?value.defaultHandler:'owner'};
  } catch { return {...emptyLeadConfig}; }
}

export function israelDate(value=new Date()) {
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'':new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'}).format(date);
}

export function isClosingTransition(previous,next) {
  return ['confirmed','in_progress'].includes(next)&&!['confirmed','in_progress','completed'].includes(previous);
}

export function initialLeadFields(config,actorId,adminIds,status,today=israelDate()) {
  if(!config.enabled)return {};
  const valid=id=>adminIds.includes(id)?id:'';
  const owner=config.defaultOwner==='creator'?valid(actorId):valid(config.defaultOwner);
  const handler=config.defaultHandler==='owner'?owner:config.defaultHandler==='creator'?valid(actorId):valid(config.defaultHandler);
  return {lead_owner_id:owner,lead_handler_id:handler,
    ...(isClosingTransition(undefined,status)?{lead_closed_by_id:valid(actorId),lead_closed_date:today}:{})};
}

export function closedLeadFields(config,previous,next,actorId,today=israelDate()) {
  return config.enabled&&isClosingTransition(previous,next)&&actorId?{lead_closed_by_id:actorId,lead_closed_date:today}:{};
}

export function staffName(staff,id) {
  if(!id)return '';
  const user=staff.find(u=>u.id===id);
  return user?.display_name||user?.full_name||user?.email||'';
}
