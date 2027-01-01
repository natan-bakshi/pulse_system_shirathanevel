import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { webcrypto } from "node:crypto";
globalThis.crypto ||= webcrypto;
globalThis.Deno={serve:fn=>fn};
const plugin={name:"offline-agreements",setup(b){
 b.onResolve({filter:/^npm:@base44\/sdk/},()=>({path:"sdk",namespace:"fake"}));
 b.onResolve({filter:/^base44:runtime$/},()=>({path:"secrets",namespace:"fake"}));
 b.onResolve({filter:/quoteHtml\.ts$/},()=>({path:"quote",namespace:"fake"}));
 b.onResolve({filter:/agreementPdf\.ts$/},()=>({path:"pdf",namespace:"fake"}));
 b.onResolve({filter:/whatsappSend\.ts$/},()=>({path:"whatsapp",namespace:"fake"}));
 b.onResolve({filter:/^npm:html-to-text/},()=>({path:"html",namespace:"fake"}));
 b.onLoad({filter:/.*/,namespace:"fake"},({path})=>({contents:{
 sdk:"export const createClientFromRequest=()=>globalThis.__client;",
 secrets:"export const secrets={get:k=>globalThis.__secrets[k]};",
 quote:'export const generateQuoteHtml=async()=>({html:"הצעת מחיר לבדיקת הסכם"});',
 pdf:'export async function persistAgreementPdf(c,a){if(a.pdf_uri)return a;globalThis.__pdfCount++;return c.entities.EventAgreement.update(a.id,{pdf_uri:"private:test.pdf",pdf_state:"ready"});}',
 whatsapp:'export const normalizeIsraeliPhone=s=>s&&/^0?5\\d{8}$/.test(s)?s:"";export const sendWhatsAppText=async(phone,message)=>{globalThis.__messages.push({phone,message});return globalThis.__queueAgreementMessages?{success:true,status:"queued",queued:true,jobId:"outbox-"+globalThis.__messages.length}:{success:true,status:"accepted",legacyDirect:true,messageId:"m"+globalThis.__messages.length};};export const sendWhatsAppFileByUrl=async(phone,url,name,message)=>{globalThis.__messages.push({phone,url,name,message});return {success:true,status:"accepted",legacyDirect:true,messageId:"m"+globalThis.__messages.length};};export const sendWhatsAppFileUri=async(phone,uri,name,message)=>{globalThis.__messages.push({phone,uri,name,message});return {success:true,status:"accepted",legacyDirect:true,messageId:"m"+globalThis.__messages.length};};',
 html:"export const convert=s=>s;"
 }[path]}));
}};
async function load(path){const result=await build({entryPoints:[path],bundle:true,platform:"node",format:"esm",write:false,plugins:[plugin]});return import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].text).toString("base64"));}
const {default:handler}=await load("base44/functions/eventAgreement/entry.ts");
const deposit=await load("base44/shared/agreementDeposit.ts");
const rules=await load("base44/shared/agreementRules.ts");
const lifecycle=await load("base44/shared/agreementLifecycle.ts");
function fixture(){
 const db={Event:[{id:"event",event_name:"אירוע טסט",event_date:"2030-01-15",status:"quote",primary_currency:"ILS",total_override:1000,total_override_includes_vat:true,updated_date:"start"}],
 AppSettings:[{setting_key:"default_advance_amount",setting_value:"100"},{setting_key:"default_advance_percent",setting_value:"20"}],
 QuoteTemplate:[{id:"terms",template_type:"agreement_disclaimer",identifier:"default",content:"תנאי ההתקשרות"}],User:[{id:"admin",role:"admin"}]};
 let serial=0,tick=0;
 const match=(r,q)=>Object.entries(q).every(([k,v])=>v&&typeof v==="object"?("$ne" in v?r[k]!==v.$ne:"$nin" in v?!v.$nin.includes(r[k]):false):r[k]===v);
 const entities=new Proxy({},{get(_,name){db[name]||=[];return{
 get:async id=>structuredClone(db[name].find(x=>x.id===id)||null),
 filter:async(q={},sort="id",limit=500,skip=0)=>structuredClone(db[name].filter(x=>match(x,q)).slice(skip,skip+limit)),
 list:async()=>structuredClone(db[name]),
 create:async data=>{if(globalThis.__failEntity===name)throw new Error("simulated storage failure");const r={id:name+"-"+(++serial),created_date:new Date().toISOString(),updated_date:"u"+(++tick),...structuredClone(data)};db[name].push(r);return structuredClone(r);},
 update:async(id,data)=>{const r=db[name].find(x=>x.id===id);assert.ok(r);Object.assign(r,structuredClone(data),{updated_date:"u"+(++tick)});return structuredClone(r);},
 updateMany:async(q,u)=>{let updated=0;for(const r of db[name])if(match(r,q)){Object.assign(r,structuredClone(u.$set),{updated_date:"u"+(++tick)});updated++;}return {updated};},
 delete:async id=>{db[name]=db[name].filter(x=>x.id!==id);}
 };}});
 const client={entities,auth:{me:async()=>({id:"admin",role:"admin"})},integrations:{Core:{CreateFileSignedUrl:async()=>({signed_url:"https://files.example.test/agreement.pdf"})}}};client.asServiceRole=client;
 globalThis.__client=client;globalThis.__secrets={};globalThis.__messages=[];globalThis.__queueAgreementMessages=false;globalThis.__pdfCount=0;globalThis.__failEntity="";
 globalThis.fetch=async()=>{throw new Error("Live provider calls forbidden in tests");};
 return {client,db};
}
async function req(action,body={}){const r=await handler(new Request("https://test/functions/eventAgreement",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({action,...body})}));return {status:r.status,data:await r.json()};}
async function create({token=false,deposit=false}={}){
 const p=await req("preview",{eventId:"event"});assert.equal(p.status,200,JSON.stringify(p));
 const r=await req("create",{...p.data,eventId:"event",name:"לקוח בדיקה",phone:"0500000000",require_token:token,require_deposit:deposit,send_copy:false});assert.equal(r.status,200,JSON.stringify(r));return r.data;
}
async function authenticate(a){
 const issue=await req("issue",{agreementId:a.id});assert.equal(issue.status,200,JSON.stringify(issue));
 const token=new URLSearchParams(new URL(issue.data.url).hash.slice(1)).get("token");
 const auth={agreementId:a.id,token,session:crypto.randomUUID()+crypto.randomUUID()};
 assert.equal((await req("open",auth)).status,200);
 assert.equal((await req("otp",auth)).status,200);
 const code=globalThis.__messages.at(-1).message.match(/\d{6}/)[0];
 assert.equal((await req("verify",{...auth,code})).status,200);
 return auth;
}
async function sign(a,auth){
 return req("sign",{...auth,contentHash:a.content_hash,id_number:"123456782",name:"לקוח בדיקה",accepted:Object.fromEntries(a.snapshot.clauses.map(c=>[c.code,true])),strokes:[[[.1,.2],[.2,.4],[.4,.5],[.5,.3],[.7,.4]]]});
}
test("one-tap entry: real button link opens the event once, for ten minutes, for the current code only",async()=>{
 const {agreementEntryToken,entryMessage}=await load("base44/shared/agreementLink.ts");
 const secret="s".repeat(40),f=fixture(),a=await create();globalThis.__secrets={WHATSAPP_INTERACTIVE_SIGNING_SECRET:secret};
 const issue=await req("issue",{agreementId:a.id}),token=new URLSearchParams(new URL(issue.data.url).hash.slice(1)).get("token");
 const session=()=>crypto.randomUUID()+crypto.randomUUID(),row=()=>f.db.EventAgreement.find(x=>x.id===a.id);
 const link=()=>agreementEntryToken(secret,a.id,row().otp_issued_revision,row().otp_hash);
 const send=async()=>{row().otp_sent_at="";assert.equal((await req("otp",{agreementId:a.id,token,session:session()})).status,200);return link();};
 const enter=(entry,s=session())=>req("verify_entry",{agreementId:a.id,entry,session:s});
 f.client.auth.me=async()=>{throw new Error("anonymous");};
 const first=await send(),attempts=row().otp_attempts;
 for(const bad of [undefined,"",[first],first.slice(1),"0".repeat(64),row().otp_hash,await agreementEntryToken("x".repeat(40),a.id,row().otp_issued_revision,row().otp_hash)]){
  const r=await enter(bad);assert.equal(r.status,403);assert.equal(r.data.error,entryMessage);
 }
 assert.equal((await req("verify_entry",{agreementId:"missing",entry:first,session:session()})).data.error,entryMessage);
 assert.equal((await enter(first,"short")).status,400);
 assert.equal(row().otp_attempts,attempts);assert.equal(row().session_hash||"","");
 // A newer code replaces the older button.
 const second=await send();assert.notEqual(second,first);assert.equal((await enter(first)).status,403);
 // Expired.
 const expires=row().otp_expires_at;row().otp_expires_at=new Date(Date.now()-1).toISOString();
 assert.equal((await enter(second)).status,403);row().otp_expires_at=expires;
 // Too many wrong codes and a cancelled or replaced agreement stay blocked.
 row().otp_attempts=5;assert.equal((await enter(second)).status,403);row().otp_attempts=0;
 row().state="cancelled";assert.equal((await enter(second)).status,403);row().state="issued";
 row().active=false;assert.equal((await enter(second)).status,403);row().active=true;
 // Missing server secret fails closed.
 globalThis.__secrets={};assert.equal((await enter(second)).status,403);globalThis.__secrets={WHATSAPP_INTERACTIVE_SIGNING_SECRET:secret};
 // Two simultaneous taps: exactly one succeeds, with no access for the other.
 const sessions=[session(),session()],both=await Promise.all(sessions.map(s=>enter(second,s)));
 assert.deepEqual(both.map(x=>x.status===200).sort(),[false,true]);
 const winner=both.findIndex(x=>x.status===200);
 assert.equal(both[winner].data.id,a.id);assert.equal(both[winner].data.otp_hash,undefined);
 assert.equal((await req("view",{agreementId:a.id,session:sessions[winner]})).status,200);
 assert.equal((await req("view",{agreementId:a.id,session:sessions[1-winner]})).status,403);
 assert.equal((await enter(second)).status,403);
 assert.ok(f.db.AgreementAuditEvent.some(x=>x.kind==="verified"&&x.details?.method==="whatsapp_entry"));
 // Typing the backup code also retires the button of that message.
 const third=await send(),code=globalThis.__messages.at(-1).message.match(/\d{6}/)[0];
 assert.equal((await req("verify",{agreementId:a.id,token,session:session(),code})).status,200);
 assert.equal((await enter(third)).status,403);
});
test("defaults and odd-money milestones sum exactly; invalid dates rejected",()=>{
 const rows=rules.defaultMilestones(1000.01,200,"2030-01-15","2030-01-01");
 assert.deepEqual(rows.map(x=>x.amount),[200,400.01,400]);
 assert.equal(rules.validateMilestones(rows,1000.01).at(-1).cumulative_amount,1000.01);
 assert.throws(()=>rules.validateMilestones([{amount:100,label:"x",due_date:"2030-02-31"}],100));
});
test("public actions reveal no agreement before link and phone verification",async()=>{
 const f=fixture(),a=await create();f.client.auth.me=async()=>{throw new Error("anonymous");};
 assert.equal((await req("list",{eventId:"event"})).status,403);
 assert.equal((await req("view",{agreementId:a.id})).status,403);
 assert.equal((await req("open",{agreementId:a.id,token:"invalid"})).status,403);
 assert.equal(globalThis.__messages.length,0);
});
test("signing is immutable, idempotent, private, and closes waived route",async()=>{
 const f=fixture(),a=await create(),auth=await authenticate(a);
 f.client.auth.me=async()=>null;
 const r=await sign(a,auth);assert.equal(r.status,200,JSON.stringify(r));assert.ok(r.data.signed_at);
 assert.equal(f.db.Event[0].status,"confirmed");
 assert.equal(f.db.ConsentClause.length,2);assert.equal(globalThis.__pdfCount,1);
 const hash=f.db.EventAgreement[0].signature_hash;
 assert.equal((await sign(a,auth)).status,200);
 assert.equal(f.db.EventAgreement[0].signature_hash,hash);assert.equal(globalThis.__pdfCount,1);assert.equal(f.db.ConsentClause.length,2);
 assert.equal(JSON.stringify(r.data).includes("session_hash"),false);
 assert.equal((await req("open",{agreementId:a.id,token:auth.token})).status,403);
});
test("separate consent and drawn signature required; stale content cannot be signed",async()=>{
 fixture();const a=await create(),auth=await authenticate(a);
 const bad=await req("sign",{...auth,contentHash:a.content_hash,name:"test",accepted:{terms:true},strokes:[[[.1,.2],[.2,.4],[.4,.5],[.5,.3],[.7,.4]]]});
 assert.equal(bad.status,400);
 assert.equal((await sign({...a,content_hash:"stale"},auth)).status,409);
 const sig=await req("sign",{...auth,contentHash:a.content_hash,name:"test",accepted:Object.fromEntries(a.snapshot.clauses.map(c=>[c.code,true])),strokes:[[[.1,.1],[.1,.1]]]});
 assert.equal(sig.status,400);
});
test("OTP brute force is bounded; expired session cannot read",async()=>{
 fixture();const a=await create();const issue=await req("issue",{agreementId:a.id}),token=new URLSearchParams(new URL(issue.data.url).hash.slice(1)).get("token");
 const auth={agreementId:a.id,token,session:crypto.randomUUID()+crypto.randomUUID()};
 await req("otp",auth);
 for(let i=0;i<5;i++)assert.equal((await req("verify",{...auth,code:"wrong"})).status,403);
 assert.equal((await req("verify",{...auth,code:"wrong"})).status,429);
 assert.equal((await req("otp",auth)).status,429);
});
test("token and deposit conditions are independent; manual status is respected",async()=>{
 const f=fixture(),a=await create({token:true,deposit:true}),auth=await authenticate(a);
 assert.equal((await sign(a,auth)).status,200);assert.equal(f.db.Event[0].status,"quote");
 f.db.BillingCustomer=[{id:"payer",active_card_id:"card"}];f.db.StoredCard=[{id:"card",customer_id:"payer",state:"active",environment:"production"}];
 f.db.Event[0].billing_customer_id="payer";f.db.EventAgreement[0].customer_id="payer";
 f.db.AppSettings.push({setting_key:"stored_cards_env",setting_value:"production"});
 f.db.Payment=[{event_id:"event",amount:200,currency:"ILS",payment_status:"completed",agreement_id:a.id,agreement_verified:false}];
 await lifecycle.reconcileAgreement(f.client,"event");assert.equal(f.db.Event[0].status,"quote");
 f.db.Payment[0].agreement_verified=true;f.db.Event[0].closing_manual_override=true;
 await lifecycle.reconcileAgreement(f.client,"event");assert.equal(f.db.Event[0].status,"quote");
 f.db.Event[0].closing_manual_override=false;
 await lifecycle.reconcileAgreement(f.client,"event");assert.equal(f.db.Event[0].status,"confirmed");
});
test("new version invalidates old public session, preserves signed snapshot",async()=>{
 const f=fixture(),a=await create(),auth=await authenticate(a);await sign(a,auth);
 const before=JSON.stringify(f.db.EventAgreement[0].snapshot);const b=await create();
 assert.notEqual(b.id,a.id);assert.equal((await req("view",auth)).status,403);
 assert.equal(JSON.stringify(f.db.EventAgreement[0].snapshot),before);assert.ok(f.db.EventAgreement[0].signed_at);
});
test("a consent-free route cannot accidentally trigger a charge; daily job sends once",async()=>{
 const f=fixture(),a=await create(),auth=await authenticate(a);await sign(a,auth);
 for(const m of f.db.PaymentMilestone){m.notify_at="2020-01-01";m.notification_enabled=true;}
 const before=globalThis.__messages.length;
 await lifecycle.processAgreementMilestones(f.client,{});const sent=globalThis.__messages.length-before;
 assert.equal(sent,2);
 await lifecycle.processAgreementMilestones(f.client,{});assert.equal(globalThis.__messages.length-before,sent);
 assert.equal(f.db.Payment?.length||0,0);
});
test("issued agreement reports queued distinctly from provider acceptance",async()=>{
 const f=fixture(),a=await create();
 globalThis.__queueAgreementMessages=true;
 const r=await req("issue",{agreementId:a.id,send:true});
 assert.equal(r.status,200,JSON.stringify(r));
 assert.equal(r.data.delivery_state,"queued");
 assert.equal(f.db.ClientMessageDelivery[0].state,"queued");
 assert.ok(f.db.AgreementAuditEvent.some(e=>e.kind==="invitation_queued"));
 assert.equal(f.db.AgreementAuditEvent.some(e=>e.kind==="invitation_accepted"),false);
 const labels=(await import("node:fs")).readFileSync("src/lib/agreementApi.js","utf8");
 assert.match(labels,/queued:"ממתין בתור WhatsApp"/);
});
test("agreement schemas restrict reads and writes to administrators",async()=>{
 const fs=await import("node:fs");
 for(const name of ["EventAgreement","AgreementAuditEvent","ConsentClause","PaymentMilestone","ClientMessageDelivery","AgreementChargeNotice","AgreementAmendment"]){
  const s=JSON.parse(fs.readFileSync("base44/entities/"+name+".jsonc","utf8"));
  assert.deepEqual(s.rls.read,{user_condition:{role:"admin"}});
  for(const op of ["create","update","delete"])
   assert.deepEqual(s.rls[op],{user_condition:{role:"admin"}},name+" "+op);
 }
});

function depositFixture(f,a){
 globalThis.__secrets={INVOICE4U_API_TOKEN:"test-key"};
 const p={id:"deposit",event_id:"event",agreement_id:a.id,agreement_verified:false,agreement_environment:"production",amount:200,processing_fee_amount:5,currency:"ILS",payment_status:"pending",created_date:"2026-09-24T00:00:00Z",clearing_method:"hosted_page"};
 f.db.Payment=[p];
 const body={Success:true,PaymentId:"provider-deposit",ClearingTraceId:"trace",DocCreated:true,DocumentId:"doc-1",DocumentNumber:"1001",CardSuffix:"1234"};
 let checks=0;
 globalThis.fetch=async (url,options)=>{
  assert.ok(url.endsWith("/GetClearingLogByParams"),"verification never initiates a payment");
  checks++;
  return Response.json([{PaymentId:body.PaymentId,ClearingTraceId:body.ClearingTraceId,IsSuccess:true,LogType:2,TransactionType:0,Amount:205,Currency:1}]);
 };
 return {p,body,checks:()=>checks};
}
test("deposit callback verifies principal plus fee and duplicates never double-credit",async()=>{
 const f=fixture(),a=await create({deposit:true}),auth=await authenticate(a);await sign(a,auth);
 const d=depositFixture(f,a);
 await Promise.all([deposit.completeAgreementDeposit(f.client,structuredClone(d.p),d.body),deposit.completeAgreementDeposit(f.client,structuredClone(d.p),d.body)]);
 assert.equal(f.db.FinancialDocument.length,1);assert.equal(f.db.Payment.length,1);
 assert.equal(f.db.Payment[0].agreement_verified,true);assert.equal(f.db.Payment[0].payment_status,"completed");assert.equal(f.db.Event[0].status,"confirmed");
 const calls=d.checks();await deposit.completeAgreementDeposit(f.client,structuredClone(f.db.Payment[0]),d.body);assert.equal(d.checks(),calls);
});
test("deposit local-accounting failure is recoverable without initiating another payment",async()=>{
 const f=fixture(),a=await create(),d=depositFixture(f,a);
 globalThis.__failEntity="FinancialDocument";
 await assert.rejects(deposit.completeAgreementDeposit(f.client,structuredClone(d.p),d.body));
 assert.equal(f.db.Payment[0].agreement_verified,false);assert.equal(f.db.Payment[0].agreement_callback_busy,false);
 globalThis.__failEntity="";
 await deposit.completeAgreementDeposit(f.client,structuredClone(f.db.Payment[0]));
 assert.equal(f.db.Payment[0].agreement_verified,true);assert.equal(f.db.FinancialDocument.length,1);assert.equal(d.checks(),2);
});
test("deposit callback cannot credit mismatched amount or test environment",async()=>{
 const f=fixture(),a=await create(),d=depositFixture(f,a);
 globalThis.fetch=async()=>Response.json([{PaymentId:"provider-deposit",ClearingTraceId:"trace",IsSuccess:true,LogType:2,Amount:200,Currency:1}]);
 await assert.rejects(deposit.completeAgreementDeposit(f.client,structuredClone(d.p),d.body));
 assert.equal(f.db.Payment[0].agreement_verified,false);
 f.db.Payment[0].agreement_environment="qa";
 await assert.rejects(deposit.completeAgreementDeposit(f.client,structuredClone(f.db.Payment[0])),/בדיקה/);
 assert.equal(f.db.Payment[0].agreement_verified,false);
});

test("agreement creation reuses a unique payer phone and refuses ambiguity",async()=>{
 const f=fixture();
 f.db.BillingCustomer=[{id:"payer",phone:"0500000000",name:"Test",busy_operation_id:"",active_card_id:"existing-card"}];
 const a=await create();
 assert.equal(f.db.Event[0].billing_customer_id,"payer");assert.equal(f.db.EventAgreement[0].customer_id,"payer");
 assert.equal(f.db.BillingCustomer.length,1);
 const g=fixture();g.db.BillingCustomer=[{id:"one",phone:"0500000000"},{id:"two",phone:"0500000000"}];
 const p=await req("preview",{eventId:"event"});
 const result=await req("create",{...p.data,eventId:"event",name:"Test",phone:"0500000000",require_token:false,require_deposit:false,send_copy:false});
 assert.equal(result.status,409);assert.equal(g.db.EventAgreement?.length||0,0);
});

test("quote PDF is frozen at creation and accessible only to verified session or admin",async()=>{
 const f=fixture();f.db.Event[0].quote_history=[
 {file_uri:"private:old.pdf",file_name:"old.pdf",created_at:"2026-09-20"},
 {file_uri:"private:chosen.pdf",file_name:"chosen.pdf",created_at:"2026-09-27"}];
 const a=await create();assert.equal(a.snapshot.quote_file.file_uri,"private:chosen.pdf");
 f.db.Event[0].quote_history.push({file_uri:"private:future.pdf",created_at:"2026-09-28"});
 const signedRequests=[];f.client.integrations.Core.CreateFileSignedUrl=async p=>{signedRequests.push(p);return {signed_url:"https://files.example.test/quote.pdf"};};
 const auth=await authenticate(a);f.client.auth.me=async()=>null;
 assert.equal((await req("document",{agreementId:a.id,kind:"quote"})).status,403);
 const r=await req("document",{...auth,kind:"quote",file_uri:"private:attacker.pdf"});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(signedRequests.at(-1).file_uri,"private:chosen.pdf");
 assert.equal(signedRequests.at(-1).expires_in,600);
 assert.equal(f.db.EventAgreement[0].snapshot.quote_file.file_uri,"private:chosen.pdf");
});
test("legacy agreement without PDF preserves existing snapshot and gives explicit missing file",async()=>{
  const f=fixture(),a=await create(),auth=await authenticate(a);
  const snapshot=structuredClone(f.db.EventAgreement[0].snapshot);
  assert.equal((await req("document",{...auth,kind:"quote"})).status,404);
  assert.deepEqual(f.db.EventAgreement[0].snapshot,snapshot);
});
test("waiving the deposit keeps card mandatory and moves its amount to later milestones",async()=>{
  const f=fixture(),a=await create({token:true,deposit:false});
  assert.equal(a.require_token,true);assert.equal(a.require_deposit,false);
  assert.equal(a.snapshot.deposit,0);assert.deepEqual(a.snapshot.milestones.map(m=>m.amount),[0,600,400]);
  const auth=await authenticate(a);await sign(a,auth);
  assert.equal(f.db.EventAgreement[0].deposit_state,"waived");
  assert.equal(f.db.EventAgreement[0].token_state,"pending");
  assert.equal(f.db.Event[0].status,"quote");
  assert.equal((await req("deposit",auth)).status,409);
});
test("admin password verifies without WhatsApp only for authenticated admin with valid link",async()=>{
  const f=fixture(),a=await create();globalThis.__secrets.EVENT_CLOSING_ADMIN_PASSWORD="a-very-long-private-password";
  const issued=await req("issue",{agreementId:a.id});const token=new URLSearchParams(new URL(issued.data.url).hash.slice(1)).get("token");
  const auth={agreementId:a.id,token,session:crypto.randomUUID()+crypto.randomUUID()};
  f.client.auth.me=async()=>({id:"client",role:"user"});
  assert.equal((await req("admin_verify",{...auth,password:"a-very-long-private-password"})).status,403);
  f.client.auth.me=async()=>({id:"admin",role:"admin"});
  assert.equal((await req("admin_verify",{...auth,token:"invalid",password:"a-very-long-private-password"})).status,403);
  assert.equal((await req("admin_verify",{...auth,password:"wrong"})).status,403);
  const success=await req("admin_verify",{...auth,password:"a-very-long-private-password"});
  assert.equal(success.status,200,JSON.stringify(success));assert.equal(globalThis.__messages.length,0);
  assert.equal((await req("view",auth)).status,200);
  assert.equal(JSON.stringify(success.data).includes("password"),false);
});
test("separately captured matching card can be linked only to signed consent",async()=>{
  const f=fixture(),a=await create({token:true,deposit:false}),auth=await authenticate(a);
  f.db.BillingCustomer=[{id:"payer",phone:"0500000000",active_card_id:"card",provisional:false,busy_operation_id:""}];
  f.db.StoredCard=[{id:"card",customer_id:"payer",state:"active",environment:"production"}];
  f.db.Event[0].billing_customer_id="payer";
  f.db.AppSettings.push({setting_key:"stored_cards_env",setting_value:"production"});
  assert.equal((await req("link_existing_card",{eventId:"event"})).status,409);
  assert.equal((await sign(a,auth)).status,200);
  const linked=await req("link_existing_card",{eventId:"event"});assert.equal(linked.status,200,JSON.stringify(linked));
  assert.equal(f.db.EventAgreement[0].customer_id,"payer");assert.equal(f.db.EventAgreement[0].token_state,"verified");
  assert.equal(f.db.Event[0].status,"confirmed");assert.equal(f.db.EventAgreement[0].snapshot.require_deposit,false);
  f.db.BillingCustomer[0].phone="0501111111";f.db.EventAgreement[0].customer_id="";
  assert.equal((await req("link_existing_card",{eventId:"event"})).status,409);
});
test("a completed bank payment never closes an event without explicit waivers",async()=>{
 const f=fixture();f.db.Payment=[{id:"p",event_id:"event",amount:200,currency:"ILS",payment_method:"bank_transfer",payment_status:"completed"}];
 await lifecycle.reconcileAgreement(f.client,"event");assert.equal(f.db.Event[0].status,"quote");
 const a=await create({token:true,deposit:true});
 await lifecycle.reconcileAgreement(f.client,"event");assert.equal(f.db.Event[0].status,"quote","unsigned agreement");
 const auth=await authenticate(a);await sign(a,auth);
 await lifecycle.reconcileAgreement(f.client,"event");assert.equal(f.db.Event[0].status,"quote","missing security card");
});
test("only admin can approve payment-only closing, approval is recorded and pending money is insufficient",async()=>{
 const f=fixture();f.db.Payment=[{id:"p",event_id:"event",amount:200,currency:"ILS",payment_status:"pending"}];
 f.client.auth.me=async()=>({id:"customer",role:"user"});
 assert.equal((await req("payment_only_policy",{eventId:"event",approved:true})).status,403);
 assert.equal(f.db.Event[0].closing_payment_only_approved,undefined);
 f.client.auth.me=async()=>({id:"admin",role:"admin"});
 assert.equal((await req("payment_only_policy",{eventId:"event",approved:true})).status,200);
 assert.equal(f.db.Event[0].closing_payment_only_approved_by,"admin");assert.ok(f.db.Event[0].closing_payment_only_approved_at);
 assert.equal(f.db.Event[0].status,"quote");
 f.db.Payment[0].payment_status="completed";await lifecycle.reconcileAgreement(f.client,"event");
 assert.equal(f.db.Event[0].status,"confirmed");
});
test("payment-only waiver respects manual status and new agreement resets waiver",async()=>{
 const f=fixture();f.db.Payment=[{id:"p",event_id:"event",amount:200,currency:"ILS",payment_status:"completed"}];
 f.db.Event[0].closing_manual_override=true;
 await req("payment_only_policy",{eventId:"event",approved:true});assert.equal(f.db.Event[0].status,"quote");
 await create({token:true,deposit:true});assert.equal(f.db.Event[0].closing_payment_only_approved,false);
 await lifecycle.reconcileAgreement(f.client,"event");assert.equal(f.db.Event[0].status,"quote");
});
test("no-card route omits card authorities in both languages and cannot request a token",async()=>{
 fixture();const a=await create({token:false,deposit:true});
 assert.deepEqual(a.snapshot.clauses.map(c=>c.code),["terms","fee","changes"]);
 for(const lang of ["he","en"])assert.deepEqual(a.snapshot.translations[lang].clauses.map(c=>c.code),["terms","fee","changes"]);
 const auth=await authenticate(a);assert.equal((await sign(a,auth)).status,200);
 assert.equal((await req("token",auth)).status,403);
});
test("legacy unsigned no-card snapshot is cleaned before signing while signed data stays immutable",async()=>{
 const f=fixture(),a=await create({token:true,deposit:false});
 const row=f.db.EventAgreement[0];row.require_token=false;row.snapshot.require_token=false;
 const auth=await authenticate(a);const current=(await req("view",auth)).data;
 assert.deepEqual(current.snapshot.clauses.map(c=>c.code),["terms","changes"]);
 assert.equal((await sign(current,auth)).status,200);
 const before=JSON.stringify(row.snapshot),hash=row.content_hash;
 await req("view",auth);assert.equal(JSON.stringify(row.snapshot),before);assert.equal(row.content_hash,hash);
});

test("exceptional authorization defaults on and the signed opt-out removes its clause and cap in both languages",async()=>{
 const f=fixture();
 f.db.AppSettings.push(
  {setting_key:"closing_invitation_template",setting_value:"שלום {{customer_name}}, מקרה קצה 200%: {{link}}"},
  {setting_key:"closing_otp_template",setting_value:"קוד {{code}}, חיוב חריג"},
  {setting_key:"closing_signed_template",setting_value:"הסכם חיובים חריגים 200%"},
  {setting_key:"closing_message_template",setting_value:"תשלום {{amount}}, מקרה קצה 200%"}
 );
 const legacy=await req("preview",{eventId:"event"});assert.equal(legacy.status,200);
 assert.equal(legacy.data.exceptional_enabled,true);
 const base={...legacy.data,eventId:"event",name:"Synthetic Client",phone:"0500000000",require_token:true,require_deposit:true,send_copy:false};
 delete base.exceptional_enabled;
 const ordinary=await req("create",base);assert.equal(ordinary.status,200,JSON.stringify(ordinary));
 assert.equal(ordinary.data.snapshot.exceptional_enabled,true);
 assert.equal(ordinary.data.snapshot.exceptional_cap,2000);
 assert.ok(ordinary.data.snapshot.clauses.some(c=>c.code==="exceptional"));
 const original=structuredClone(f.db.EventAgreement[0].snapshot);
 const result=await req("create",{...base,exceptional_enabled:false,exceptional_cap:"ignored",regular_cap:2000,send_copy:true});
 assert.equal(result.status,200,JSON.stringify(result));const a=result.data,s=a.snapshot;
 assert.equal(s.exceptional_enabled,false);
 assert.equal(s.regular_cap,1000);assert.equal(s.milestones.at(-1).cumulative_amount,1000);
 for(const v of [s,...Object.values(s.translations)]){
  assert.deepEqual(v.clauses.map(c=>c.code),["terms","token","regular","fee","changes"]);
  assert.ok(!("exceptional_cap" in v));assert.ok(!("exceptional_notice" in v));assert.ok(!("exceptional_notice_days" in v));
 }
 assert.deepEqual(f.db.EventAgreement[0].snapshot,original);
 assert.equal(a.require_token,true);assert.equal(a.require_deposit,true);
 assert.equal((await req("issue",{agreementId:a.id,send:true})).status,200);
 const auth=await authenticate(a);
 const signed=await req("sign",{...auth,id_number:"123456782",name:"Synthetic Client",contentHash:a.content_hash,accepted:{terms:true,token:true,regular:true,fee:true,changes:true,exceptional:true},strokes:[[[.1,.2],[.2,.4],[.4,.5],[.5,.3],[.7,.4]]]});
 assert.equal(signed.status,200,JSON.stringify(signed));
 assert.deepEqual(Object.keys(signed.data.signature.accepted),["terms","token","regular","fee","changes"]);
 assert.deepEqual(f.db.ConsentClause.map(c=>c.code),["terms","token","regular","fee","changes"]);
 assert.equal(f.db.Event[0].status,"quote","card and deposit requirements stay in effect");
 assert.equal(globalThis.__pdfCount,1);
 for(const m of f.db.PaymentMilestone.filter(m=>m.agreement_id===a.id)){m.notify_at="2020-01-01";m.notification_enabled=true;}
 await lifecycle.processAgreementMilestones(f.client,{});
 assert.ok(globalThis.__messages.length>=3);
 for(const m of globalThis.__messages)assert.doesNotMatch(m.message,/200%|מקרה קצה|חיוב(?:ים)? חריג(?:ים)?/);
 assert.equal(f.db.Payment?.length||0,0);
});

test("opt-out validates custom contract wording instead of silently altering it",async()=>{
 const f=fixture(),p=await req("preview",{eventId:"event"});
 const body={...p.data,eventId:"event",name:"Test",phone:"0500000000",require_token:true,require_deposit:true,exceptional_enabled:false,terms:"תנאים: חיוב חריג של 200%."};
 const rejected=await req("create",body);assert.equal(rejected.status,400);
 assert.match(rejected.data.error,/הנוסח המותאם/);
 assert.equal(f.db.EventAgreement?.length||0,0);
 assert.equal((await req("create",{...body,terms:p.data.terms,exceptional_enabled:"false"})).status,400);
});

test("English regular-only agreement does not require unused exceptional text translation",async()=>{
 const f=fixture();f.db.Event[0].event_name="Test Event";
 f.db.AppSettings.push({setting_key:"closing_terms_text_en",setting_value:"Test engagement terms"},{setting_key:"closing_exceptional_text_en",setting_value:"חיוב חריג"});
 const p=await req("preview",{eventId:"event"});assert.equal(p.status,200);
 assert.deepEqual(p.data.available_languages,["he"]);
 assert.deepEqual(p.data.available_languages_without_exceptional,["he","en"]);
 const variant=p.data.translations.en;
 const result=await req("create",{...p.data,...variant,eventId:"event",name:"Test",phone:"0500000000",form_language:"en",message_language:"en",require_token:true,require_deposit:false,exceptional_enabled:false,send_copy:false});
 assert.equal(result.status,200,JSON.stringify(result));
 const a=result.data,auth=await authenticate(a);
 const r=await req("sign",{...auth,id_number:"123456782",name:"Synthetic Client",language:"en",contentHash:a.content_hash,accepted:Object.fromEntries(a.snapshot.clauses.map(c=>[c.code,true])),strokes:[[[.1,.2],[.2,.4],[.4,.5],[.5,.3],[.7,.4]]]});
 assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.data.signature.language,"en");
 assert.equal(f.db.ConsentClause.some(c=>c.code==="exceptional"),false);
});
test("signing requires a valid identity number, kept only in the admin-only record",async()=>{
 const f=fixture(),a=await create(),auth=await authenticate(a);
 f.db.Event[0].parents=[{id:"c1",name:"הורה אחר",phone:"0501111111"},{id:"c2",name:"לקוח בדיקה",phone:"0500000000"}];
 const body={...auth,contentHash:a.content_hash,name:"לקוח בדיקה",accepted:Object.fromEntries(a.snapshot.clauses.map(c=>[c.code,true])),strokes:[[[.1,.2],[.2,.4],[.4,.5],[.5,.3],[.7,.4]]]};
 for(const bad of [undefined,"","123456789","000000000","12"]){
  const r=await req("sign",{...body,id_number:bad});assert.equal(r.status,400);assert.match(r.data.error,/תעודת זהות/);
 }
 assert.ok(!f.db.EventAgreement[0].signed_at);assert.equal((f.db.ClientIdentity||[]).length,0);
 globalThis.__failEntity="ClientIdentity";
 assert.equal((await req("sign",{...body,id_number:"123456782"})).status,500);
 assert.ok(!f.db.EventAgreement[0].signed_at,"no signature without its identity number");
 globalThis.__failEntity="";
 const r=await req("sign",{...body,id_number:" 12345678-2 "});assert.equal(r.status,200,JSON.stringify(r));
 const [row]=f.db.ClientIdentity;assert.equal(f.db.ClientIdentity.length,1);
 assert.equal(row.signed_id_number,"123456782");assert.equal(row.contact_id,"c2");assert.equal(row.agreement_id,a.id);
 assert.equal(f.db.EventAgreement[0].signature.id_last4,"6782");
 assert.ok(!JSON.stringify([f.db.EventAgreement,f.db.Event,f.db.AgreementAuditEvent,r.data]).includes("123456782"));
});
test("a signer without an Israeli ID can use a passport",async()=>{
 const f=fixture(),a=await create(),auth=await authenticate(a);
 const body={...auth,contentHash:a.content_hash,name:"Foreign Parent",accepted:Object.fromEntries(a.snapshot.clauses.map(c=>[c.code,true])),strokes:[[[.1,.2],[.2,.4],[.4,.5],[.5,.3],[.7,.4]]]};
 assert.equal((await req("sign",{...body,id_number:"546789123"})).status,400);
 assert.equal((await req("sign",{...body,id_number:"546789123",id_type:"passport"})).status,200);
 assert.equal(f.db.ClientIdentity[0].signed_id_type,"passport");
});
