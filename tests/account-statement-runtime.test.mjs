import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const config={client_clearing_allowed:'true',billing_enabled:'true',invoice4u_env:'production',invoice4u_clearing_company_type:'1',vat_rate:'18',company_bank_details:'חשבון בדיקה',payment_link_expiry_days:'14'};
const stubs={
 'sdk':'export const createClientFromRequest=()=>globalThis.__accountMock;',
 'outboundDelivery.ts':'export const sendEmailOrDefer=()=>{throw Error("Email forbidden in test")};',
 'invoice4uClient.ts':'export const invoice4uErrors=()=>null;export const invoice4uToken=()=>"test-token";export const invoice4uRequest=(...args)=>globalThis.__providerMock(...args);',
 'hostedPaymentInvoice.ts':'export const HOSTED_INVOICE_MODE="verified_callback";',
 'whatsappSend.ts':'export const sendWhatsAppText=()=>{throw Error("WhatsApp forbidden in test")};',
 'whatsappReceipt.ts':'export const whatsappEnqueueReceiptState=()=>"";export const isWhatsAppEnqueueConfirmed=()=>false;',
 'storedCards.ts':'export const reserveHostedPayment=async(client,event,config,amount,currency,create)=>create();',
 'customerMessageTone.ts':'export const customerMessageTemplate=()=>"";export const formatCustomerMessage=()=>"";export const customerBusinessName=()=>"Test";'
};
async function handler(entry){
 const built=await build({entryPoints:[entry],bundle:true,platform:'node',format:'esm',write:false,plugins:[{name:'mock-external',setup(b){
  b.onResolve({filter:/^npm:@base44\/sdk/},()=>({path:'sdk',namespace:'mock'}));
  b.onResolve({filter:/^\.\.\/\.\.\/shared\//},a=>{const path=a.path.split('/').at(-1);if(stubs[path])return {path,namespace:'mock'};});
  b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:stubs[a.path]}));
 }}]});
 return (await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].text).toString('base64'))).default;
}
const pdfHandler=await handler('base44/functions/eventAccountStatement/entry.ts');
const linkHandler=await handler('base44/functions/invoice4uCreateClearingRequest/entry.ts');
const request=data=>new Request('https://test.example/functions/account',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({eventId:'ev1',...data})});
function fixture(role='admin'){
 const event={id:'ev1',event_name:'אירוע בדיקה',updated_date:'2026-12-01',primary_currency:'ILS'};
 const settings=Object.entries(config).map(([setting_key,setting_value])=>({setting_key,setting_value}));
 const payments=[],services=[{id:'s1',event_id:'ev1',service_name:'צילום',custom_price:1180,includes_vat:true,quantity:1}];
 const counts={writes:0,reads:0,provider:0};
 const filter=rows=>async()=>{counts.reads++;return [...rows];};
 const eventDb={get:async()=>{counts.reads++;return {...event};},updateMany:async(q,patch)=>{
  if(q.id!==event.id||q.updated_date&&q.updated_date!==event.updated_date||(q.statement_link_claim??null)!==(event.statement_link_claim??null))return {updated:0};
  counts.writes++;Object.assign(event,patch.$set);return {updated:1};
 }};
 const db={Event:eventDb,EventService:{filter:filter(services)},Payment:{filter:filter(payments),
  create:async data=>{counts.writes++;const p={id:'p'+(payments.length+1),...data};payments.push(p);return {...p};},
  update:async(id,data)=>{counts.writes++;Object.assign(payments.find(p=>p.id===id),data);}},
  AppSettings:{filter:filter(settings),list:filter(settings)},ContentTranslation:{filter:async()=>[]}};
 const client={auth:{me:async()=>typeof role==='object'?role:role?{role}:null},asServiceRole:{entities:db},entities:db};
 return {client,event,payments,counts};
}
test('real statement HTTP handler rejects non-admin, renders read-only preview and binds PDF to current revision',async()=>{
 const savedFetch=globalThis.fetch,savedDeno=globalThis.Deno;const calls=[];
 globalThis.Deno={env:{get:()=> 'fake-key'}};
 globalThis.fetch=async(url,init)=>{
  calls.push(String(url));
  if(String(url)==='https://v2.api2pdf.com/chrome/html'){
   const {html}=JSON.parse(init.body);assert.match(html,/צילום/);assert.match(html,/1,180.00/);return Response.json({pdf:'https://test.example/file.pdf'});
  }
  if(String(url)==='https://test.example/file.pdf')return new Response('%PDF-1.4');
  throw Error('unexpected network');
 };
 try{
  const denied=fixture('client');globalThis.__accountMock=denied.client;
  assert.equal((await pdfHandler(request({action:'preview'}))).status,403);assert.equal(denied.counts.reads,0);
  const f=fixture();globalThis.__accountMock=f.client;
  const res=await pdfHandler(request({action:'preview'}));assert.equal(res.status,200);const data=await res.json();
  assert.equal(data.summary.balance,1180);assert.equal(data.linkState,'create');assert.match(data.text,/חשבון בדיקה/);assert.equal(calls.length,0);assert.equal(f.counts.writes,0);
  assert.equal((await pdfHandler(request({action:'pdf',revision:'obsolete'}))).status,409);assert.equal(calls.length,0);
  const pdf=await pdfHandler(request({action:'pdf',revision:data.revision}));assert.equal(pdf.status,200);
  const result=await pdf.json();assert.equal(Buffer.from(result.pdfBase64,'base64').toString(),'%PDF-1.4');assert.equal(result.revision,data.revision);assert.equal(calls.length,2);assert.equal(f.counts.writes,0);
  f.payments.push({amount:100});assert.equal((await pdfHandler(request({action:'pdf',revision:data.revision}))).status,409);assert.equal(calls.length,2);
 }finally{globalThis.fetch=savedFetch;globalThis.Deno=savedDeno;delete globalThis.__accountMock;}
});
test('real link handler requires admin, current full balance, serializes requests and reuses a prepared link without sending',async()=>{
 const f=fixture();globalThis.__accountMock=f.client;
 const payload={mode:'statement_link',chargeType:'regular',amount:1180,payer:{fullName:'איש בדיקה',phone:'0500000000'},sendLink:{via:'both'}};
 const link='https://test.example/hosted';let release;
 globalThis.__providerMock=async(env,method,{request})=>{
  f.counts.provider++;assert.equal(env,'production');assert.equal(method,'ProcessApiRequestV2');assert.equal(request.Sum,1180);assert.equal(request.IsDocCreate,false);
  await new Promise(resolve=>release=resolve);return {ProcessApiRequestV2Result:{ClearingRedirectUrl:link}};
 };
 try{
  const denied=fixture('client');globalThis.__accountMock=denied.client;assert.equal((await linkHandler(request(payload))).status,403);assert.equal(denied.counts.writes,0);
  globalThis.__accountMock=f.client;
  assert.equal((await linkHandler(request({...payload,amount:100}))).status,409);assert.equal(f.payments.length,0);
  const first=linkHandler(request(payload));
  for(let i=0;!release&&i<100;i++)await new Promise(resolve=>setTimeout(resolve,1));
  assert.equal(f.counts.provider,1);assert.equal(f.payments.length,1);
  const second=await linkHandler(request(payload));assert.equal(second.status,409);
  release();const result=await first;assert.equal(result.status,200);assert.equal((await result.json()).paymentLink,link);
  assert.equal(f.payments[0].payment_status,'pending');assert.equal(f.payments[0].statement_link_manual,true);assert.equal(f.event.statement_link_claim,'');
  const reused=await linkHandler(request(payload));assert.equal(reused.status,200);assert.equal((await reused.json()).reused,true);
  assert.equal(f.counts.provider,1);assert.equal(f.payments.length,1);
 }finally{delete globalThis.__providerMock;delete globalThis.__accountMock;}
});

test('React dialog: preview, copy, native share, PDF and explicit link preparation are isolated',async()=>{
 const {createRequire}=await import('node:module'),require=createRequire(import.meta.url);
 const {JSDOM}=require('jsdom'),path=require('node:path'),fs=require('node:fs');
 const app=process.cwd(),outfile=path.join(app,'node_modules','.cache','pulse-tests','account-statement-runtime.cjs');
 fs.mkdirSync(path.dirname(outfile),{recursive:true});
 await build({entryPoints:['src/components/event-details/AccountStatementDialog.jsx'],outfile,bundle:true,format:'cjs',platform:'node',target:'node20',
  external:['react','react-dom','react-dom/client','react/jsx-runtime'],alias:{'@':path.join(app,'src')},logLevel:'silent',
  plugins:[{name:'sdk-mock',setup(b){b.onResolve({filter:/^@\/api\/base44Client$/},()=>({path:'sdk',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},()=>({contents:'export const base44={functions:{invoke:(...args)=>globalThis.__uiAccountMock(...args)}};'}));}}]});
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://test.pulse.local',pretendToBeVisual:true});
 for(const key of ['window','document','navigator','HTMLElement','Element','Node','DocumentFragment','ShadowRoot','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','Event','CustomEvent','MouseEvent','KeyboardEvent','DOMRect','EventTarget','NodeFilter','HTMLInputElement','HTMLButtonElement','HTMLSelectElement','HTMLTextAreaElement','SVGElement','File','Blob','FileReader','Range','DOMParser','Text']){
  Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
 }
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;globalThis.ResizeObserver=class{observe(){}unobserve(){}disconnect(){}};
 const React=require('react'),{createRoot}=require('react-dom/client'),Dialog=require(outfile).default,root=createRoot(document.getElementById('root'));
 const calls=[],copied=[],shared=[];let ready=false;
 Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>copied.push(text)},configurable:true});
 navigator.share=async value=>shared.push(value);navigator.canShare=()=>true;
 globalThis.__uiAccountMock=async(name,data)=>{
  calls.push({name,data});
  if(name==='invoice4uCreateClearingRequest'){ready=true;return {data:{paymentLink:'https://test.example/link'}};}
  if(data.action==='pdf')return {data:{pdfBase64:Buffer.from('%PDF-1.4').toString('base64'),fileName:'statement.pdf',revision:ready?'r2':'r1'}};
  return {data:{text:ready?'מצב חשבון · קישור לתשלום':'מצב חשבון',revision:ready?'r2':'r1',linkState:ready?'ready':'create',summary:{total:1180,paid:0,balance:1180},currency:'ILS',hasBankDetails:true}};
 };
 const pause=()=>new Promise(resolve=>setTimeout(resolve,20));
 const act=fn=>React.act(async()=>{fn();await pause();});
 const click=text=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===text);assert.ok(b,'missing button '+text);b.click();};
 try{
  await act(()=>root.render(React.createElement(Dialog,{eventId:'ev1',contacts:[{name:'בדיקה',phone:'0500000000'}],onOpenChange:()=>{}})));
  assert.equal(calls.length,1);assert.equal(calls[0].data.action,'preview');
  await act(()=>click('העתק טקסט'));assert.deepEqual(copied,['מצב חשבון']);
  await act(()=>click('שתף טקסט'));assert.deepEqual(shared,[{text:'מצב חשבון'}]);assert.equal(calls.length,1);
  await act(()=>click('הכן PDF'));assert.equal(calls[1].data.action,'pdf');
  await act(()=>click('שתף PDF'));assert.equal(shared[1].files[0].name,'statement.pdf');
  await act(()=>click('הכן קישור'));assert.equal(calls[2].data.mode,'statement_link');assert.equal(calls[2].data.amount,1180);
  assert.equal(calls[3].data.action,'preview');assert.match(document.querySelector('textarea').value,/קישור לתשלום/);
  assert.equal(document.querySelector('textarea').readOnly,true);
  assert.equal(document.body.textContent.includes('הכן קישור'),false);
 }finally{await act(()=>root.unmount());dom.window.close();delete globalThis.__uiAccountMock;}
});

test('self payment handler checks real client event permission and current balance, returns hosted link without sending',async()=>{
 const f=fixture({role:'user',user_type:'client',email:'customer@example.test'});
 f.event.parents=[{email:'customer@example.test',client_access:true}];
 f.event.contacts_schema_version=2;
 const payload={mode:'statement_self',chargeType:'regular',amount:1180,language:'en',payer:{fullName:'Test customer',phone:'0500000000'},sendLink:{via:'both'}};
 globalThis.__accountMock=f.client;
 globalThis.__providerMock=async(env,method,{request})=>{
  f.counts.provider++;assert.equal(request.Sum,1180);assert.equal(request.Language,'en');return {ProcessApiRequestV2Result:{ClearingRedirectUrl:'https://test.example/hosted-self'}};
 };
 try{
  f.event.parents[0].client_access=false;
  assert.equal((await linkHandler(request(payload))).status,404);assert.equal(f.counts.provider,0);assert.equal(f.counts.writes,0);
  f.event.parents[0].client_access=true;
  assert.equal((await linkHandler(request({...payload,amount:100}))).status,409);assert.equal(f.counts.provider,0);
  const r=await linkHandler(request(payload));assert.equal(r.status,200);assert.equal((await r.json()).redirectUrl,'https://test.example/hosted-self');
  assert.equal(f.payments.length,1);assert.equal(f.payments[0].statement_link_manual,true);
  const reuse=await linkHandler(request(payload));assert.equal((await reuse.json()).redirectUrl,'https://test.example/hosted-self');assert.equal(f.counts.provider,1);
  f.payments.push({amount:100,payment_status:'completed'});
  assert.equal((await linkHandler(request(payload))).status,409);assert.equal(f.counts.provider,1);
 }finally{delete globalThis.__providerMock;delete globalThis.__accountMock;}
});
