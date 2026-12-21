// Single authorized supplier-status CAS writer for dashboard and future
// authenticated WhatsApp replies. Authorization is BEFORE calling this module:
// dashboard binds a signed-in user to Supplier; future webhook must verify
// provider credentials + sender-to-supplier binding + original Outbox message +
// signed action payload + durable inbound receipt claim.
// NO public inbound endpoint is registered and no provider sends occur here.
import {supplierAssigned,supplierTransition} from './whatsappSupplierTransition.ts';
import {readAssignmentIntents,ASSIGNMENT_INTENT_MODE} from './assignmentIntent.ts';
import {legacyAssignmentRevisionEligibility} from './legacyAssignmentButtonScope.ts';
import {planLegacySupplierReplyRevisions,LEGACY_SUPPLIER_REPLY_FIELD}
 from './legacySupplierReplyRevisions.ts';
import {eligibleEventChangeReconfirmation,reconfirmationMatchesEvent} from './eventChangeReconfirmation.ts';

export type SupplierStatusSource='dashboard'|'whatsapp'|'admin';
type SupplierStatus='pending'|'confirmed'|'rejected';
const idOk=(value:unknown)=>typeof value==='string'&&
 /^[A-Za-z0-9_-]{3,128}$/.test(value);
const issue=(reason:string,status:number)=>
 Object.assign(new Error(reason),{status,code:reason});
function parseStatuses(value:unknown):Record<string,string>{
 let parsed:any;
 try{parsed=typeof value==='string'?JSON.parse(value):value??{};}
 catch{throw issue('invalid_supplier_status_record',409);}
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))
  throw issue('invalid_supplier_status_record',409);
 // Never rewrite unexpected objects into {} or silently erase other suppliers.
 if(Object.entries(parsed).some(([key,val])=>!idOk(key)||
  !['pending','confirmed','rejected'].includes(String(val))))
  throw issue('invalid_supplier_status_record',409);
 return parsed;
}
function declinedHistory(value:unknown):any[]{
 let parsed:any;
 try{parsed=typeof value==='string'?JSON.parse(value):value??[];}
 catch{throw issue('invalid_decline_history',409);}
 if(!Array.isArray(parsed))throw issue('invalid_decline_history',409);
 return parsed;
}
export function whatsappRevisionEligibility(service:any,supplierId:string,revision:string){
 if(service?.assignment_intent_mode!==ASSIGNMENT_INTENT_MODE)
  return legacyAssignmentRevisionEligibility(service,supplierId,revision);
 if(typeof revision!=='string'||!/^r[1-9][0-9]{0,12}$/.test(revision))
  return {allowed:false,reason:'invalid_assignment_revision'};
 let intents:any[];
 try{intents=readAssignmentIntents(service.assignment_notification_intents||'[]');}
 catch{return {allowed:false,reason:'invalid_assignment_intents'};}
 // Compare the latest revision OF THIS SUPPLIER, never global service revision:
 // another newly assigned supplier may advance the global counter while a
 // pending original reply remains valid for the first supplier.
 const current=[...intents].reverse().find(i=>i.supplier_id===supplierId);
 if(!current||'r'+current.revision!==revision)
  return {allowed:false,reason:'stale_assignment_revision'};
 if(!['requested','queued','accepted'].includes(current.state))
  return {allowed:false,reason:'assignment_intent_inactive'};
 return {allowed:true,reason:'current_assignment_revision'};
}
export async function persistAuthorizedSupplierStatus(serviceClient:any,input:{
 eventServiceId:string;supplierId:string;newStatus:SupplierStatus;
 source:SupplierStatusSource;expectedRevision?:string;
 expectedSourceType?:'assignment_new'|'assignment_update'|'arrival_time_change';
 expectedStatus?:SupplierStatus;supplierNote?:string
}):Promise<{kind:'changed'|'unchanged';eventId:string;status:SupplierStatus}>{
 const {eventServiceId,supplierId,newStatus,source}=input;
 if(!idOk(eventServiceId)||!idOk(supplierId))throw issue('invalid_assignment',400);
 if(!['pending','confirmed','rejected'].includes(newStatus)||
  !['dashboard','whatsapp','admin'].includes(source))throw issue('invalid_supplier_status',400);
 if(source==='whatsapp'&&newStatus==='pending')
  throw issue('invalid_whatsapp_action',400);
 const entities=serviceClient?.entities;
 if(!entities?.EventService?.get||!entities?.EventService?.updateMany)
  throw issue('event_service_unavailable',503);
 for(let attempt=0;attempt<3;attempt++){
  const row=await entities.EventService.get(eventServiceId);
  if(!row)throw issue('event_service_not_found',404);
  if(row.is_external===true)throw issue('external_service',403);
  if(!supplierAssigned(row.supplier_ids,supplierId))throw issue('supplier_not_assigned',403);
  const isChange=source==='whatsapp'&&
   ['assignment_update','arrival_time_change'].includes(input.expectedSourceType||'');
  if(source==='whatsapp'){
   if(isChange){
    if(!eligibleEventChangeReconfirmation(row,input.expectedSourceType||'',
        supplierId,input.expectedRevision||''))throw issue('stale_reconfirmation',409);
    const changedEvent=await entities.Event.get(row.event_id).catch(()=>null);
    if(!reconfirmationMatchesEvent(row,changedEvent,true,true))
     throw issue('stale_reconfirmation',409);
   }else{
    const revision=whatsappRevisionEligibility(row,supplierId,input.expectedRevision||'');
    if(!revision.allowed)throw issue(revision.reason,409);
   }
  }
  const statuses=parseStatuses(row.supplier_statuses);
  // An admin dialog must not overwrite a newer WhatsApp or supplier decision.
  if(source==='admin'&&(!['pending','confirmed','rejected'].includes(String(input.expectedStatus||''))||
     (statuses[supplierId]||'pending')!==input.expectedStatus))
   throw issue('stale_admin_assignment_status',409);
  // A dashboard decision can win between admission and this CAS, even for the same answer.
  if(source==='whatsapp'&&(statuses[supplierId]??'pending')!=='pending')
   throw issue('stale_or_invalid_supplier_transition',409);
  const transition=supplierTransition(statuses[supplierId],newStatus,source==='whatsapp');
  if(!transition.allowed)throw issue('stale_or_invalid_supplier_transition',409);
  let notes:Record<string,string>|null=null;
  let noteChanged=false;
  if(source==='admin'&&input.supplierNote!==undefined){
   if(typeof input.supplierNote!=='string'||input.supplierNote.length>1500)
    throw issue('invalid_supplier_note',400);
   try{notes=typeof row.supplier_notes==='string'?JSON.parse(row.supplier_notes||'{}'):
    (row.supplier_notes??{});}catch{throw issue('invalid_supplier_notes_record',409);}
   if(!notes||typeof notes!=='object'||Array.isArray(notes)||
     Object.entries(notes).some(([k,v])=>!idOk(k)||typeof v!=='string'))
    throw issue('invalid_supplier_notes_record',409);
   noteChanged=(notes[supplierId]||'')!==input.supplierNote;
  }
  if(!transition.changed&&!noteChanged)return {kind:'unchanged',eventId:row.event_id,status:newStatus};
  const updateData:any={
   ...(transition.changed?{supplier_statuses:JSON.stringify({...statuses,[supplierId]:newStatus})}:{}),
   ...(noteChanged?{supplier_notes:JSON.stringify({...(notes||{}),[supplierId]:input.supplierNote})}:{})
  };
  const replyRevisionPatch=transition.changed?
   planLegacySupplierReplyRevisions(row,{supplier_statuses:updateData.supplier_statuses}):{};
  Object.assign(updateData,replyRevisionPatch);
  const filter:any={
   id:row.id,supplier_ids:row.supplier_ids??null,
   supplier_statuses:row.supplier_statuses??null
  };
  if(noteChanged)filter.supplier_notes=row.supplier_notes??null;
  if(Object.keys(replyRevisionPatch).length)
   filter[LEGACY_SUPPLIER_REPLY_FIELD]=row[LEGACY_SUPPLIER_REPLY_FIELD]??null;
  // In-app approvals/rejections remain independent of WhatsApp availability.
  // A dashboard decision atomically closes the supplier's previous signed
  // button generation, including when an administrator reopens an assignment.
  // Other suppliers' pending notifications remain untouched. Outbox retains
  // the original provider acceptance and receipt history.
  if(source!=='whatsapp'&&transition.changed&&
    row.assignment_intent_mode===ASSIGNMENT_INTENT_MODE){
   let journal:any[]|null=null;
   try{journal=readAssignmentIntents(row.assignment_notification_intents||'[]');}
   catch{/* Malformed WhatsApp metadata cannot disable dashboard decisions. */}
   if(journal){
    const index=journal.findLastIndex(i=>i.supplier_id===supplierId);
    if(index>=0&&['requested','queued','accepted'].includes(journal[index].state)){
     const next=journal.map((i,j)=>j===index?{
      ...i,state:'resolved',resolution:'dashboard_status_changed'
     }:i);
     updateData.assignment_notification_intents=JSON.stringify(next);
     updateData.assignment_intents_pending=next.some(i=>i.state==='requested');
     filter.assignment_intent_mode=row.assignment_intent_mode;
     filter.assignment_notification_intents=row.assignment_notification_intents??null;
     filter.assignment_intents_pending=row.assignment_intents_pending??null;
    }
   }
  }
  if(source==='whatsapp'){
   filter.assignment_intent_mode=row.assignment_intent_mode??null;
   filter.assignment_notification_intents=row.assignment_notification_intents??null;
   if(isChange){
    // A later admin-approved event change invalidates old buttons even if
    // this supplier was still pending on the same service.
    filter.supplier_reconfirmation_context=row.supplier_reconfirmation_context??null;
   }else if(row.assignment_intent_mode!==ASSIGNMENT_INTENT_MODE){
    // Legacy initial-assignment button identity remains unchanged.
    filter.updated_date=row.updated_date??null;
   }
  }
  if(newStatus==='rejected'&&transition.changed){
   const declined=declinedHistory(row.declined_suppliers);
   if(!declined.some(x=>x?.supplier_id===supplierId)){
    updateData.declined_suppliers=JSON.stringify([...declined,{
     supplier_id:supplierId,declined_date:new Date().toISOString(),
     reason:'',declined_by_supplier:source!=='admin'
    }]);
    // Avoid dropping a concurrent change to decline history from a manager.
    filter.declined_suppliers=row.declined_suppliers??null;
   }
  }
  // If the SDK loses the response after a committed write, do NOT replay
  // automatically here; let the inbound inbox go to needs_review.
  const saved=await entities.EventService.updateMany(filter,{$set:updateData});
  if(saved?.updated===1)return {kind:'changed',eventId:row.event_id,status:newStatus};
  if(saved?.updated!==0)throw issue('ambiguous_supplier_update',503);
 }
 throw issue('assignment_changed_concurrently',409);
}
