import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {build} from 'esbuild';
import {normalizeIdentity,amountNeedsIdentity,documentNeedsIdentity,findIdentityRow,pickIdentity,cashWarning,photoExpired} from '../base44/shared/clientIdentityRules.js';

const plugin={name:'offline',setup(b){
 b.onResolve({filter:/^npm:@base44\/sdk/},()=>({path:'sdk',namespace:'fake'}));
 b.onResolve({filter:/^base44:runtime$/},()=>({path:'runtime',namespace:'fake'}));
 b.onResolve({filter:/invoice4uClient\.ts$/},()=>({path:'provider',namespace:'fake'}));
 b.onLoad({filter:/.*/,namespace:'fake'},({path})=>({contents:{
  sdk:'export const createClientFromRequest=()=>globalThis.__idClient;',
  runtime:'export const secrets={get:()=>"fake"};',
  provider:`export const invoice4uToken=()=>"t";export const invoice4uErrors=()=>"";
   export const invoice4uRequest=async(_e,endpoint,body)=>{globalThis.__idCalls.push({endpoint,body});return endpoint==="ProcessApiRequestV2"?{ClearingRedirectUrl:"https://pay.example.test"}:{ID:"doc",DocumentNumber:7,ClientID:0};};
   export const invoice4uFindOrCreateCustomer=async(_e,_t,c)=>{globalThis.__idCalls.push({endpoint:"customer",body:c});return 4242;};`
 }[path]}));
}};
const load=async name=>{
 const {outputFiles}=await build({entryPoints:[`base44/functions/${name}/entry.ts`],bundle:true,platform:'node',format:'esm',write:false,plugins:[plugin]});
 return (await import('data:text/javascript;base64,'+Buffer.from(outputFiles[0].text).toString('base64'))).default;
};
const [identity,cleanup,manual,standalone,clearing,cancel]=await Promise.all(['clientIdentity','cleanupIdentityPhotos','invoice4uCreateManualDocument','invoice4uCreateStandaloneDocument','invoice4uCreateClearingRequest','invoice4uCancelInvoice'].map(load));
const MOTHER='123456782',FATHER='000000018';
const png='data:image/png;base64,'+Buffer.from([137,80,78,71,...Array(20).fill(1)]).toString('base64');
function fixture(user={id:'admin',role:'admin'}){
 const db={Event:[{id:'ev',event_name:'אירוע',primary_currency:'ILS',total_override:20000,parents:[{id:'m',name:'אמא כהן',phone:'050-1111111'},{name:'אבא כהן',phone:'0502222222'}]}],
  AppSettings:Object.entries({billing_enabled:'true',manual_payment_invoice_enabled:'true',vat_rate:'18',invoice4u_clearing_company_type:'1',client_clearing_allowed:'true'}).map(([setting_key,setting_value])=>({setting_key,setting_value}))};
 let serial=0;const uploads=[],signed=[],removed=[];
 globalThis.fetch=async()=>new Response(await uploads.at(-1).arrayBuffer());
 const entities=new Proxy({},{get(_,name){const rows=db[name]||=[];const match=q=>r=>Object.entries(q).every(([k,v])=>r[k]===v);return {
  get:async id=>structuredClone(rows.find(r=>r.id===id)||null),list:async()=>structuredClone(rows),
  filter:async(q={},_s,limit=500,skip=0)=>structuredClone(rows.filter(match(q)).slice(skip,skip+limit)),
  create:async data=>{const r={id:name+(++serial),...structuredClone(data)};rows.push(r);return structuredClone(r);},
  update:async(id,data)=>structuredClone(Object.assign(rows.find(r=>r.id===id),structuredClone(data))),
  updateMany:async()=>({updated:1}),
  delete:async id=>{rows.splice(rows.findIndex(r=>r.id===id),1);}
 };}});
 const client={entities,auth:{me:async()=>user},integrations:{Core:{
  UploadPrivateFile:async({file})=>{uploads.push(file);return {file_uri:'private/'+uploads.length,file_id:'file'+uploads.length};},
  DeleteFile:async({file_id})=>{removed.push(file_id);throw new Error('file_buckets_not_enabled');},
  CreateFileSignedUrl:async p=>{signed.push(p);return {signed_url:'https://signed.example.test'};}}}};
 client.asServiceRole=client;globalThis.__idClient=client;globalThis.__idCalls=[];
 return {db,uploads,signed,removed,calls:globalThis.__idCalls};
}
const post=async(handler,body)=>{const r=await handler(new Request('https://x.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}));return {status:r.status,data:await r.json()};};
const id=(action,body={})=>post(identity,{action,eventId:'ev',...body});
const mother={id:'m',name:'אמא כהן',phone:'050-1111111'},father={name:'אבא כהן',phone:'0502222222'};

test('identity numbers: check digit, short numbers, separators and passports',()=>{
 assert.equal(normalizeIdentity('12345678-2').number,MOTHER);assert.equal(normalizeIdentity('00018').number,FATHER);
 for(const bad of ['123456789','','0','12a456782','1234567820',null])assert.equal(normalizeIdentity(bad),null);
 assert.equal(normalizeIdentity('ab 12345','passport').number,'AB12345');assert.equal(normalizeIdentity('passport','passport'),null);
});
test('the limit is above 6,000 shekels, converted from dollars, for invoices and receipts only',()=>{
 assert.equal(amountNeedsIdentity(6000),false);assert.equal(amountNeedsIdentity(6000.01),true);
 assert.equal(amountNeedsIdentity(1600,'USD',{usd_ils_exchange_rate:'3.6'}),false);assert.equal(amountNeedsIdentity(1700,'USD',{usd_ils_exchange_rate:'3.6'}),true);
 assert.deepEqual(['invoice','invoice_receipt','receipt','proforma','work_order'].map(t=>documentNeedsIdentity(t,7000)),[true,true,true,false,false]);
});
test('a number never moves to the other parent when they share a phone or have no id',()=>{
 const contacts=[{name:'א',phone:'0501111111'},{name:'ב',phone:'0501111111'}],rows=[{contact_id:'',contact_name:'א',phone:'0501111111',id_number:MOTHER}];
 assert.equal(findIdentityRow(rows,contacts[0],contacts),rows[0]);assert.equal(findIdentityRow(rows,contacts[1],contacts),null);
 contacts[0].id='new-id';assert.equal(findIdentityRow(rows,contacts[0],contacts),rows[0],'still found after the contact receives an id');
});
test('invoice default: payer first, then the latest signer, and never a guess between two people',()=>{
 const contacts=[mother,father],m={contact_id:'m',contact_name:mother.name,id_number:MOTHER},f={contact_id:'',contact_name:father.name,phone:father.phone,signed_id_number:FATHER,signed_name:'אבא',signed_at:'2027-01-02'};
 assert.equal(pickIdentity([m,f],contacts,mother).number,MOTHER);assert.equal(pickIdentity([m,f],contacts,{name:'סבא'}).number,FATHER);
 assert.equal(pickIdentity([m,{...f,signed_id_number:'',id_number:FATHER}],contacts,{name:'סבא'}),null);assert.equal(pickIdentity([],contacts,mother),null);
});
test('only administrators reach any identity action, and every record is admin-only',async()=>{
 for(const [user,status] of [[null,401],[{id:'c',role:'user',user_type:'client'},403],[{id:'s',role:'user',user_type:'supplier'},403]]){
  const f=fixture(user);
  for(const action of ['list','default','save','upload','image','remove_image','purge'])assert.equal((await id(action,{contact:mother,number:MOTHER,image:png})).status,status);
  assert.equal(f.uploads.length+f.signed.length+(f.db.ClientIdentity||[]).length,0);
 }
 const {rls}=JSON.parse(fs.readFileSync('base44/entities/ClientIdentity.jsonc','utf8'));
 for(const action of ['read','create','update','delete'])assert.deepEqual(rls[action],{user_condition:{role:'admin'}});
});
test('number and photo are saved per contact; the private address is never returned',async()=>{
 const f=fixture();
 assert.equal((await id('save',{contact:mother,number:'123456789'})).status,400);
 assert.equal((await id('save',{contact:{name:'זר'},number:MOTHER})).status,404);
 assert.equal((await id('save',{contact:mother,number:MOTHER})).status,200);
 assert.equal((await id('upload',{contact:mother,image:png})).status,200);
 assert.equal((await id('upload',{contact:mother,image:'data:image/png;base64,'+Buffer.from('<svg onload=x>aaaaaaaa').toString('base64')})).status,400);
 assert.equal(f.db.ClientIdentity.length,1);
 const list=await id('list');assert.deepEqual(list.data.contacts.map(c=>[c.identity?.id_number,c.identity?.has_image]),[[MOTHER,true],[undefined,undefined]]);
 assert.ok(!JSON.stringify(list.data).includes('private/'));
 assert.equal((await id('image',{contact:father})).status,404);
 assert.equal((await id('image',{contact:mother})).data.image,png);assert.equal(f.signed[0].expires_in,60);
 assert.ok(!Buffer.from(await f.uploads[0].arrayBuffer()).includes(Buffer.from([137,80,78,71])),'the stored file is encrypted');
 assert.ok(!JSON.stringify(list.data).includes(f.db.ClientIdentity[0].image_key));
 assert.ok(!JSON.stringify(f.db.Event).includes(MOTHER));
 assert.equal((await id('purge')).status,409);f.db.Event.length=0;
 assert.equal((await id('purge')).status,200);assert.equal(f.db.ClientIdentity.length,0);
});
test('a document above the limit is refused before Invoice4U, then issued with the number on file',async()=>{
 const f=fixture();f.db.Payment=[{id:'p',event_id:'ev',amount:7000,payment_status:'completed',payer_name:father.name,payment_date:'2027-01-01',payment_method:'cash'}];
 const refused=await post(manual,{paymentId:'p'});assert.equal(refused.status,400);assert.match(refused.data.error,/ת\.ז\./);assert.equal(f.calls.length,0);
 assert.equal((await post(manual,{paymentId:'p',customer:{identifier:'123456789'}})).status,400);assert.equal(f.calls.length,0);
 f.db.ClientIdentity=[{id:'i',event_id:'ev',contact_id:'',contact_name:father.name,phone:father.phone,signed_id_number:FATHER,signed_at:'2027-01-01'}];
 assert.equal((await post(manual,{paymentId:'p'})).status,200);
 assert.equal(f.calls[0].body.doc.GeneralCustomer.Identifier,FATHER);
 const [doc]=f.db.FinancialDocument;assert.equal(doc.customer_tax_id,FATHER);assert.notEqual(doc.customer_identifier,FATHER);
});
test('a typed number wins over the default, and small documents stay optional',async()=>{
 const f=fixture();f.db.ClientIdentity=[{id:'i',event_id:'ev',contact_id:'m',signed_id_number:FATHER,signed_at:'2027-01-01'}];
 const body={documentType:'receipt',customer:{name:'לקוח',identifier:MOTHER},payments:[{amount:9000,type:'cash'}],linkedEventId:'ev'};
 assert.equal((await post(standalone,body)).status,200);
 assert.equal(f.calls[0].body.identifier,MOTHER);assert.match(f.calls[1].body.doc.DocComments,new RegExp(MOTHER));
 assert.equal((await post(standalone,{...body,linkedEventId:'',customer:{name:'לקוח'}})).status,400);
 assert.equal((await post(standalone,{...body,linkedEventId:'',customer:{name:'לקוח'},payments:[{amount:6000,type:'cash'}]})).status,200);
});
test('crediting an invoice never uses an identity number as the Invoice4U client id',async()=>{
 const f=fixture();f.db.FinancialDocument=[{id:'d',document_type:'invoice',status:'open',total:7000,customer_name:'לקוח',customer_identifier:'',customer_tax_id:MOTHER,invoice4u_id:'x',document_number:'1'}];
 const source=fs.readFileSync('base44/functions/invoice4uCancelInvoice/entry.ts','utf8');
 const name=source.match(/const \{ ([^}]*) \} = await req\.json/)[1];assert.match(name,/documentId/);
 await post(cancel,{documentId:'d',reason:'בדיקה'});
 assert.equal(f.calls.find(c=>c.endpoint==='customer')?.body.identifier,MOTHER);
 assert.equal(f.calls.find(c=>c.endpoint==='CreateDocument')?.body.doc.ClientID,4242);
});
test('a card payment above the limit asks for the number before the payment page opens',async()=>{
 const f=fixture(),body={eventId:'ev',amount:7000,chargeType:'regular',payer:{fullName:'סבא',phone:'0503333333'}};
 const refused=await post(clearing,body);assert.equal(refused.status,400);assert.equal(refused.data.identity_required,true);
 assert.equal((f.db.Payment||[]).length,0);assert.equal(f.calls.length,0);
 const r=await post(clearing,{...body,payer:{...body.payer,identifier:MOTHER}});assert.equal(r.status,200,JSON.stringify(r.data));
 assert.equal(f.db.Payment[0].payer_identifier,MOTHER);assert.ok(!JSON.stringify(f.calls).includes(MOTHER));
});
test('feeds for suppliers and clients do not read the identity record',()=>{
 for(const file of ['base44/shared/clientEventDetailsFeed.ts','base44/shared/clientDashboardFeed.ts','base44/shared/supplierAssignmentsFeed.ts','base44/functions/supplierEventView/entry.ts','base44/functions/clientEventFinance/entry.ts','base44/shared/eventContacts.ts'])
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/ClientIdentity|payer_identifier|customer_tax_id/);
});

test('the administrator turns the invoice rule on and off and sets its minimum',async()=>{
 assert.equal(amountNeedsIdentity(9000,'ILS',{invoice_identity_enabled:'false'}),false);
 assert.equal(amountNeedsIdentity(9000,'ILS',{invoice_identity_min_amount:'10000'}),false);
 assert.equal(amountNeedsIdentity(1,'ILS',{invoice_identity_min_amount:'0'}),true);
 for(const broken of ['','abc','-5'])assert.equal(amountNeedsIdentity(7000,'ILS',{invoice_identity_min_amount:broken}),true);
 const f=fixture(),body={documentType:'receipt',customer:{name:'לקוח'},payments:[{amount:9000,type:'cash'}]};
 assert.equal((await post(standalone,body)).status,400);
 f.db.AppSettings.push({setting_key:'invoice_identity_enabled',setting_value:'false'});
 assert.equal((await post(standalone,body)).status,200);
});
test('cash warning adds up all cash of the event and follows its own setting',()=>{
 const cash=(amount,currency)=>({payment_method:'cash',amount,currency});
 assert.equal(cashWarning([cash(3000),cash('3000'),{payment_method:'bank_transfer',amount:9000}]),null);
 assert.deepEqual(cashWarning([cash(3000),cash('3000.5')]),{total:6000.5,minimum:6000});
 assert.equal(cashWarning([cash(2000)],'USD',{usd_ils_exchange_rate:'3.5'}).total,7000);
 assert.equal(cashWarning([cash(9000)],'ILS',{cash_warning_enabled:'false'}),null);
 assert.equal(cashWarning([{type:'cash',amount:2500}],'ILS',{cash_warning_min_amount:'2000'}).minimum,2000);
});
test('photos are erased one year after the event, and nothing else is',async()=>{
 assert.equal(photoExpired('2026-01-02','2027-01-01'),false);assert.equal(photoExpired('2026-01-02T18:00','2027-01-02'),true);
 assert.equal(photoExpired('','2027-01-01'),false);assert.equal(photoExpired('2024-02-29','2025-03-01'),true);
 const f=fixture();f.db.Event.push({id:'old',event_date:'2020-05-05'},{id:'undated'},{id:'future',event_date:'2099-01-01'});
 f.db.ClientIdentity=['old','undated','future','missing'].map(event_id=>({id:event_id,event_id,id_number:MOTHER,image_uri:'u',image_key:'k',image_file_id:'f-'+event_id}));
 assert.deepEqual((await post(cleanup,{})).data,{checked:4,deleted:2,failed:0});
 assert.deepEqual(f.db.ClientIdentity.map(r=>r.image_key),['','k','k','']);assert.equal(f.db.ClientIdentity[0].id_number,MOTHER);assert.deepEqual(f.removed,['f-old','f-missing']);
 assert.equal((await post(cleanup,{})).data.deleted,0);
 fixture({id:'s',role:'user'});assert.equal((await post(cleanup,{})).status,403);
 const workflow=JSON.parse(fs.readFileSync('base44/workflows/מחיקת צילומי תעודות זהות.jsonc','utf8'));
 assert.equal(workflow.definition.do[0].run_function.with.function_name,'cleanupIdentityPhotos');
});
