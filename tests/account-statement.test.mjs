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
 assert.match(source,/statementMode\?\{statement_link_manual:true\}/);
 const manual=source.indexOf('if(statementMode)return Response.json({paymentId:payment.id');
 assert.ok(manual>source.indexOf('payment_link_url: redirectUrl'));assert.ok(manual<source.indexOf('await sendWhatsAppText'));
 const lifecycle=readFileSync(new URL('../base44/functions/processPaymentLinkLifecycle/entry.ts',import.meta.url),'utf8');
 assert.ok(lifecycle.indexOf('if(payment.statement_link_manual===true)continue;')>lifecycle.indexOf('payment_status: "cancelled"'));
 assert.ok(lifecycle.indexOf('if(payment.statement_link_manual===true)continue;')<lifecycle.indexOf('const reminderDue'));
});
