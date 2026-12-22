import {createClientFromRequest} from 'npm:@base44/sdk@0.8.48';
import {loadAccountStatement,accountStatementText,accountStatementHtml,statementRevision} from '../../shared/accountStatement.js';

const reply=(error,status)=>Response.json({error},{status,headers:{'Cache-Control':'no-store'}});
function encodePdf(bytes){
 const parts=[];
 for(let i=0;i<bytes.length;i+=8192)parts.push(String.fromCharCode(...bytes.subarray(i,i+8192)));
 return btoa(parts.join(''));
}

// Only an authorized administrator may generate a customer account statement.
// Neither preview nor PDF writes any entity or initiates/sends a payment.
export default async function(req:Request):Promise<Response>{
 try{
  if(req.method!=='POST')return reply('Method not allowed',405);
  const client=createClientFromRequest(req);
  const user=await client.auth.me().catch(()=>null);
  if(!user)return reply('Unauthorized',401);
  if(user.role!=='admin')return reply('Forbidden',403);
  const {eventId,action='preview',revision,language='he'}=await req.json().catch(()=>({}));
  if(typeof eventId!=='string'||!/^[A-Za-z0-9_\-:.]{1,64}$/.test(eventId)||!['preview','pdf'].includes(action)||!['he','en'].includes(language))return reply('Invalid request',400);
  const model=await loadAccountStatement(client,eventId,language).catch(e=>{if(e.status===404)return null;throw e;});
  if(!model)return reply('Event not found',404);
  const currentRevision=await statementRevision(model);
  if(action==='preview')return Response.json({revision:currentRevision,text:accountStatementText(model),
   currency:model.currency,summary:model.summary,asOf:model.asOf,linkState:model.linkState,hasBankDetails:!!model.bankDetails,bankTranslationMissing:model.bankTranslationMissing,language:model.language},{headers:{'Cache-Control':'no-store'}});
  if(revision!==currentRevision)return reply('ACCOUNT_STATEMENT_CHANGED',409);
  const apiKey=Deno.env.get('API2PDF_API_KEY');
  if(!apiKey)return reply('PDF service unavailable',503);
  const fileName='account-statement-'+eventId+'-'+language+'.pdf';
  const response=await fetch('https://v2.api2pdf.com/chrome/html',{method:'POST',signal:AbortSignal.timeout(45000),
   headers: {'Authorization':apiKey,'Content-Type':'application/json'},
   body:JSON.stringify({html:accountStatementHtml(model),inlinePdf:true,fileName,options:{printBackground:true,preferCSSPageSize:true,displayHeaderFooter:false,marginTop:'0',marginBottom:'0',marginLeft:'0',marginRight:'0'}})});
  if(!response.ok)return reply('Could not generate PDF',502);
  const result=await response.json();
  if(typeof result?.pdf!=='string'||!result.pdf.startsWith('https://'))return reply('Could not generate PDF',502);
  // Do not publish a durable URL to the customer's account data. Return only
  // the PDF bytes to the administrator, using the existing PDF provider.
  const download=await fetch(result.pdf,{signal:AbortSignal.timeout(30000)});
  if(!download.ok)return reply('Could not download PDF',502);
  const size=Number(download.headers.get('content-length')||0);
  if(size>6*1024*1024)return reply('PDF too large',502);
  const bytes=new Uint8Array(await download.arrayBuffer());
  if(bytes.length<5||bytes.length>6*1024*1024||String.fromCharCode(...bytes.subarray(0,5))!=='%PDF-')return reply('Invalid PDF',502);
  return Response.json({pdfBase64:encodePdf(bytes),fileName,revision:currentRevision},{headers:{'Cache-Control':'no-store'}});
 }catch(error){
  if(error?.code==='ENGLISH_TRANSLATION_INCOMPLETE')return Response.json({error:'English statement requires reviewed translations',code:error.code,fields:error.fields,samples:error.samples||[]},{status:422,headers:{'Cache-Control':'no-store'}});
  // Never log financial rows, bank instructions or hosted links.
  console.error('[EventAccountStatement] request failed');return reply('Could not prepare account statement',500);
 }
}
