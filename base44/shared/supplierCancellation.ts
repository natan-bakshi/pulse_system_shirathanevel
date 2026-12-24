import {canonicalAssignmentUpdatedDate} from './assignmentWhatsApp.ts';
import {getJerusalemParts} from './quietHours.ts';

// Which suppliers must hear that their assignment was cancelled, and whether
// another server path already told them. No provider access and no writes.
const CLOSED=new Set(['rejected','cancelled']);
const APPROVED=new Set(['approved','confirmed']);
const NOTICE_KEY=/^assignment-transition-v1:(?:date_cancel|arrival_cancel|event_cancel):/;
const FALLBACK_WINDOW_MS=10*60*1000;

export function parseAssignedIds(raw:any):string[]{
 try{
  const value=typeof raw==='string'?JSON.parse(raw||'[]'):raw;
  return Array.isArray(value)?[...new Set(value.filter(id=>typeof id==='string'&&id))]:[];
 }catch{return [];}
}
export function parseAssignmentMap(raw:any):Record<string,any>{
 try{
  const value=typeof raw==='string'?JSON.parse(raw||'{}'):raw;
  return value&&typeof value==='object'&&!Array.isArray(value)?value:{};
 }catch{return {};}
}
export const isActiveAssignment=(status:any)=>!CLOSED.has(String(status||'pending'));

// approved: had confirmed. Pending suppliers already received a request, so
// they are told too. A supplier who declined is never told "cancelled".
// An administrator turning a confirmed assignment into rejected is a
// cancellation; pending -> rejected only records the supplier's own answer.
export function cancelledAssignments({removedIds=[],changes=[],previousStatuses={},declinedBySupplier=(_id:string)=>false}:{
 removedIds?:string[];changes?:{id:string;status:any;old_status:any}[];
 previousStatuses?:Record<string,any>;declinedBySupplier?:(id:string)=>boolean;
}):{id:string;approved:boolean}[]{
 const result=new Map<string,boolean>();
 for(const id of removedIds)
  if(isActiveAssignment(previousStatuses[id]))result.set(id,APPROVED.has(previousStatuses[id]));
 for(const change of changes)
  if(CLOSED.has(change.status)&&APPROVED.has(change.old_status)&&!declinedBySupplier(change.id))
   result.set(change.id,true);
 return [...result].map(([id,approved])=>({id,approved}));
}

export function isUpcomingEvent(event:any,now=new Date()):boolean{
 if(!event||event.status==='completed')return false;
 const date=/^\d{4}-\d{2}-\d{2}/.exec(String(event.event_date||''))?.[0];
 if(!date)return true;
 const p=getJerusalemParts(now);
 return date>=p.year+'-'+String(p.month).padStart(2,'0')+'-'+String(p.day).padStart(2,'0');
}

const time=(value:any)=>Date.parse(canonicalAssignmentUpdatedDate(value));
// The event-level flows enqueue first and clear the assignment afterwards, so
// their message is newer than the last change of the assignment row.
// An unknown outcome counts as told: it must never be sent again blindly.
export function hasCancellationNotice(jobs:any[],row:{id?:string;updated_date?:any},now=Date.now()):boolean{
 const changed=time(row?.updated_date);
 const since=Number.isFinite(changed)?changed:now-FALLBACK_WINDOW_MS;
 return (jobs||[]).some(job=>NOTICE_KEY.test(String(job?.idempotency_key||''))&&
  (!job.event_service_id||job.event_service_id===row?.id)&&
  !['failed','cancelled','expired'].includes(job.status)&&time(job.created_date)>=since);
}
export function findCancellationJobs(db:any,eventId:string,supplierId=''):Promise<any[]>{
 return db.WhatsAppOutbox.filter({source_id:eventId,
  source_type:{$in:['assignment_cancel','arrival_time_change']},
  ...(supplierId?{supplier_id:supplierId}:{})},'-created_date',supplierId?5:200);
}
