import {formatEventContacts} from './eventContacts.ts';
import {readAll} from './eventReadiness.ts';
import {withLegacySupplierReplyRevisions,LEGACY_SUPPLIER_REPLY_FIELD} from './legacySupplierReplyRevisions.ts';
import {renderAssignmentWhatsApp,supplierTargetChatId} from './assignmentWhatsApp.ts';
import {assignmentTransitionWhatsAppKey} from './assignmentTransitionWhatsApp.ts';
import {isInQuietHours,getQuietHoursEndTime} from './quietHours.ts';
import {sendWhatsAppToChat,toChatId} from './whatsappSend.ts';
import {isWhatsAppEnqueueConfirmed} from './whatsappReceipt.ts';
import {createNotificationCore} from './notificationCore.ts';
import {parseAssignedIds,parseAssignmentMap,isActiveAssignment,hasCancellationNotice,
 findCancellationJobs} from './supplierCancellation.ts';

export const SUPPLIER_CANCELLATION_APPROVAL='SUPPLIER_CANCELLATION_APPROVAL_REQUIRED';

// Cancelling an event with assigned suppliers needs the administrator's
// approval of the exact supplier list. Order: queue every notice, clear the
// assignments, and only then may the caller mark the event as cancelled.
// A queue failure changes nothing, and a retry reuses the same message keys.
// The caller has already verified an administrator.
export async function prepareEventCancellation(client:any,event:any,approvedIds:any):Promise<
 {ok:true;queued:number;notNotified:string[]}|{ok:false;response:any}>{
 const db=client.asServiceRole.entities;
 const rows=(await readAll(db.EventService,{event_id:event.id})).filter((row:any)=>!row.is_external);
 const assigned=new Map<string,{rows:any[];approved:boolean}>();
 for(const row of rows){
  const statuses=parseAssignmentMap(row.supplier_statuses);
  for(const id of parseAssignedIds(row.supplier_ids)){
   if(!isActiveAssignment(statuses[id]))continue;
   const entry=assigned.get(id)||{rows:[],approved:false};
   entry.rows.push(row);
   entry.approved=entry.approved||['approved','confirmed'].includes(statuses[id]);
   assigned.set(id,entry);
  }
 }
 if(!assigned.size)return {ok:true,queued:0,notNotified:[]};

 const ids=[...assigned.keys()];
 const suppliers=new Map((await readAll(db.Supplier,{id:{$in:ids}})).map((s:any)=>[s.id,s]));
 const name=(id:string)=>String(suppliers.get(id)?.supplier_name||suppliers.get(id)?.contact_person||'ספק שנמחק');
 const approved=new Set(Array.isArray(approvedIds)?approvedIds:[]);
 if(approved.size!==ids.length||ids.some(id=>!approved.has(id)))return {ok:false,response:{
  success:false,code:SUPPLIER_CANCELLATION_APPROVAL,
  error:'לאירוע יש ספקים משובצים. נדרש אישור מנהל לשליחת הודעות ביטול ולביטול השיבוצים.',
  suppliers:ids.map(id=>({id,name:name(id),approved:assigned.get(id)!.approved}))
 }};

 // Validate every write before the first message is queued.
 const clears=[...new Set([...assigned.values()].flatMap(entry=>entry.rows))].map(row=>({id:row.id,
  patch:withLegacySupplierReplyRevisions(row,{supplier_ids:'[]',supplier_statuses:'{}',supplier_notes:'{}'})}));
 const [templates,jobs,services]=await Promise.all([
  db.NotificationTemplate.filter({is_active:true,trigger_type:'supplier_assignment_delete'}),
  findCancellationJobs(db,event.id),
  readAll(db.Service,{id:{$in:[...new Set(clears.map(c=>rows.find((r:any)=>r.id===c.id)?.service_id).filter(Boolean))]}})
 ]);
 const serviceNames=new Map(services.map((s:any)=>[s.id,s.service_name||'']));
 const quietUntil=isInQuietHours('22:00','08:00')?getQuietHoursEndTime('08:00').toISOString():'';
 let queued=0;
 const failed:string[]=[],notNotified:string[]=[];
 for(const id of ids){
  const supplier=suppliers.get(id),entry=assigned.get(id)!,row=entry.rows[0];
  const own=jobs.filter((job:any)=>job.supplier_id===id&&!job.event_service_id);
  if(entry.rows.every(r=>hasCancellationNotice(own,r))){queued++;continue;}
  let told=false;
  try{
   for(const template of templates){
    if(!supplier||!(template.target_audiences||[]).includes('supplier'))continue;
    const channels=template.allowed_channels||['push'];
    const render=(text:string)=>renderAssignmentWhatsApp(text.replace(/\{\{?event_contacts\}?\}/g,()=>formatEventContacts(event)),event,row,supplier,serviceNames.get(row.service_id)||'');
    const chatId=supplierTargetChatId(supplier,toChatId);
    const text=render(template.whatsapp_body_template||template.body_template||'');
    if(channels.includes('whatsapp')&&supplier.whatsapp_enabled!==false&&chatId&&text){
     const receipt=await sendWhatsAppToChat(chatId,text,client,{
      sourceType:'assignment_cancel',sourceId:event.id,eventServiceId:'',supplierId:id,
      quoteServiceIds:entry.rows.map(r=>r.id),
      notificationTemplateId:template.id||template.type,
      idempotencyKey:await assignmentTransitionWhatsAppKey({kind:'event_cancel',eventId:event.id,
       supplierId:id,templateId:template.id||template.type,
       // Changes whenever the supplier is assigned again, so a reopened event
       // that is cancelled again produces a new message.
       changeFingerprint:entry.rows.map(r=>r.id+'='+(parseAssignmentMap(r[LEGACY_SUPPLIER_REPLY_FIELD])[id]||'')).sort().join('|')}),
      ...(quietUntil?{availableAt:quietUntil}:{})
     });
     if(!isWhatsAppEnqueueConfirmed(receipt))throw new Error('Cancellation message was not confirmed in the queue');
     told=true;
    }
    if(channels.includes('push'))for(const email of supplier.contact_emails||[]){
     if(!email)continue;
     for(const user of await db.User.filter({email})){
      const result=await createNotificationCore(client,{target_user_id:user.id,target_user_email:user.email,
       title:render(template.title_template||''),message:render(template.body_template||''),
       template_type:template.type,related_event_id:event.id,related_supplier_id:id,
       related_event_service_id:row.id,send_push:true}).catch(()=>null);
      told=told||result?.ok===true;
     }
    }
   }
  }catch(error){
   console.error('[EventCancellation] notice not queued:',id,error instanceof Error?error.name:'unknown');
   failed.push(name(id));
   continue;
  }
  if(told)queued++;else notNotified.push(name(id));
 }
 if(failed.length)return {ok:false,response:{success:false,code:'SUPPLIER_CANCELLATION_NOT_QUEUED',
  error:'האירוע לא בוטל: הודעת הביטול לא נכנסה לתור עבור '+failed.join(', ')+'. אפשר לנסות שוב, מי שכבר נכנס לתור לא יקבל הודעה כפולה.'}};
 for(const clear of clears)await db.EventService.update(clear.id,clear.patch);
 return {ok:true,queued,notNotified};
}
