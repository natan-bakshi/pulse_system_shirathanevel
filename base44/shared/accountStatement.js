// Read-only customer account statement. Use the same billing engine as clearing.
import {calculateEventBalance,calculateProcessingFee} from './eventBilling.ts';
import {recordedPayment} from './paymentHistory.js';
import {readAll} from './eventReadiness.ts';
import {getEventDisplayName} from './eventName.ts';

const round=value=>Math.round(value*100)/100;
const num=value=>Number.isFinite(Number(value))?Number(value):0;
const enabled=value=>value===true||value==='true';
const line=value=>String(value??'').replace(/[\r\n\t]+/g,' ').trim();
const date=value=>/^\d{4}-\d{2}-\d{2}/.test(value||'')?String(value).slice(0,10).split('-').reverse().join('.'):'';
const israelDay=now=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
const methods={cash:'מזומן',bank_transfer:'העברה בנקאית',check:"צ׳ק",credit_card:'כרטיס אשראי'};
const symbol=currency=>currency==='USD'?'$':'₪';
export const statementMoney=(amount,currency)=>symbol(currency)+num(amount).toLocaleString('he-IL',{minimumFractionDigits:2,maximumFractionDigits:2});
function convert(amount,from,to,rate){
 return from===to||!from?amount:from==='USD'&&to==='ILS'?amount*rate:from==='ILS'&&to==='USD'?amount/rate:amount;
}
export function statementRates(config){
 return {vatRate:(Number(config.vat_rate)||18)/100,exchangeRate:Number(config.usd_ils_exchange_rate)||3.6};
}
const order=(a,b)=>(num(a.order_index)-num(b.order_index))||String(a.id||'').localeCompare(String(b.id||''));
export const statementServices=rows=>[...rows].sort(order);
const pendingPayment=p=>p.payment_status==='pending';
function httpsUrl(url){
 try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
// Do not issue or reuse a QA, expired, partially paid, mismatched or ambiguous link.
export function findStatementLink(payments,financials,config,now=Date.now()){
 const balance=round(financials.balance);
 if(balance<=0)return {state:'settled',link:null};
 if(config.billing_enabled!=='true'||config.invoice4u_env!=='production'||!config.invoice4u_clearing_company_type)
  return {state:'unavailable',link:null};
 const pending=payments.filter(pendingPayment);
 if(payments.some(p=>p.payment_status==='completed'&&!recordedPayment(p)))return {state:'blocked',link:null};
 if(!pending.length)return {state:'create',link:null};
 if(pending.length!==1)return {state:'blocked',link:null};
 const p=pending[0],url=httpsUrl(p.payment_link_url),fee=calculateProcessingFee(config,balance,'he');
 if(p.is_payment_link!==true||p.invoice_environment!=='production'||p.agreement_id||p.charge_type!=='regular'||
    p.currency!==financials.currency||round(num(p.amount))!==balance||round(num(p.processing_fee_amount))!==fee.amount||
    !url||(p.link_expires_at&&!(Date.parse(p.link_expires_at)>now)))return {state:'blocked',link:null};
 return {state:'ready',link:{url,expiresAt:p.link_expires_at||'',fee:fee.amount,feeLabel:line(fee.label),chargeTotal:round(balance+fee.amount)}};
}
function addRows(event,services,catalog,packages,rate,vat){
 const rows=[],legacy=new Set(),seenIds=new Set(services.map(s=>s.id));
 const currency=event.primary_currency||'ILS';
 const guest=enabled(event.is_price_per_guest)&&num(event.price_per_guest)>0&&num(event.guest_count)>0;
 const fixed=guest||(enabled(event.all_inclusive)&&num(event.all_inclusive_price)>0)||num(event.total_override)!==0;
 const name=s=>line(s.service_name||catalog.get(s.service_id)||'שירות');
 const quantity=s=>num(s.quantity)||1;
 const member=s=>({name:name(s),quantity:quantity(s)});
 const visible=s=>s.show_price_in_quote!==false&&s.show_price!==false;
 const add=(s,{title=name(s),qty=quantity(s),price=num(s.custom_price),tax=s.includes_vat,children=[],kind='service'}={})=>{
  const gross=convert(price*(tax?1:1+vat),s.currency||currency,currency,rate);
  const shown=!fixed&&visible(s);
  rows.push({name:title,quantity:qty,kind,children,unit:shown?round(gross):null,total:shown?round(gross*qty):null,
    note:fixed?'כלול במחיר הכולל':shown?'':'מחיר כלול בחשבון'});
 };
 for(const s of services){
  if(s.is_external){
   rows.push({name:name(s),quantity:quantity(s),kind:'external',children:[],unit:null,total:null,note:'שירות חיצוני — לא נכלל בחשבון'});continue;
  }
  if(s.is_package_main_item){
   add(s,{title:line(s.package_name||s.service_name||packages.get(s.package_id)||'חבילה'),kind:'package',
    children:services.filter(c=>!c.is_external&&c.parent_package_event_service_id===s.id).map(member)});continue;
  }
  if(s.parent_package_event_service_id){
   if(!seenIds.has(s.parent_package_event_service_id))rows.push({name:name(s),quantity:quantity(s),kind:'service',children:[],unit:null,total:null,note:'כלול בחבילה'});
   continue;
  }
  if(s.package_id){
   if(legacy.has(s.package_id))continue;legacy.add(s.package_id);
   const children=services.filter(c=>!c.is_external&&!c.is_package_main_item&&!c.parent_package_event_service_id&&c.package_id===s.package_id).map(member);
   add(s,{title:line(s.package_name||packages.get(s.package_id)||'חבילה'),qty:1,price:num(s.package_price),tax:s.package_includes_vat,children,kind:'package'});
   continue;
  }
  add(s);
 }
 let pricingNote='';
 if(guest)pricingNote='המחיר נקבע לפי '+num(event.guest_count)+' משתתפים × '+statementMoney(num(event.price_per_guest)*(1+vat),currency)+' (כולל מע״מ).';
 else if(fixed)pricingNote='המחיר הכולל נקבע לאירוע, ולא כסכום של מחירים נפרדים לכל שירות.';
 return {rows,pricingNote};
}
export function buildAccountStatement({event,services=[],payments=[],config={},catalog=new Map(),packages=new Map(),now=Date.now()}){
 const {vatRate,exchangeRate}=statementRates(config),sorted=statementServices(services);
 const paid=payments.filter(recordedPayment),regular=paid.filter(p=>p.charge_type!=='exceptional');
 const financials=calculateEventBalance(event,sorted,regular,vatRate,exchangeRate);
 const gross=calculateEventBalance({...event,discount_amount:0},sorted,[],vatRate,exchangeRate).finalTotal;
 const currency=financials.currency;
 const paymentRow=p=>({date:date(p.payment_date),method:methods[p.payment_method]||'תשלום',
   amount:round(convert(num(p.amount),p.currency||currency,currency,exchangeRate)),
   original:p.currency&&p.currency!==currency?statementMoney(num(p.amount),p.currency):''});
 const paymentsByDate=(a,b)=>String(a.payment_date||'').localeCompare(String(b.payment_date||''))||String(a.id||'').localeCompare(String(b.id||''));
 const paymentRows=[...regular].sort(paymentsByDate).map(paymentRow);
 const separatePayments=paid.filter(p=>p.charge_type==='exceptional').sort(paymentsByDate).map(paymentRow);
 const {rows,pricingNote}=addRows(event,sorted,catalog,packages,exchangeRate,vatRate);
 const {state,link}=findStatementLink(payments,financials,event.stored_card_qa_only||event.whatsapp_buttons_qa_fixture?{...config,invoice4u_env:'qa'}:config,now);
 const bankDetails=financials.balance>0?String(config.company_bank_details||'').trim():'';
 const mixed=sorted.some(s=>s.currency&&s.currency!==currency)||paid.some(p=>p.currency&&p.currency!==currency);
 const title=line(event.event_name||getEventDisplayName(event));
 return {title, family:line(event.family_name)!==title?line(event.family_name):'',
  eventDate:date(event.event_date),asOf:date(israelDay(now)),business:line(config.business_name||config.company_name||'שירת הנבל'),
  currency,rows,pricingNote,paymentRows,separatePayments,summary:{gross,discount:round(gross-financials.finalTotal),
    total:financials.finalTotal,paid:financials.totalPaid,balance:financials.balance},
  exchangeNote:mixed?'סכומים במטבע '+currency+'; המרה לפי שער המערכת: 1 USD = '+exchangeRate+' ILS.':'',
  bankDetails,link,linkState:state};
}
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stateLabel=balance=>balance>0?'יתרה לתשלום':balance<0?'יתרת זכות':'החשבון שולם במלואו';
export function accountStatementText(m){
 const money=n=>statementMoney(n,m.currency);
 const lines=[m.business,'מצב חשבון | '+m.title,m.family,m.eventDate?'תאריך האירוע: '+m.eventDate:'','נכון ל־'+m.asOf,'','שירותים וחבילות (כולל מע״מ)'];
 if(!m.rows.length)lines.push('אין שירותים רשומים.');
 for(const r of m.rows){
  lines.push('• '+r.name+' · כמות '+r.quantity+(r.total===null?' — '+r.note:' × '+money(r.unit)+' = '+money(r.total)));
  if(r.children.length)lines.push('  כולל: '+r.children.map(c=>c.name+' × '+c.quantity).join(', '));
 }
 if(m.pricingNote)lines.push(m.pricingNote);
 lines.push('','תשלומים שהתקבלו');
 if(!m.paymentRows.length)lines.push('טרם התקבלו תשלומים לחשבון זה.');
 for(const p of m.paymentRows)lines.push('• '+[p.date,p.method,money(p.amount)+(p.original?' ('+p.original+')':'')].filter(Boolean).join(' · '));
 if(m.separatePayments.length){
  lines.push('תשלומים נפרדים (אינם מקוזזים מיתרת האירוע):');
  for(const p of m.separatePayments)lines.push('• '+[p.date,p.method,money(p.amount)+(p.original?' ('+p.original+')':'')].filter(Boolean).join(' · '));
 }
 lines.push('','סיכום החשבון');
 if(m.summary.discount!==0)lines.push('סה״כ לפני הנחה: '+money(m.summary.gross),'הנחה: '+money(m.summary.discount));
 lines.push('סה״כ כולל מע״מ: '+money(m.summary.total),'שולם: '+money(m.summary.paid),
  stateLabel(m.summary.balance)+(m.summary.balance!==0?': '+money(Math.abs(m.summary.balance)):''));
 if(m.exchangeNote)lines.push(m.exchangeNote);
 if(m.summary.balance>0){
  if(m.link){
   lines.push('','לתשלום מאובטח: '+m.link.url);
   if(m.link.fee>0)lines.push((m.link.feeLabel||'עמלת סליקה')+': '+money(m.link.fee)+' · סה״כ בתשלום בכרטיס: '+money(m.link.chargeTotal));
   if(m.link.expiresAt)lines.push('תוקף הקישור: '+date(m.link.expiresAt));
  }
  if(m.bankDetails)lines.push('','להעברה בנקאית:',m.bankDetails);
  lines.push('','אם העברתם תשלום מאז הפקת הסיכום, נשמח לעדכן את היתרה לפני תשלום נוסף.');
 }
 lines.push('','תודה רבה,',m.business,'','סיכום מידע בלבד; אינו חשבונית או קבלה.');
 // Keep deliberate blank lines but remove absent metadata.
 return lines.filter((v,i)=>v||i>4).join('\n').replace(/\n{3,}/g,'\n\n');
}
export function accountStatementHtml(m){
 const money=n=>esc(statementMoney(n,m.currency));
 const amount=n=>'<bdi class="amount">'+money(n)+'</bdi>';
 const row=(label,value,cls='')=>'<tr class="'+cls+'"><td>'+esc(label)+'</td><td class="numeric">'+amount(value)+'</td></tr>';
 const paymentRows=rows=>rows.map(p=>'<tr><td>'+esc(p.date)+'</td><td>'+esc(p.method)+'</td><td class="numeric">'+amount(p.amount)+(p.original?'<small> ('+esc(p.original)+')</small>':'')+'</td></tr>').join('');
 const items=m.rows.map(r=>'<tr><td><strong>'+esc(r.name)+'</strong>'+(r.children.length?'<small>כולל: '+esc(r.children.map(c=>c.name+' × '+c.quantity).join(', '))+'</small>':'')+(r.note?'<small>'+esc(r.note)+'</small>':'')+'</td><td class="numeric">'+esc(r.quantity)+'</td><td class="numeric">'+(r.unit===null?'—':amount(r.unit))+'</td><td class="numeric">'+(r.total===null?'—':amount(r.total))+'</td></tr>').join('');
 const payTable=rows=>'<table><thead><tr><th>תאריך</th><th>אמצעי</th><th class="numeric">סכום</th></tr></thead><tbody>'+paymentRows(rows)+'</tbody></table>';
 return '<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>מצב חשבון</title><style>@page{size:A4;margin:15mm}*{box-sizing:border-box}body{font-family:Arial,"Noto Sans Hebrew",sans-serif;color:#252525;font-size:12px;line-height:1.5;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}.brand{font-size:15px;font-weight:bold;color:#762a2c;border-bottom:2px solid #b99a65;padding-bottom:8px}h1{font-size:25px;margin:15px 0 0;color:#762a2c}h2{font-size:14px;margin:20px 0 6px;color:#762a2c;break-after:avoid}.meta,small{color:#656565}small{display:block;font-size:10px}table{border-collapse:collapse;width:100%;margin:0 0 8px}th,td{text-align:right;padding:7px 9px;border-bottom:1px solid #e6e2dd;vertical-align:top}th{background:#f3efea;font-weight:bold}thead{display:table-header-group}tr{break-inside:avoid}.numeric{text-align:left;white-space:nowrap}.amount{direction:ltr;unicode-bidi:isolate}.summary{background:#faf7f3;border-radius:8px;padding:10px 14px;break-inside:avoid;margin-top:16px}.summary table{margin:0}.summary td{padding:5px 0;border:0}.balance td{font-size:17px;font-weight:bold;color:#762a2c;border-top:1px solid #b99a65;padding-top:9px}.pay{border:1px solid #dfd9d1;padding:12px;border-radius:6px;margin-top:14px;break-inside:avoid}.pay h2{margin:0 0 8px}.bank{white-space:pre-wrap;overflow-wrap:anywhere}.button{display:inline-block;background:#762a2c;color:white;padding:8px 18px;text-decoration:none;border-radius:5px;margin:4px 0 8px}.foot{font-size:10px;color:#666;margin-top:20px;border-top:1px solid #e6e2dd;padding-top:8px}p{margin:5px 0}</style></head><body>'+
  '<div class="brand">'+esc(m.business)+'</div><h1>מצב חשבון</h1><strong>'+esc(m.title)+'</strong>'+(m.family?' · '+esc(m.family):'')+
  '<div class="meta">'+(m.eventDate?'תאריך האירוע: '+esc(m.eventDate)+' · ':'')+'נכון ל־'+esc(m.asOf)+'</div>'+
  '<h2>שירותים וחבילות <small style="display:inline">(כולל מע״מ)</small></h2>'+
  (m.rows.length?'<table><thead><tr><th>שירות / חבילה</th><th class="numeric">כמות</th><th class="numeric">מחיר ליחידה</th><th class="numeric">סה״כ</th></tr></thead><tbody>'+items+'</tbody></table>':'<p>אין שירותים רשומים.</p>')+
  (m.pricingNote?'<p class="meta">'+esc(m.pricingNote)+'</p>':'')+
  '<h2>תשלומים שהתקבלו</h2>'+(m.paymentRows.length?payTable(m.paymentRows):'<p>טרם התקבלו תשלומים לחשבון זה.</p>')+
  (m.separatePayments.length?'<h2>תשלומים נפרדים — אינם מקוזזים מיתרת האירוע</h2>'+payTable(m.separatePayments):'')+
  '<section class="summary"><table>'+(m.summary.discount!==0?row('סה״כ לפני הנחה',m.summary.gross)+row('הנחה',m.summary.discount):'')+
  row('סה״כ כולל מע״מ',m.summary.total)+row('שולם',m.summary.paid)+row(stateLabel(m.summary.balance),Math.abs(m.summary.balance),'balance')+
  '</table>'+(m.exchangeNote?'<small>'+esc(m.exchangeNote)+'</small>':'')+'</section>'+
  (m.summary.balance>0&&(m.link||m.bankDetails)?'<section class="pay"><h2>אפשרויות תשלום</h2>'+
    (m.link?'<a class="button" href="'+esc(m.link.url)+'">לתשלום מאובטח</a>'+(m.link.fee>0?'<p>'+esc(m.link.feeLabel||'עמלת סליקה')+': '+amount(m.link.fee)+' · סה״כ בכרטיס: '+amount(m.link.chargeTotal)+'</p>':'')+(m.link.expiresAt?'<small>תוקף הקישור: '+esc(date(m.link.expiresAt))+'</small>':''):'')+
    (m.bankDetails?'<p><strong>העברה בנקאית</strong></p><div class="bank">'+esc(m.bankDetails)+'</div>':'')+'</section>':'')+
  '<div class="foot">'+(m.summary.balance>0?'אם העברתם תשלום מאז הפקת הסיכום, נשמח לעדכן את היתרה לפני תשלום נוסף.<br>':'')+'תודה רבה, '+esc(m.business)+'<br>סיכום מידע בלבד; אינו חשבונית או קבלה.</div></body></html>';
}
export async function statementRevision(model){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(model)));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function loadAccountStatement(client,eventId){
 const db=client.asServiceRole.entities;
 const event=await db.Event.get(eventId);
 if(!event)return null;
 const keys=['vat_rate','usd_ils_exchange_rate','business_name','company_name','company_bank_details','billing_enabled','invoice4u_env','invoice4u_clearing_company_type','processing_fee_enabled','processing_fee_type','processing_fee_value','processing_fee_label'];
 const [services,payments,settings]=await Promise.all([
  readAll(db.EventService,{event_id:eventId}),readAll(db.Payment,{event_id:eventId}),readAll(db.AppSettings,{setting_key:{$in:keys}})
 ]);
 const sids=[...new Set(services.filter(s=>!s.service_name&&s.service_id).map(s=>s.service_id))];
 const pids=[...new Set(services.filter(s=>!s.package_name&&s.package_id).map(s=>s.package_id))];
 const [catalog,packages]=await Promise.all([sids.length?readAll(db.Service,{id:{$in:sids}}):[],pids.length?readAll(db.Package,{id:{$in:pids}}):[]]);
 return buildAccountStatement({event,services,payments,config:Object.fromEntries(settings.map(s=>[s.setting_key,s.setting_value])),
  catalog:new Map(catalog.map(s=>[s.id,s.service_name])),packages:new Map(packages.map(p=>[p.id,p.package_name]))});
}
