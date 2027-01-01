import {createClientFromRequest} from 'npm:@base44/sdk@0.8.50';
import {getEventContacts} from '../../shared/eventFields.js';
import {CardError} from '../../shared/storedCards.ts';
import {clearedPhoto,deletePhotoFile,openIdentityPhoto,storeIdentityPhoto} from '../../shared/identityPhoto.ts';
import {findContact,findIdentityRow,normalizeIdentity,identityInvalidMessage} from '../../shared/clientIdentityRules.js';
import {IdentityError,defaultIdentity,identityRows,saveContactIdentity} from '../../shared/clientIdentity.ts';

const reply=(body:any,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});
const person=(value:any)=>({id:String(value?.id||''),name:String(value?.name||''),phone:String(value?.phone||'')});
const visible=(row:any)=>row?{id_number:row.id_number||'',id_type:row.id_type||'il',has_image:!!row.image_uri,
 signed_id_number:row.signed_id_number||'',signed_name:row.signed_name||'',signed_at:row.signed_at||''}:null;

// Identity numbers and ID photos of the event contacts. Administrators only, for every action.
export default async function(req:Request):Promise<Response>{
 try{
  if(req.method!=='POST')return reply({error:'Method not allowed'},405);
  const client=createClientFromRequest(req);
  const user=await client.auth.me().catch(()=>null);
  if(!user)return reply({error:'Unauthorized'},401);
  if(user.role!=='admin')return reply({error:'Forbidden'},403);
  const raw=await req.text();
  if(raw.length>3000000)return reply({error:'התמונה גדולה מדי'},413);
  const body=JSON.parse(raw),service=client.asServiceRole,db=service.entities;
  if(typeof body.eventId!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(body.eventId))return reply({error:'Invalid request'},400);
  const event=(await db.Event.filter({id:body.eventId},'id',1))[0];
  if(body.action==='purge'){
   // Only after the event itself was deleted: no identity data may outlive it.
   if(event)return reply({error:'האירוע עדיין קיים'},409);
   for(const row of await identityRows(db,body.eventId)){await db.ClientIdentity.delete(row.id);await deletePhotoFile(service,row);}
   return reply({success:true});
  }
  if(!event)return reply({error:'האירוע לא נמצא'},404);
  const contacts=getEventContacts(event);
  if(body.action==='list'){
   const rows=await identityRows(db,event.id);
   const matched=contacts.map((c:any)=>findIdentityRow(rows,c,contacts));
   // A signer who is not one of the contacts is still shown to the office.
   return reply({contacts:contacts.map((c:any,i:number)=>({contact:person(c),identity:visible(matched[i])})),
    signers:rows.filter((row:any)=>row.signed_id_number&&!matched.includes(row)).map(visible)});
  }
  if(body.action==='default')return reply({identity:await defaultIdentity(db,event,person(body.payer))});
  if(body.action==='save'){
   const empty=!String(body.number||'').trim();
   const identity=empty?{number:'',type:'il'}:normalizeIdentity(body.number,body.type==='passport'?'passport':'il');
   if(!identity)throw new IdentityError(identityInvalidMessage);
   await saveContactIdentity(db,event,person(body.contact),{id_number:identity.number,id_type:identity.type,updated_by_user_id:user.id});
   return reply({success:true});
  }
  if(body.action==='upload'){
   if(!findContact(contacts,person(body.contact)))throw new IdentityError('איש הקשר לא נמצא באירוע. יש לשמור את האירוע ולנסות שוב',404);
   const previous=findIdentityRow(await identityRows(db,event.id),findContact(contacts,person(body.contact)),contacts);
   const photo=await storeIdentityPhoto(service,body.image);
   await saveContactIdentity(db,event,person(body.contact),{...photo,updated_by_user_id:user.id});
   await deletePhotoFile(service,previous);
   return reply({success:true});
  }
  if(body.action==='image'||body.action==='remove_image'){
   const row:any=findIdentityRow(await identityRows(db,event.id),findContact(contacts,person(body.contact)),contacts);
   if(!row?.image_uri)throw new IdentityError('לא נשמר צילום לאיש הקשר הזה',404);
   if(body.action==='remove_image'){
    await db.ClientIdentity.update(row.id,{...clearedPhoto,updated_by_user_id:user.id});
    await deletePhotoFile(service,row);
    return reply({success:true});
   }
   return reply({image:await openIdentityPhoto(service,row)});
  }
  return reply({error:'Invalid request'},400);
 }catch(error:any){
  if(error?.name==='IdentityError'||error instanceof CardError)return reply({error:error.message},error.status||400);
  // Never log the request: it carries identity numbers and photos.
  console.error('[ClientIdentity] request failed');
  return reply({error:'הפעולה לא הושלמה. נסו שוב.'},500);
 }
}
