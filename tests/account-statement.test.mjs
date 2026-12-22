import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildAccountStatement,accountStatementText,accountStatementHtml,findStatementLink,statementRevision,loadAccountStatement} from '../base44/shared/accountStatement.js';
const now=Date.parse('2026-12-22T09:00:00Z');
const config={billing_enabled:'true',invoice4u_env:'production',invoice4u_clearing_company_type:'1',vat_rate:'18',usd_ils_exchange_rate:'3.6',company_bank_details:'בנק 12\nסניף 345\nחשבון 6789'};
const event={id:'sample',event_name:'משפחת בדיקה',primary_currency:'ILS',discount_amount:100,discount_before_vat:true};
const services=[
{id:'1',is_package_main_item:true,package_name:'חבילה',custom_price:1180,includes_vat:true,quantity:2},
{id:'2',parent_package_event_service_id:'1',service_name:'צילום',custom_price:99,quantity:1},
{id:'3',package_id:'legacy',package_name:'חבילה ותיקה',package_price:118,package_includes_vat:true,service_name:'נגינה'},
{id:'4',package_id:'legacy',package_price:118,package_includes_vat:true,service_name:'הגברה'},
{id:'5',service_name:'שירות USD',currency:'USD',quantity:1,custom_price:100,includes_vat:false},
{id:'6',service_name:'עצמאי',is_external:true,custom_price:999}];
const payments=[{id:'1',amount:500,payment_method:'bank_transfer',payment_date:'2026-12-01'},{id:'2',amount:100,currency:'USD',payment_status:'completed',payment_method:'cash'},
 {id:'3',amount:900,payment_status:'pending'}, {id:'4',amount:700,payment_status:'failed'}, {id:'5',amount:100,charge_type:'exceptional'},
 {id:'6',amount:900,payment_status:'completed',clearing_method:'hosted_page',invoice4u_clearing_status:'unknown'}];
const model=(override={})=>buildAccountStatement({event,services,payments,config,now,...override});
test('statement groups both package forms, excludes external, deducts actual payments only',()=>{
 const m=model();
 assert.deepEqual(m.summary,{gross:2902.8,discount:118,total:2784.8,paid:860,balance:1924.8});
 assert.equal(m.rows.length,4);assert.deepEqual(m.rows[0].children,[{name:'צילום',quantity:1}]);
 assert.equal(m.rows[1].children.length,2);
 assert.equal(m.rows[2].total,424.8);assert.equal(m.rows[3].total,null);
 assert.equal(m.paymentRows.length,2);assert.equal(m.separatePayments.length,1);
 assert.equal(m.linkState,'blocked');
 const txt=accountStatementText(m);assert.match(txt,/1,924.80/);assert.match(txt,/בנק 12/);assert.doesNotMatch(txt,/900.00/);
});
test('fixed, per-guest pricing and hidden quote prices never imply additive charges',()=>{
 const m=model({event:{...event,total_override:1000,total_override_includes_vat:true,discount_amount:0}});
 assert.equal(m.summary.total,1000);assert.ok(m.rows.every(r=>r.total===null));assert.match(m.pricingNote,/המחיר הכולל/);
 const g=model({event:{...event,is_price_per_guest:true,guest_count:10,price_per_guest:100,discount_amount:0}});
 assert.equal(g.summary.total,1180);assert.ok(g.rows.every(r=>r.total===null));assert.match(g.pricingNote,/10 משתתפים/);
 const h=model({services:[{...services[4],show_price_in_quote:false}]});assert.equal(h.rows[0].total,null);assert.equal(h.summary.gross,424.8);
});
test('settled and credit accounts have no payment route or bank instructions',()=>{
 for(const amount of [2784.8,3000]){
  const m=model({payments:[{amount}]});assert.equal(m.linkState,'settled');assert.equal(m.bankDetails,'');assert.equal(m.link,null);
  assert.doesNotMatch(accountStatementText(m),/להעברה בנקאית|לתשלום מאובטח/);
 }
});
test('only an exact production active regular hosted link is reused',()=>{
 const balance={balance:100,currency:'ILS'},feeConfig={...config,processing_fee_enabled:'true',processing_fee_type:'percent',processing_fee_value:'2'};
 const p={id:'p',payment_status:'pending',charge_type:'regular',is_payment_link:true,invoice_environment:'production',payment_link_url:'https://pay.example.test/test',amount:100,currency:'ILS',processing_fee_amount:2,link_expires_at:'2026-12-30'};
 assert.equal(findStatementLink([],balance,feeConfig,now).state,'create');
 assert.equal(findStatementLink([p],balance,feeConfig,now).link.chargeTotal,102);
 for(const patch of [{amount:99},{currency:'USD'},{invoice_environment:'qa'},{processing_fee_amount:0},{link_expires_at:'2026-12-21'},{payment_link_url:'javascript:alert(1)'},{agreement_id:'a'},{is_payment_link:false}])assert.equal(findStatementLink([{...p,...patch}],balance,feeConfig,now).state,'blocked');
 assert.equal(findStatementLink([p,{...p,id:'p2'}],balance,feeConfig,now).state,'blocked');
 assert.equal(findStatementLink([],balance,{...feeConfig,invoice4u_env:'qa'},now).state,'unavailable');
});
test('HTML escapes names and bank details and preserves the same balance as text',()=>{
 const m=model({event:{...event,event_name:'<script>alert(1)</script>'},config:{...config,company_bank_details:'<img src=x onerror=alert(1)>'}});
 const html=accountStatementHtml(m);
 assert.doesNotMatch(html,/<script>|<img src=x/);assert.match(html,/&lt;script&gt;/);assert.match(html,/&lt;img/);assert.match(html,/1,924.80/);
});
test('revision binds the actual dated statement, including payment updates',async()=>{
 const m=model();assert.equal(await statementRevision(m),await statementRevision(model()));
 assert.notEqual(await statementRevision(m),await statementRevision(model({payments:[{amount:500}]})));
});
test('paginated backend data loading is scoped to the event and financial settings',async()=>{
 const queries=[];
 function entity(rows){return {filter:async(query,sort,limit,skip)=>{queries.push({query,sort,limit,skip});return rows.slice(skip,skip+limit);}}}
 const client={asServiceRole:{entities:{Event:{get:async id=>{assert.equal(id,'sample');return event;}},
  EventService:entity(services),Payment:entity(payments),AppSettings:entity(Object.entries(config).map(([setting_key,setting_value])=>({setting_key,setting_value}))),Package:entity([]),Service:entity([])}}};
 const m=await loadAccountStatement(client,'sample');assert.equal(m.summary.balance,1924.8);
 assert.equal(queries.filter(q=>q.query.event_id==='sample').length,2);
 assert.ok(queries[2].query.setting_key.$in.includes('company_bank_details'));
});
test('manual link paths have server-only authorization, reservation and no outbound sends',()=>{
 const source=readFileSync(new URL('../base44/functions/invoice4uCreateClearingRequest/entry.ts',import.meta.url),'utf8');
 assert.match(source,/statementMode&&\(user.role!=="admin"\|\|!eventId\|\|chargeType!=="regular"\)/);
 assert.match(source,/statement_link_claim:event.statement_link_claim\?\?null/);
 assert.match(source,/requestedAmount!==financials.balance/);
 assert.match(source,/statementRequest\?\{statement_link_manual:true\}/);
 const manual=source.indexOf('if(statementMode)return Response.json({paymentId:payment.id');
 assert.ok(manual>source.indexOf('payment_link_url: redirectUrl'));assert.ok(manual<source.indexOf('await sendWhatsAppText'));
 const lifecycle=readFileSync(new URL('../base44/functions/processPaymentLinkLifecycle/entry.ts',import.meta.url),'utf8');
 assert.ok(lifecycle.indexOf('if(payment.statement_link_manual===true)continue;')>lifecycle.indexOf('payment_status: "cancelled"'));
 assert.ok(lifecycle.indexOf('if(payment.statement_link_manual===true)continue;')<lifecycle.indexOf('const reminderDue'));
});

test('statement matches the card order: packages before standalone; ordered children; external last',()=>{
 const rows=[
 {id:'solo',order_index:1,service_name:'Standalone',custom_price:100},
 {id:'ext-child',order_index:2,parent_package_event_service_id:'ext',service_name:'External member',is_external:true},
 {id:'member-b',order_index:1002,parent_package_event_service_id:'pkg',service_name:'Second'},
 {id:'ext',order_index:100,is_package_main_item:true,package_name:'External package',is_external:true},
 {id:'pkg',order_index:1000,is_package_main_item:true,package_name:'Package',custom_price:1180,includes_vat:true},
 {id:'member-a',order_index:1001,parent_package_event_service_id:'pkg',service_name:'First'},
 {id:'legacy-a',order_index:50,package_id:'old',package_name:'Old package',package_price:118,package_includes_vat:true,service_name:'Old first'},
 {id:'legacy-b',order_index:51,package_id:'old',package_name:'Old package',package_price:118,package_includes_vat:true,service_name:'Old second'}];
 const m=model({services:rows});
 assert.deepEqual(m.rows.map(r=>r.name),['Old package','Package','Standalone','External package']);
 assert.deepEqual(m.rows[1].children.map(c=>c.name),['First','Second']);assert.equal(m.rows[1].total,1180);
 assert.deepEqual(m.rows[3].children.map(c=>c.name),['External member']);assert.equal(m.rows[3].total,null);
 const html=accountStatementHtml(m);
 assert.ok(html.indexOf('Old package')<html.indexOf('>Package</strong>'));
 assert.ok(html.indexOf('>First</td>')<html.indexOf('>Second</td>'));
 assert.equal((html.match(/1,180\.00/g)||[]).length,1,'one price for the full package');
});
test('English and Hebrew statements share quote styling, layout and current financial totals',()=>{
 const c={...config,company_bank_details_en:'Bank 12\nBranch 345\nAccount 6789',business_name_en:'Shirat HaNevel',
  quote_background_image:'https://files.example.test/quote-background.png',quote_text_color:'#444455',quote_body_font_size:'13',quote_margin_top_mm:'24',quote_margin_bottom_mm:'30',quote_margin_left_mm:'17'};
 const e={...event,event_name:'Sample event',family_name:'Sample family'};
 const svc=[{id:'1',service_name:'Photography',custom_price:1180,quantity:1,includes_vat:true}];
 const en=model({event:e,services:svc,payments:[],config:c,language:'en'});
 const he=model({event:e,services:svc,payments:[],config:c});
 assert.deepEqual(en.summary,he.summary);
 const html=accountStatementHtml(en),txt=accountStatementText(en);
 assert.match(html,/<html lang="en" dir="ltr">/);
 assert.match(html,/background-image:url\('https:\/\/files\.example\.test\/quote-background\.png'\)/);
 assert.match(html,/color:#444455/);assert.match(html,/#8B0000/);assert.match(html,/#DAA520/);assert.match(html,/height:24mm/);
 assert.match(txt,/Account statement/);assert.match(txt,/Bank 12/);assert.doesNotMatch(txt,/[\u0590-\u05ff]/);
 assert.match(accountStatementHtml(he),/<html lang="he" dir="rtl">/);
 assert.doesNotMatch(accountStatementHtml(model({config:{...c,quote_background_image:"https://example.test/a')};</style><script>alert(1)</script>"}})),/<script>/);
});
test('self-service link appears without creating a transaction; fee is accurate, permissions and bank fallback are honored',async()=>{
 const cfg={...config,client_clearing_allowed:'true',processing_fee_enabled:'true',processing_fee_type:'percent',processing_fee_value:'0.9'};
 const e={...event,id:'example',event_name:'Sample',parents:[{name:'Test',email:'test@example.test',client_access:true}]};
 const m=model({event:e,services:[{id:'s',service_name:'Music',custom_price:1000,includes_vat:true}],payments:[],config:cfg,language:'en'});
 assert.equal(m.linkState,'self');assert.match(m.link.url,/EventDetails\?id=example&clearing=self&lang=en/);
 assert.equal(m.link.fee,7.94); // Balance 882 after the existing before-VAT discount.
 assert.match(accountStatementText(m),/A card processing fee will be added/);
 assert.match(accountStatementText(m),/Original bank details/);
 assert.match(accountStatementText(m),/סניף 345/);
 assert.match(accountStatementHtml(m),/clearing=self&amp;lang=en/);
 assert.match(accountStatementHtml(m),/class="bank" dir="rtl"/);
 assert.equal(model({event:e,payments:[],config:{...cfg,client_clearing_allowed:'false'}}).linkState,'create');
 assert.equal(model({event:{...e,parents:[{email:'test@example.test',client_access:false}]},payments:[],config:cfg}).linkState,'create');
 assert.equal(model({event:e,payments:[{payment_status:'pending',amount:1}],config:cfg}).linkState,'blocked');
 assert.equal(model({event:{...e,stored_card_qa_only:true},payments:[],config:cfg}).linkState,'unavailable');
 assert.notEqual(await statementRevision(m),await statementRevision(model({event:e,payments:[],config:cfg})));
});
test('English uses reviewed name translations, never guesses or silently exports stale service text',async()=>{
 const e={id:'e1',event_name:'משפחה',family_name:'משפחה',primary_currency:'ILS'};
 const s={id:'s1',service_name:'צילום',custom_price:118,includes_vat:true};
 const f=(rows)=>({filter:async()=>rows});
 const t=(id,source_entity,source_id,fields)=>({id,source_entity,source_id,fields,locale:'en',status:'approved'});
 const translations=[t('t1','Event','e1',{event_name:{source:'משפחה',value:'Sample family'},family_name:{source:'משפחה',value:'Sample family'}}),t('t2','EventService','s1',{service_name:{source:'צילום',value:'Photography'}})];
 const client={asServiceRole:{entities:{Event:{get:async()=>e},EventService:f([s]),Payment:f([]),AppSettings:f([]),ContentTranslation:f(translations)}}};
 const m=await loadAccountStatement(client,'e1','en');
 assert.equal(m.title,'Sample family');assert.equal(m.rows[0].name,'Photography');assert.equal(m.summary.total,118);
 assert.doesNotMatch(accountStatementText(m),/[\u0590-\u05ff]/);
 s.service_name='צילום ווידאו';
 await assert.rejects(loadAccountStatement(client,'e1','en'),e=>e.code==='ENGLISH_TRANSLATION_INCOMPLETE'&&e.fields.includes('service.s1.service_name'));
});
