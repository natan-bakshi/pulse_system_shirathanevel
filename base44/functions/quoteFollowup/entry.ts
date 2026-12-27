import {createClientFromRequest} from 'npm:@base44/sdk@0.8.52';
import { withRateLimitRetry } from '../../shared/rateLimitRetry.ts';
import {getClientContacts} from '../../shared/eventFields.js';
import {parseWhatsAppPhone} from '../../shared/whatsappPhone.ts';
import {config,sendQuote} from '../../shared/quoteFollowup.ts';
import {enqueueWhatsApp} from '../../shared/whatsappOutbox.ts';
import {resolveWhatsAppProvider} from '../../shared/whatsappProviderConfig.ts';
Deno.serve(async req=>{
 if(req.method!=='POST')return new Response(null,{status:405});
 try{
  const client=withRateLimitRetry(createClientFromRequest(req)),user=await client.auth.me().catch(()=>null);
  if(user?.role!=='admin')return new Response(null,{status:403});
  const input=await req.json(),db=client.asServiceRole.entities;
  if(!/^[a-zA-Z0-9_-]{3,100}$/.test(input.eventId))return new Response(null,{status:400});
  const e=await db.Event.get(input.eventId);
  if(!e||e.status!=='quote'||!await config(db)||await resolveWhatsAppProvider(client)!=='green')
    return Response.json({available:false});
  if(input.action==='contacts')return Response.json({available:true,contacts:getClientContacts(e).map(c=>({
   name:c.name,chat:parseWhatsAppPhone(c.phone).chatId,phone:c.phone
  })).filter(c=>c.chat)});
  if(input.action!=='send')return new Response(null,{status:400});
  return Response.json({queued:await sendQuote(client,enqueueWhatsApp,e,input,Deno.env.get('GREEN_API_INSTANCE_ID')||'')});
 }catch{return Response.json({error:'Check quote history and outbox before retrying'},{status:503});}
});
