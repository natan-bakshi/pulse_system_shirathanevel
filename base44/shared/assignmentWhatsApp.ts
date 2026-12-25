import { savedAssignmentIntentKey, readAssignmentIntents } from './assignmentIntent.ts';
import {supplierEventLocation} from './supplierLocation.ts';
import {legacySupplierReplyRevision} from './legacySupplierReplyRevisions.ts';
// Base44 entity event payloads can carry sub-millisecond UTC precision,
// e.g. 2026-10-18T10:22:19.719051 while EventService.get returns the SAME
// write as 2026-10-18T10:22:19.719000. Raw string identity created two
// independently ACCEPTED WhatsAppOutbox jobs for one business assignment.
// Normalize to UTC milliseconds, but retain the legacy SIX-digit timestamp
// layout. This both converges future trigger/safeguard keys and still matches
// the already-persisted .719000 legacy Outbox key after deployment.
export function canonicalAssignmentUpdatedDate(value:any):string {
  const raw=String(value||'').trim();
  if(!raw)return raw;
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})?$/.test(raw))
    return raw; // Unrecognized legacy values keep their exact old identity.
  const utc=raw.endsWith('Z')||/[+-]\d{2}:\d{2}$/.test(raw)?raw:raw+'Z';
  const date=new Date(utc);
  if(!Number.isFinite(date.getTime()))return raw;
  return date.toISOString().slice(0,-1)+'000';
}
// Shared, side-effect-free supplier assignment notification renderer.
// This ensures the explicit on-save safety path and the entity workflow use
// the same unique business key for one assignment change.
export function assignmentWhatsAppKey(service:any,supplierId:string,templateType='SUPPLIER_NEW_ASSIGNMENT'){
  // A durable V2 transition is the canonical key for BOTH the event trigger
  // and explicit safeguard/reconciler. Legacy EventServices remain unchanged.
  if(templateType==='SUPPLIER_NEW_ASSIGNMENT' && service?.assignment_intent_mode==='durable_v1'){
    const key=savedAssignmentIntentKey(service,supplierId);
    if(key)return key;
  }
  // Stable business generation PER SUPPLIER for newly saved legacy
  // assignments. The 'l' namespace differs from durable V2's 'r' key.
  // Existing services without a per-supplier marker keep old identities.
  const own=templateType==='SUPPLIER_NEW_ASSIGNMENT'?
    legacySupplierReplyRevision(service,supplierId):undefined;
  if(typeof own==='string'&&/^r[1-9][0-9]{0,12}$/.test(own))
    return ['assignment',String(service?.id||''),String(supplierId||''),
      'l'+own.slice(1),templateType].join(':');
  return ['assignment',String(service?.id||''),String(supplierId||''),
    canonicalAssignmentUpdatedDate(service?.updated_date),templateType].join(':');
}
// One canonical queue context for both the entity-workflow producer and
// explicit assignment safeguard. A quiet-hours deferral remains an Outbox
// available_at timestamp, NOT a separate PendingPushNotification with a
// different idempotency key (which could later duplicate the same request).
export function assignmentWhatsAppContext(service:any,supplierId:string,templateType='SUPPLIER_NEW_ASSIGNMENT',delay:any=null){
  const key=assignmentWhatsAppKey(service,supplierId,templateType);
  // Explicit ensureAssignmentWhatsApp and the V2 reconciler may race. Both
  // must propagate the same persisted pilot-only obligation from EventService
  // to the SAME Outbox key; the first producer must not create a plain job.
  const qaButtonsRequired=templateType==='SUPPLIER_NEW_ASSIGNMENT'&&
    service?.assignment_intent_mode==='durable_v1'&&
    readAssignmentIntents(service.assignment_notification_intents||'[]').some(
      i=>i.supplier_id===supplierId&&i.key===key&&i.qa_buttons_required===true);
  return {
    sourceType:'assignment_new',sourceId:String(service?.id||''),
    eventServiceId:String(service?.id||''),supplierId:String(supplierId||''),
    idempotencyKey:key,
    ...(qaButtonsRequired?{qaButtonsRequired:true}:{}),
    ...(delay?.shouldDelay && delay?.scheduledFor && Number.isFinite(new Date(delay.scheduledFor).getTime())
      ? {availableAt:new Date(delay.scheduledFor).toISOString()} : {})
  };
}
export function addedSupplierIds(previous:any,next:any){
  const parse=(value:any):string[]=>{
    if(Array.isArray(value))return value.filter(x=>typeof x==='string');
    try{const items=JSON.parse(String(value||'[]'));return Array.isArray(items)?items.filter(x=>typeof x==='string'):[];}
    catch{return [];}
  };
  const was=new Set(parse(previous)),now=parse(next);
  return [...new Set(now.filter(id=>!was.has(id)))];
}
const field=(object:any,...names:string[])=>{
  for(const name of names)if(object?.[name]!==undefined&&object?.[name]!==null)return object[name];
  return '';
};
const formatDate=(value:any)=>{
  if(!value)return '';
  const d=new Date(value);
  if(!Number.isFinite(d.getTime()))return String(value);
  return '\u200e'+String(d.getUTCDate()).padStart(2,'0')+'/'+
    String(d.getUTCMonth()+1).padStart(2,'0')+'/'+d.getUTCFullYear();
};
// Assignment templates sometimes include "בשעה {{event_time}}" even when no
// time is known. Strip only that dangling phrase; never fabricate an hour or
// alter a message whose time is populated.
export function cleanMissingAssignmentTime(message:string,hasTime:boolean):string{
  if(hasTime)return String(message||'');
  return String(message||'').replace(/\s+בשעה\s*:?\s*(?=[.!?,\n]|$)/g,'').trim();
}
export function renderAssignmentWhatsApp(template:string,event:any,service:any,supplier:any,serviceName=''){
  const notes=(()=>{
    try{
      const raw=service?.supplier_notes||'{}';
      return typeof raw==='string'?JSON.parse(raw):(raw||{});
    }catch{return {};}
  })();
  const note=String(notes?.[supplier?.id]||'').trim();
  const name=field(supplier,'contact_person','supplier_name','suppliername');
  const date=formatDate(field(event,'event_date','eventdate'));
  const time=field(service,'supplier_arrival_time','supplierarrivaltime')||field(event,'event_time','eventtime');
  const location=supplierEventLocation(event,service);
  const vars:Record<string,string>={
    supplier_name:String(name),suppliername:String(name),
    service_name:String(serviceName||field(service,'service_name','servicename')),
    servicename:String(serviceName||field(service,'service_name','servicename')),
    event_name:String(field(event,'event_name','eventname')),eventname:String(field(event,'event_name','eventname')),
    family_name:String(field(event,'family_name','familyname')||field(event,'event_name','eventname')),
    familyname:String(field(event,'family_name','familyname')||field(event,'event_name','eventname')),
    event_date:date,eventdate:date,event_time:String(time),eventtime:String(time),
    event_location:location,eventlocation:location,
    event_id:String(event?.id||''),supplier_note:note?'📝 הערה עבורך: '+note:'',
    supplier_phone:String(field(supplier,'phone'))
  };
  const rendered=String(template||'').replace(/\{\{?([\w_]+)\}?}/g,
    (match,key)=>Object.prototype.hasOwnProperty.call(vars,key)?vars[key]:match)
    .replace(/~\s*~/g,'').replace(/\n\s*\n\s*\n/g,'\n\n').trim();
  return cleanMissingAssignmentTime(rendered,Boolean(time));
}
// A durable single-recipient QA intent targets the verified personal phone
// even if the supplier ordinarily prefers a WhatsApp group. This NEVER edits
// the permanent preference and fails closed on mismatched server-only scope.
export function supplierAssignmentTargetChatId(supplier:any,service:any,
 supplierId:string,toChatId:(phone:string)=>string,
 qaEnv:(name:string)=>string|undefined,qaIntentRequired=false):string{
 const context=assignmentWhatsAppContext(service,supplierId);
 if(qaIntentRequired&&context.qaButtonsRequired!==true)
  throw new Error('pilot_notification_intent_marker_mismatch');
 if(context.qaButtonsRequired!==true)
  return supplierTargetChatId(supplier,toChatId);
 const privateChat=toChatId(String(supplier?.phone||''));
 if(!/^[1-9][0-9]{7,14}@c\.us$/.test(privateChat)||
  supplier?.id!==supplierId||
  service?.id!==qaEnv('GREEN_BUTTONS_QA_EVENT_SERVICE_ID')||
  supplierId!==qaEnv('GREEN_BUTTONS_QA_SUPPLIER_ID')||
  privateChat!==qaEnv('GREEN_BUTTONS_QA_ALLOWED_CHAT'))
  throw new Error('qa_direct_recipient_scope_mismatch');
 return privateChat;
}
export function supplierTargetChatId(supplier:any,toChatId:(phone:string)=>string){
  const preferred=String(supplier?.preferred_channel||'phone');
  const groupRaw=String(supplier?.whatsapp_group_url||'').trim();
  if(preferred==='group'){
    const match=groupRaw.match(/[A-Za-z0-9_-]+@g\.us/);
    if(match)return match[0];
    if(/^[0-9-]{8,}$/.test(groupRaw))return groupRaw+'@g.us';
  }
  return toChatId(String(supplier?.phone||''));
}
