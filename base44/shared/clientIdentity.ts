import {getEventContacts} from './eventFields.js';
import {readAll} from './eventReadiness.ts';
import {findContact,findIdentityRow,normalizeIdentity,pickIdentity,identityInvalidMessage,identityRequiredMessage} from './clientIdentityRules.js';

// Identity numbers live only in the admin-only ClientIdentity entity. Never copy them to
// Event or to contact custom fields: suppliers and clients receive parts of those records.
export class IdentityError extends Error{status:number;constructor(message:string,status=400){super(message);this.name='IdentityError';this.status=status;}}
export const identityRows=(db:any,eventId:string)=>readAll(db.ClientIdentity,{event_id:eventId});

export async function defaultIdentity(db:any,event:any,payer:any={}){
 return event?.id?pickIdentity(await identityRows(db,event.id),getEventContacts(event),payer):null;
}
// Typed number first, then the default on file. Throws when a number is required and missing.
export async function documentIdentity(db:any,{event=null,payer={},number='',type='il',required=false}:any){
 if(String(number||'').trim()){
  const typed=normalizeIdentity(number,type==='passport'?'passport':'il');
  if(typed)return typed;
  if(required)throw new IdentityError(identityInvalidMessage);
  // Below the threshold keep accepting whatever the office typed, as before.
  return {number:String(number).trim().slice(0,30),type:type==='passport'?'passport':'il'};
 }
 let found:any=null;
 try{found=await defaultIdentity(db,event,payer);}catch(error){if(required)throw error;}
 if(!found&&required)throw new IdentityError(identityRequiredMessage);
 return found?{number:found.number,type:found.type}:null;
}
export async function saveContactIdentity(db:any,event:any,person:any,patch:any){
 const contacts=getEventContacts(event),contact=findContact(contacts,person);
 if(!contact)throw new IdentityError('איש הקשר לא נמצא באירוע. יש לשמור את האירוע ולנסות שוב',404);
 const row:any=findIdentityRow(await identityRows(db,event.id),contact,contacts);
 const data={...patch,event_id:event.id,contact_id:contact.id||'',contact_name:String(contact.name||''),phone:String(contact.phone||'')};
 return row?db.ClientIdentity.update(row.id,data):db.ClientIdentity.create(data);
}
// Caller holds the agreement lock. A number that differs from the office's is kept beside it, never over it.
export async function recordSignerIdentity(db:any,event:any,signer:any,identity:any,agreementId:string){
 const contacts=getEventContacts(event),contact:any=findContact(contacts,signer);
 const rows:any[]=await identityRows(db,event.id);
 const row=rows.find(r=>r.agreement_id===agreementId)||findIdentityRow(rows,contact,contacts);
 const signed={signed_id_number:identity.number,signed_id_type:identity.type,signed_name:signer.name,signed_at:new Date().toISOString(),agreement_id:agreementId};
 return row?db.ClientIdentity.update(row.id,signed):db.ClientIdentity.create({event_id:event.id,
  contact_id:contact?.id||'',contact_name:String(contact?.name||signer.name),phone:String(contact?.phone||signer.phone||''),...signed});
}
