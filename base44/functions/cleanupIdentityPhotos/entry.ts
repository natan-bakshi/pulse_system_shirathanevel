import {createClientFromRequest} from 'npm:@base44/sdk@0.8.50';
import {readAll} from '../../shared/eventReadiness.ts';
import {photoExpired} from '../../shared/clientIdentityRules.js';
import {clearedPhoto,deletePhotoFile} from '../../shared/identityPhoto.ts';

// Daily: erases ID photos one year after their event. The identity numbers stay.
export default async function(req:Request):Promise<Response>{
 try{
  const client=createClientFromRequest(req);
  const user=await client.auth.me().catch(()=>null);
  if(user?.role!=='admin')return Response.json({error:'Forbidden'},{status:403});
  const service=client.asServiceRole,db=service.entities;
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const rows=(await readAll(db.ClientIdentity)).filter((row:any)=>row.image_uri);
  const events=new Map<string,any>();
  const result={checked:rows.length,deleted:0,failed:0};
  for(const row of rows){
   try{
    if(!events.has(row.event_id))events.set(row.event_id,(await db.Event.filter({id:row.event_id},'id',1))[0]||null);
    // A deleted event leaves no photo behind. An event without a date is not expired.
    const event=events.get(row.event_id);
    if(event&&!photoExpired(event.event_date,today))continue;
    await db.ClientIdentity.update(row.id,clearedPhoto);
    await deletePhotoFile(service,row);
    result.deleted++;
   }catch{result.failed++;}
  }
  if(result.failed)console.error('[IdentityPhotos] failed rows:',result.failed);
  return Response.json(result,{status:result.failed?500:200});
 }catch{
  console.error('[IdentityPhotos] cleanup failed');
  return Response.json({error:'cleanup failed'},{status:500});
 }
}
