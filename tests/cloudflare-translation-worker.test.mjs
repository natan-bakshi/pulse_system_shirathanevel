import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {DatabaseSync} from 'node:sqlite';

const compiled=await build({
 entryPoints:['cloudflare/translation-worker/src/index.mjs'],
 bundle:true,platform:'neutral',format:'esm',write:false,
 plugins:[{name:'mock-cloudflare-runtime',setup(plugin){
  plugin.onResolve({filter:/^(jose|cloudflare:workers)$/},args=>({path:args.path,namespace:'virtual'}));
  plugin.onLoad({filter:/./,namespace:'virtual'},args=>({contents:args.path==='jose'?[
   "export const createRemoteJWKSet=()=>({});",
   "export async function jwtVerify(token,_keys,_opts){",
   " if(!['signed-access-token','signed-access-token-2'].includes(token))throw Error('Invalid signature');",
   " return {payload:{sub:token==='signed-access-token'?'verified-subject':'second-subject',email:token==='signed-access-token'?'admin@example.com':'admin2@example.com'}};",
   "}"
  ].join('\n'):"export class DurableObject {constructor(ctx,env){this.ctx=ctx;this.env=env;}}"}));
 }}]
});
const worker=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const {validTranslation}=worker.__test;

const origin='https://pulse-system.base44.app';
function setup({email=true,output='A four-piece live band, performing for 45 minutes.'}={}){
 const db=new DatabaseSync(':memory:');
 const context={storage:{
  sql:{exec:(sql,...params)=>{
   const statement=db.prepare(sql);
   if(/^\s*SELECT\b/i.test(sql))return {toArray:()=>statement.all(...params)};
   statement.run(...params);
   return {toArray:()=>[]};
  }},
  transactionSync(callback){
   db.exec('BEGIN IMMEDIATE');
   try{const result=callback();db.exec('COMMIT');return result;}
   catch(error){db.exec('ROLLBACK');throw error;}
  }
 }};
 const quota=new worker.TranslationQuota(context,{});
 const records={get size(){return db.prepare('SELECT count(*) AS n FROM daily_usage').get().n;}};
 const calls=[];
 const env={
  ALLOWED_ORIGIN:origin,ACCESS_TEAM:'example-team',
  ACCESS_AUD:'example-audience',ALLOWED_EMAILS:email?'admin@example.com,admin2@example.com':'nobody@example.com',
  QUOTA:{getByName:()=>({reserve:subjectHash=>quota.reserve(subjectHash)})},
  AI:{run:async(model,request)=>{
   calls.push({model,request});
   return {choices:[{message:{content:JSON.stringify({translation:output,needsClarification:false})}}]};
  }}
 };
 const send=(body,config={})=>worker.default.fetch(new Request(
  'https://cloudflare.example/translate',{
   method:config.method||'POST',
   headers:{Origin:config.origin||origin,
    'Cf-Access-Jwt-Assertion':config.noToken?'':(config.token||'signed-access-token'),
    'Content-Type':'application/json'},
   body:JSON.stringify(body)
  }),env);
 return {send,env,calls,records};
}
test('integrity validation rejects changed numbers, links, HTML tags and placeholders',()=>{
 assert.equal(validTranslation('4 נגנים במשך 45 דקות','4 musicians for 45 minutes'),true);
 assert.equal(validTranslation('4 נגנים','5 musicians'),false);
 assert.equal(validTranslation('55 מקומות','55-seat vehicle'),true);
 assert.equal(validTranslation('20% מקדמה','25% deposit'),false);
 assert.equal(validTranslation('<p>שלום</p>','<p>Hello</p>'),true);
 assert.equal(validTranslation('<p>שלום</p>','<div>Hello</div>'),false);
 assert.equal(validTranslation('קישור https://a.test/xyz','Link https://b.test/xyz'),false);
 assert.equal(validTranslation('שלום {{family}}','Hello {{other}}'),false);
 assert.equal(validTranslation('שלום','<script>alert(1)</script>'),false);
});
test('protected worker requires allowed origin, access token and approved email before AI use',async()=>{
 const f=setup();
 const input={kind:'service_name',source:'4 נגנים'};
 const invalidOrigin=await f.send(input,{origin:'https://evil.test'});
 assert.equal(invalidOrigin.status,403);
 const noToken=await f.send(input,{noToken:true});
 assert.equal(noToken.status,401);
 const badToken=await f.send(input,{token:'invalid'});
 assert.equal(badToken.status,401);
 assert.equal(f.calls.length,0);
 const disallowed=setup({email:false});
 assert.equal((await disallowed.send(input)).status,401);
 assert.equal(disallowed.calls.length,0);
});
test('authorized output is a draft only and does not write business data',async()=>{
 const f=setup({output:'4 musicians'});
 const r=await f.send({kind:'service_name',source:'4 נגנים'});
 const payload=await r.json();
 assert.equal(r.status,200);
 assert.equal(payload.translation,'4 musicians');
 assert.equal(payload.approved,false);
 assert.equal(payload.reviewRequired,true);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].model,'@cf/google/gemma-4-26b-a4b-it');
 assert.equal(f.records.size,2,'only account and user quota counters are stored in SQLite');
});
test('free quota fails closed and never calls paid models',async()=>{
 const f=setup({output:'4 musicians'});
 const payload={kind:'service_name',source:'4 נגנים'};
 for(let i=0;i<30;i++)assert.equal((await f.send(payload)).status,200);
 const exhausted=await f.send(payload);
 assert.equal(exhausted.status,429);
 assert.equal(f.calls.length,30);
});
test('invalid models and untrusted inputs fail before any business output',async()=>{
 const f=setup({output:'5 musicians'});
 assert.equal((await f.send({kind:'service_name',source:'4 נגנים'})).status,422);
 assert.equal((await f.send({kind:'payment_token',source:'4 נגנים'})).status,400);
 assert.equal((await f.send({kind:'service_name',source:'4 נגנים',role:'admin'})).status,400);
 assert.equal(f.calls.length,1);
});
test('missing atomic quota store disables service, never bypasses the quota gate',async()=>{
 const f=setup();delete f.env.QUOTA;
 assert.equal((await f.send({kind:'service_name',source:'4 נגנים'})).status,503);
 assert.equal(f.calls.length,0);
});
test('manual Access login check is read-only, requires verified identity and has no CORS leak',async()=>{
 const f=setup();
 const url='https://cloudflare.example/connect';
 const unauthenticated=await worker.default.fetch(new Request(url),f.env);
 assert.equal(unauthenticated.status,401);
 const request=new Request(url,{headers:{'Cf-Access-Jwt-Assertion':'signed-access-token'}});
 const allowed=await worker.default.fetch(request,f.env);
 assert.equal(allowed.status,200);
 assert.match(await allowed.text(),/access verified/i);
 assert.equal(allowed.headers.get('Cache-Control'),'no-store');
 assert.equal(allowed.headers.get('Access-Control-Allow-Origin'),null);
 assert.equal(f.calls.length,0);
 assert.equal(f.records.size,0);
 const forbidden=await worker.default.fetch(new Request(url,{
  headers:{Origin:'https://evil.test','Cf-Access-Jwt-Assertion':'signed-access-token'}
 }),f.env);
 assert.equal(forbidden.status,403);
});
test('reviewed drafts must preserve protected lookup IDs, ordered markup and English-only visible text',()=>{
 assert.equal(validTranslation(
  '<p>שלום</p><ul><li>ברוכים</li></ul>',
  '<p>Welcome</p><ul><li>Friends</li></ul>'),true);
 assert.equal(validTranslation(
  '<p>שלום</p><ul><li>ברוכים</li></ul>',
  '<ul><li>Friends</li></ul><p>Welcome</p>'),false,
  'Reordering tags changes layout even if every tag is still present');
 assert.equal(validTranslation('אירוע [סוג_האירוע_123]',
   'Event [סוג_האירוע_123]'),true,'Opaque IDs are not translated');
 assert.equal(validTranslation('אירוע [סוג_האירוע_123]',
   'Event [event_type_123]'),false,'Opaque lookup IDs must not change');
 assert.equal(validTranslation('<p>שלום</p>','<p>Welcome שלום</p>'),false);
 assert.equal(validTranslation('<p>שלום</p>','<p>Welcome &#x5E9;&#x5DC;&#x5D5;&#x5DD;</p>'),false,
  'Entity-encoded Hebrew still renders as Hebrew');
 assert.equal(validTranslation('שלום','<p>Hello</p>'),false);
});
test('only Hebrew source is submitted for AI and model failures remain fail-closed',async()=>{
 const f=setup();
 assert.equal((await f.send({kind:'service_name',source:'Plain English'})).status,400);
 assert.equal(f.calls.length,0);
 f.env.AI.run=async()=>({choices:[{message:{content:'not JSON'}}]});
 const malformed=await f.send({kind:'service_name',source:'שלושה נגנים'});
 assert.equal(malformed.status,502);
 const objectOutput=setup();
 objectOutput.env.AI.run=async()=>({response:{translation:'Three musicians',needsClarification:false}});
 assert.equal((await objectOutput.send({kind:'service_name',source:'שלושה נגנים'})).status,200);
 const unexpected=setup();
 unexpected.env.AI.run=async()=>({response:{translation:'Three musicians',needsClarification:false,action:'save automatically'}});
 assert.equal((await unexpected.send({kind:'service_name',source:'שלושה נגנים'})).status,422);
});
test('ambiguous or unreviewable AI output blocks the document draft without saving',async()=>{
 const f=setup({output:'A Bar Mitzvah celebrant'});
 f.env.AI.run=async()=>({response:{translation:'',needsClarification:true}});
 const response=await f.send({kind:'event_notes',source:'העלייה עוד לא סגורה'});
 assert.equal(response.status,422);
 assert.match((await response.json()).error,/(?:ambiguous|unresolved)/i);
 const missing=setup();
 missing.env.AI.run=async()=>({response:{translation:'A Bar Mitzvah celebrant'}});
 assert.equal((await missing.send({kind:'event_notes',source:'חתן בר מצווה'})).status,422);
 const ok=setup();
 ok.env.AI.run=async()=>({response:{translation:'Bar Mitzvah celebrant',needsClarification:false}});
 const good=await ok.send({kind:'event_notes',source:'חתן בר מצווה'});
 assert.equal(good.status,200);
 assert.equal((await good.json()).approved,false);
});
test('place names and Jewish terms have spelling guards, while unknown source facts block before AI',async()=>{
 assert.equal(validTranslation('תהלוכה משער האשפות','Procession from Dung Gate'),true);
 assert.equal(validTranslation('תהלוכה משער האשפות','Procession from Shaar HaAfshat'),false);
 assert.equal(validTranslation('שער ציון ולא שער האשפות','Zion Gate, not Dung Gate'),true);
 assert.equal(validTranslation('שער ציון ולא שער האשפות','Zion Gate, not Zion Gate'),false);
 assert.equal(validTranslation('חתן בר המצווה','The Bar Mitzvah celebrant'),true);
 assert.equal(validTranslation('חתן בר המצווה','The groom'),false);
 assert.equal(validTranslation('ברכת כהנים','Birkat Kohanim'),true);
 assert.equal(validTranslation('ברכת כהנים','The blessings'),false);
 const f=setup();
 const ambiguous=await f.send({kind:'event_notes',source:'עוד לא סגרנו איזה שער יהיה'});
 assert.equal(ambiguous.status,422);
 assert.match((await ambiguous.json()).error,/unresolved/i);
 assert.equal(f.calls.length,0);
 assert.equal(f.records.size,0,'Unresolved input must never reach the quota or AI');
});
test('reviewed model switch can select Mistral without client-side model override',async()=>{
 const f=setup({output:'Three musicians'});
 f.env.TRANSLATION_MODEL='@cf/mistralai/mistral-small-3.1-24b-instruct';
 const response=await f.send({kind:'service_name',source:'שלושה נגנים'});
 assert.equal(response.status,200);
 assert.equal(f.calls[0].model,'@cf/mistralai/mistral-small-3.1-24b-instruct');
 assert.equal(f.calls[0].request.chat_template_kwargs,undefined);
 assert.equal(f.calls[0].request.response_format,undefined);
 const blocked=setup();
 blocked.env.TRANSLATION_MODEL='@cf/openai/gpt-oss-120b';
 const result=await blocked.send({kind:'service_name',source:'שלושה נגנים'});
 assert.equal(result.status,503);
 assert.equal(blocked.calls.length,0);
 assert.equal(blocked.records.size,0);
});
test('strict standalone JSON fences are accepted but commentary is not',async()=>{
 const f=setup({output:'Three musicians'});
 f.env.AI.run=async()=>({choices:[{message:{content:'\`\`\`json\\n{"translation":"Three musicians","needsClarification":false}\\n\`\`\`'}}]});
 const ok=await f.send({kind:'service_name',source:'שלושה נגנים'});
 assert.equal(ok.status,200);
 const bad=setup();
 bad.env.AI.run=async()=>({choices:[{message:{content:'Here is your draft: \`\`\`json\\n{"translation":"Three musicians","needsClarification":false}\\n\`\`\`'}}]});
 assert.equal((await bad.send({kind:'service_name',source:'שלושה נגנים'})).status,502);
});
test('parallel requests share an atomic account-wide quota across two approved administrators',async()=>{
 const f=setup({output:'4 musicians'});
 const input={kind:'service_name',source:'4 נגנים'};
 const requests=Array.from({length:50},(_,i)=>f.send(input,{
  token:i%2===0?'signed-access-token':'signed-access-token-2'
 }));
 const results=await Promise.all(requests);
 assert.equal(results.filter(r=>r.status===200).length,30);
 assert.equal(results.filter(r=>r.status===429).length,20);
 assert.equal(f.calls.length,30,'never exceed the shared account daily cap');
 assert.equal(f.records.size,3,'one account counter plus one per administrator');
});
test('a failed atomic quota transaction fails closed without AI inference',async()=>{
 const f=setup();
 f.env.QUOTA={getByName:()=>({reserve:()=>{throw Error('storage unavailable')}})};
 const result=await f.send({kind:'service_name',source:'4 נגנים'});
 assert.equal(result.status,503);
 assert.equal(f.calls.length,0);
});
test('CORS preflight stays origin-specific and cannot trigger paid inference or quota',async()=>{
 const f=setup();
 const allowed=await worker.default.fetch(new Request('https://cloudflare.example/translate',{
  method:'OPTIONS',headers:{Origin:origin}
 }),f.env);
 assert.equal(allowed.status,204);
 assert.equal(allowed.headers.get('Access-Control-Allow-Origin'),origin);
 const forbidden=await worker.default.fetch(new Request('https://cloudflare.example/translate',{
  method:'OPTIONS',headers:{Origin:'https://evil.test'}
 }),f.env);
 assert.equal(forbidden.status,403);
 assert.equal(f.calls.length,0);
 assert.equal(f.records.size,0);
});
