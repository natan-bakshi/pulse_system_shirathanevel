// Cloudflare Free Workers AI translation draft service.
// Not enabled in Pulse until an owner-controlled Access account is connected.
import {jwtVerify,createRemoteJWKSet} from 'jose';
import {DurableObject} from 'cloudflare:workers';
// Keep models on a reviewed allowlist; experiment on synthetic text before switching.
const APPROVED_MODEL_IDS=new Set([
 '@cf/google/gemma-4-26b-a4b-it',
 '@cf/mistralai/mistral-small-3.1-24b-instruct'
]);
const DEFAULT_MODEL='@cf/google/gemma-4-26b-a4b-it';
const KINDS=new Set([
 'service_name','service_description','package_name','package_description',
 'quote_intro','quote_terms','quote_notes','event_name','event_location',
 'event_notes','client_notes','custom_title','concept','schedule_activity','schedule_notes'
]);
const DAILY_LIMIT=30;
const MAX_SOURCE_LENGTH=2500;
const hdr=origin=>({
 'Access-Control-Allow-Origin':origin,
 'Access-Control-Allow-Methods':'POST, OPTIONS',
 'Access-Control-Allow-Headers':'Content-Type',
 'Access-Control-Allow-Credentials':'true',
 'Cache-Control':'no-store','Vary':'Origin','X-Content-Type-Options':'nosniff'
});
const response=(body,status,origin)=>new Response(JSON.stringify(body),{
 status,headers:{...hdr(origin),'Content-Type':'application/json;charset=utf-8'}
});
const tokens=(s,re)=>(String(s||'').match(re)||[]).sort().join('|');
const structuralMarkup=s=>(String(s||'').match(/<[^>]*>/g)||[]).join('|');
const renderedText=s=>String(s||'').replace(/<!--[\s\S]*?-->/g,'')
 .replace(/<[^>]*>/g,' ')
 .replace(/\[[^\[\]<>]{1,150}\]/g,' ')
 .replace(/\{\{[^{}]+\}\}/g,' ')
 .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi,(_match,hex,decimal)=>{
  const value=parseInt(hex||decimal,hex?16:10);
  return value>0&&value<=0x10ffff?String.fromCodePoint(value):'';
 });
// Exact Hebrew source markers guard distinct place names and religious terminology.
// Never silently replace the user's wording with a guessed place or ceremony.
const GLOSSARY_GUARDS=[
 {source:/שער האשפות/u,target:/\bDung Gate\b/i},
 {source:/שער ציון/u,target:/\bZion Gate\b/i},
 {source:/רחבת הכותל/u,target:/\bWestern Wall Plaza\b/i},
 {source:/הרובע היהודי/u,target:/\bJewish Quarter\b/i},
 {source:/מעלה אדומים/u,target:/\bMa['’]?ale Adumim\b/i},
 {source:/חתן\s+ה?בר[\s-]*ה?מצווה/u,target:/\bBar Mitzvah (?:celebrant|boy)\b/i},
 {source:/ברכת כהנים/u,target:/\b(?:Birkat Kohanim|Priestly Blessing)\b/i},
 {source:/הנחת תפילין/u,target:/\b(?:tefillin|phylacteries)\b/i}
];
const unresolvedSource=s=>/(?:לא (?:ברור|בטוח|סגור|ידוע)|עוד לא (?:סגרנו|סגור|ידוע)|לא סגרנו|צריך לברר|לא זוכר|לא בטוחים)/u.test(renderedText(s));
function validTranslation(source,value){
 if(typeof value!=='string'||!value.trim()||value.length>6000)return false;
 if(/<\s*(script|style|iframe|object|embed|form)\b|\bon\w+\s*=|javascript\s*:/i.test(source+' '+value))return false;
 // Protected lookup IDs can contain Hebrew in [brackets], but visible prose cannot.
 if(/[\u0590-\u05ff]/.test(renderedText(value)))return false;
 if(GLOSSARY_GUARDS.some(guard=>guard.source.test(renderedText(source))&&!guard.target.test(renderedText(value))))return false;
 if(/חתן\s+ה?בר[\s-]*ה?מצווה/u.test(renderedText(source))&&/\bgroom\b/i.test(renderedText(value)))return false;
 // Keep markup order, not merely an unordered bag of tags.
 if(structuralMarkup(source)!==structuralMarkup(value))return false;
 const visible=s=>s.replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ');
 const number=/\d+(?:[.,/]\d+)*(?:%|-\d+(?:[.,/]\d+)*)?/g;
 if(tokens(visible(source),number)!==tokens(visible(value),number))return false;
 if(tokens(source,/https?:\/\/[^\s"'<>]+/g)!==tokens(value,/https?:\/\/[^\s"'<>]+/g))return false;
 if(tokens(source,/\{\{?[^{}]+\}\}?/g)!==tokens(value,/\{\{?[^{}]+\}\}?/g))return false;
 if(tokens(source,/\[[^\[\]<>]{1,150}\]/g)!==tokens(value,/\[[^\[\]<>]{1,150}\]/g))return false;
 return true;
}
let jwks=null,teamCached='';
async function authenticatedSubject(request,env){
 const team=String(env.ACCESS_TEAM||'').trim();
 const audience=String(env.ACCESS_AUD||'').trim();
 const approved=String(env.ALLOWED_EMAILS||'').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean);
 if(!/^[a-z0-9-]+$/.test(team)||!audience||!approved.length)throw Error('Access not configured');
 let token=request.headers.get('Cf-Access-Jwt-Assertion')||'';
 if(!token)token=(request.headers.get('Cookie')||'').match(/(?:^|;\s*)CF_Authorization=([^;]+)/)?.[1]||'';
 if(!token)throw Error('Cloudflare Access token missing');
 if(team!==teamCached||!jwks){
  teamCached=team;
  jwks=createRemoteJWKSet(new URL('https://'+team+'.cloudflareaccess.com/cdn-cgi/access/certs'));
 }
 const {payload}=await jwtVerify(token,jwks,{
  issuer:'https://'+team+'.cloudflareaccess.com',
  audience,algorithms:['RS256']
 });
 const email=String(payload.email||'').toLowerCase();
 if(!approved.includes(email)||!payload.sub)throw Error('User not approved');
 return String(payload.sub);
}
// One object coordinates this application's small free-tier translation budget.
// Its SQLite transaction covers both the account-wide and individual limits.
export class TranslationQuota extends DurableObject {
 constructor(ctx,env){
  super(ctx,env);
  this.ctx.storage.sql.exec(
   'CREATE TABLE IF NOT EXISTS daily_usage (day TEXT NOT NULL, subject TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(day,subject))'
  );
 }
 async reserve(subjectHash){
  if(!/^[a-f0-9]{64}$/.test(subjectHash))throw Error('Invalid quota subject');
  const day=new Date().toISOString().slice(0,10);
  const sql=this.ctx.storage.sql;
  return this.ctx.storage.transactionSync(()=>{
   const account=sql.exec('SELECT used FROM daily_usage WHERE day=? AND subject=?',day,'account').toArray()[0]?.used||0;
   const personal=sql.exec('SELECT used FROM daily_usage WHERE day=? AND subject=?',day,subjectHash).toArray()[0]?.used||0;
   if(account>=DAILY_LIMIT||personal>=DAILY_LIMIT)return {allowed:false,remaining:0};
   for(const subject of ['account',subjectHash])
    sql.exec('INSERT INTO daily_usage(day,subject,used) VALUES(?,?,1) ON CONFLICT(day,subject) DO UPDATE SET used=used+1',day,subject);
   // Keep only the last seven UTC days. No raw email, customer text or IP is stored.
   const cutoff=new Date(Date.now()-7*86400000).toISOString().slice(0,10);
   sql.exec('DELETE FROM daily_usage WHERE day<?',cutoff);
   return {allowed:true,remaining:Math.min(DAILY_LIMIT-account-1,DAILY_LIMIT-personal-1)};
  });
 }
}
async function takeQuota(env,subject){
 if(!env.QUOTA?.getByName)throw Error('Strong quota store missing');
 const bytes=new TextEncoder().encode(subject);
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)))
  .map(v=>v.toString(16).padStart(2,'0')).join('');
 const result=await env.QUOTA.getByName('pulse-english-drafts-account-v1').reserve(hash);
 if(typeof result?.allowed!=='boolean'||!Number.isInteger(result.remaining)||
    result.remaining<0||result.remaining>=DAILY_LIMIT)throw Error('Invalid quota result');
 return result;
}
const PROMPT=[
 'You translate Hebrew for Shirat HaNevel, a Jerusalem-based Bar Mitzvah event producer.',
 'Produce idiomatic, polished and accurate natural English, not word-for-word calques.',
 'Preserve every fact, negation, exception, condition, order of events, liability and commitment.',
 'Never invent an event location, service, promise, payment condition, religious practice or legal consequence.',
 'Preserve every number, date, currency, percentage, URL, protected placeholder and HTML tag or attribute exactly.',
 'If input contains HTML, translate text nodes only and leave every tag and attribute in its exact place.',
 'Translate conversational, fragmented or mistyped Hebrew by intended meaning only when genuinely unambiguous.',
 'Do not silently repair conflicting times, unclear venue names, missing specifics or disputed obligations.',
 'Use standard Jewish terms: Bar Mitzvah celebrant (NEVER groom), Bat Mitzvah celebrant,',
 'aliyah to the Torah, Torah reading, Shacharit morning prayers, Mincha afternoon prayers,',
 'Birkat Kohanim (Priestly Blessing), tefillin (phylacteries), tallit (prayer shawl),',
 'shofar (ram horn), chuppah (ceremonial canopy), and a Torah procession.',
 'A chuppah in a Bar Mitzvah procession does NOT imply a wedding.',
 'Place names: Shaar HaAshpot = Dung Gate; Shaar Tzion = Zion Gate;',
 'HaKotel HaMaaravi = the Western Wall; Rechavat HaKotel = the Western Wall Plaza;',
 'HaRova HaYehudi = the Jewish Quarter; Maale Adumim = Maale Adumim.',
 'Keep Shirat HaNevel spelled exactly. Never guess personal name transliterations.',
 'Israeli colloquial language: bli balta(m) = unforeseen change, not a fabricated etymology;',
 'naase sameach = create a festive atmosphere, not "make joy".',
 'English legal register: deposit, non-refundable except when, only after written approval;',
 'preserve the precise scope of refunds, cancellations, VAT and additional charges.',
 'If a name, place, time, obligation or colloquial idiom cannot be faithfully understood,',
 'return an empty translation and needsClarification=true; do NOT guess.',
 'Return ONLY JSON: {"translation":"English text","needsClarification":false}.',
 'No reasoning, explanations, markdown, side notes or additional keys.'
].join(' ');
export const __test={validTranslation,takeQuota,unresolvedSource};
export default {
 async fetch(request,env){
  const allow=String(env.ALLOWED_ORIGIN||'https://pulse-system.base44.app');
  const pathname=new URL(request.url).pathname;
  // Owner opens this address in a first-party tab to complete Access login.
  // It never accepts content, invokes AI or returns any user identifiers.
  if(request.method==='GET'&&pathname==='/connect'&&!request.headers.get('Origin')){
   try{await authenticatedSubject(request,env);}
   catch{return new Response('Cloudflare Access authorization required.',{
    status:401,headers:{'Content-Type':'text/plain;charset=utf-8','Cache-Control':'no-store'}
   });}
   return new Response('Translator access verified. Return to Pulse and retry the AI draft.',{
    status:200,headers:{'Content-Type':'text/plain;charset=utf-8','Cache-Control':'no-store'}
   });
  }
  if(request.headers.get('Origin')!==allow)return response({error:'Origin not authorized'},403,allow);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:hdr(allow)});
  if(request.method!=='POST'||pathname!=='/translate')
   return response({error:'Not found'},404,allow);
  if(!env.AI?.run)return response({error:'AI service is not configured'},503,allow);
  const model=String(env.TRANSLATION_MODEL||DEFAULT_MODEL);
  if(!APPROVED_MODEL_IDS.has(model))return response({error:'Translator model not permitted'},503,allow);
  if(!(request.headers.get('Content-Type')||'').startsWith('application/json'))
   return response({error:'JSON required'},415,allow);
  if(Number(request.headers.get('Content-Length')||0)>10000)
   return response({error:'Payload too large'},413,allow);
  let subject;
  try{subject=await authenticatedSubject(request,env);}
  catch{return response({error:'Cloudflare Access authentication required'},401,allow);}
  let body;
  try{body=await request.json();}
  catch{return response({error:'Invalid JSON'},400,allow);}
  if(!body||typeof body!=='object'||Array.isArray(body)||
    Object.keys(body).some(key=>!['source','kind'].includes(key))||
    !KINDS.has(body.kind)||typeof body.source!=='string'||
    !body.source.trim()||body.source.length>MAX_SOURCE_LENGTH||
    !/[\u0590-\u05ff]/.test(body.source))
     return response({error:'Unsupported Hebrew input'},400,allow);
  if(unresolvedSource(body.source))
   return response({error:'Source contains unresolved event details; clarify Hebrew before translating.'},422,allow);
  let quota;
  try{quota=await takeQuota(env,subject);}
  catch{return response({error:'Free usage tracking unavailable'},503,allow);}
  if(!quota.allowed)return response({error:'Daily free translation quota reached'},429,allow);
  try{
   const result=await env.AI.run(model,{
    messages:[{role:'system',content:PROMPT},
      {role:'user',content:'Type: '+body.kind+'\nHebrew source:\n'+body.source}],
    ...(model===DEFAULT_MODEL?{response_format:{type:'json_object'},chat_template_kwargs:{enable_thinking:false}}:{}),
    temperature:0.1,max_completion_tokens:1200
   },{rejectIfBusy:true});
   const raw=result?.choices?.[0]?.message?.content??result?.response;
   let parsed;
   try{
    // Some models wrap otherwise valid JSON in a single markdown fence.
    // Accept only a whole-document JSON fence; no extra commentary or text.
    if(typeof raw==='string'){
     const text=raw.trim();
     const fenced=text.match(/^\`\`\`(?:json)?\s*([\s\S]*?)\s*\`\`\`$/i);
     parsed=JSON.parse(fenced?fenced[1]:text);
    }else parsed=raw;
   }catch{return response({error:'Invalid AI output'},502,allow);}
   if(!parsed||typeof parsed!=='object'||Array.isArray(parsed)||
      Object.keys(parsed).some(key=>!['translation','needsClarification'].includes(key))||
      typeof parsed.needsClarification!=='boolean')
    return response({error:'Model returned an unreviewable draft'},422,allow);
   if(parsed.needsClarification)
    return response({error:'Source wording is ambiguous. Clarify the Hebrew manually before translating.'},422,allow);
   if(!validTranslation(body.source,parsed.translation))
    return response({error:'Draft failed source integrity checks'},422,allow);
   return response({translation:parsed.translation,kind:body.kind,
    approved:false,reviewRequired:true,remainingToday:quota.remaining},200,allow);
  }catch{return response({error:'Free translation temporarily unavailable'},503,allow);}
 }
};
