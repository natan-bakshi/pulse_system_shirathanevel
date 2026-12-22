// Read-only customer account statement. Use the same billing engine as clearing.
import {calculateEventBalance,calculateProcessingFee} from './eventBilling.ts';
import {recordedPayment} from './paymentHistory.js';
import {readAll} from './eventReadiness.ts';
import {getEventDisplayName} from './eventName.ts';
import {loadQuoteTranslations,translateOrMissing,isHebrew,ensureCompleteEnglish,quoteVisibleFragmentField} from './quoteLocalization.ts';
import {quoteDocumentStyle} from './quoteDocumentStyle.ts';
import {customerBusinessName} from './customerMessageTone.ts';
import {getClientContacts} from './eventFields.js';

const copy={
 he:{title:'מצב חשבון',eventDate:'תאריך האירוע',asOf:'נכון ל־',services:'שירותים וחבילות',vat:'כולל מע״מ',emptyServices:'אין שירותים רשומים.',service:'שירות',package:'חבילה',quantity:'כמות',unit:'מחיר ליחידה',total:'סה״כ',item:'שירות / חבילה',included:'כולל',fixed:'כלול במחיר הכולל',hidden:'מחיר כלול בחשבון',orphan:'כלול בחבילה',external:'שירות חיצוני — לא נכלל בחשבון',paidSection:'תשלומים שהתקבלו',noPayments:'טרם התקבלו תשלומים לחשבון זה.',separate:'תשלומים נפרדים (אינם מקוזזים מיתרת האירוע)',summary:'סיכום החשבון',beforeDiscount:'סה״כ לפני הנחה',discount:'הנחה',totalVat:'סה״כ כולל מע״מ',paid:'שולם',due:'יתרה לתשלום',credit:'יתרת זכות',settled:'החשבון שולם במלואו',date:'תאריך',method:'אמצעי',amount:'סכום',cash:'מזומן',bank_transfer:'העברה בנקאית',check:'צ׳ק',credit_card:'כרטיס אשראי',payment:'תשלום',ways:'אפשרויות תשלום',pay:'לתשלום מאובטח בכרטיס אשראי',selfPay:'לסליקה עצמית בכרטיס אשראי',selfHelp:'הקישור נפתח באזור האישי לאחר התחברות; היתרה העדכנית תוצג שם.',fee:'בתשלום בכרטיס אשראי תתווסף עמלת סליקה',cardTotal:'סה״כ בכרטיס',currentFee:'הסכום העדכני יוצג לפני התשלום.',expiry:'תוקף הקישור',bank:'להעברה בנקאית',originalBank:'פרטי החשבון כפי שהוגדרו במערכת:',updated:'אם העברתם תשלום מאז הפקת הסיכום, נשמח לעדכן את היתרה לפני תשלום נוסף.',thanks:'תודה רבה,',disclaimer:'סיכום מידע בלבד; אינו חשבונית או קבלה.',fixedNote:'המחיר הכולל נקבע לאירוע, ולא כסכום של מחירים נפרדים לכל שירות.',guestNote:(n,price)=>'המחיר נקבע לפי '+n+' משתתפים × '+price+' (כולל מע״מ).',exchange:(cur,rate)=>'סכומים במטבע '+cur+'; המרה לפי שער המערכת: 1 USD = '+rate+' ILS.',unnamed:'אירוע ללא שם'},
 en:{title:'Account statement',eventDate:'Event date',asOf:'As of ',services:'Services and packages',vat:'VAT included',emptyServices:'No services listed.',service:'Service',package:'Package',quantity:'Quantity',unit:'Unit price',total:'Total',item:'Service / package',included:'Includes',fixed:'Included in the agreed total',hidden:'Included in the account',orphan:'Included in package',external:'External service — not included in the account',paidSection:'Payments received',noPayments:'No payments have been received for this account yet.',separate:'Separate payments (not deducted from the event balance)',summary:'Account summary',beforeDiscount:'Total before discount',discount:'Discount',totalVat:'Total including VAT',paid:'Paid',due:'Amount due',credit:'Credit balance',settled:'Paid in full',date:'Date',method:'Method',amount:'Amount',cash:'Cash',bank_transfer:'Bank transfer',check:'Cheque',credit_card:'Credit card',payment:'Payment',ways:'Payment options',pay:'Pay securely by card',selfPay:'Pay online by credit card',selfHelp:'Sign in to your personal account to view the current balance and make a payment.',fee:'A card processing fee will be added',cardTotal:'Total by card',currentFee:'The current amount will be shown before payment.',expiry:'Link valid until',bank:'Bank transfer',originalBank:'Original bank details (as registered):',updated:'If you have made a payment since this statement was issued, please let us update your balance before making another payment.',thanks:'Thank you,',disclaimer:'For information only; this is not an invoice or receipt.',fixedNote:'The agreed event total is not the sum of individual service prices.',guestNote:(n,price)=>'Pricing is based on '+n+' guests × '+price+' (VAT included).',exchange:(cur,rate)=>'Amounts in '+cur+'; system exchange rate: 1 USD = '+rate+' ILS.',unnamed:'Unnamed event'}
};
const languageOf=v=>v==='en'?'en':'he';
const docCopy=m=>copy[languageOf(m.language)];
const quoteStyleKeys=['quote_background_image','quote_text_color','quote_body_font_size','quote_title_font_size','quote_line_height','quote_summary_font_size','quote_summary_line_height','quote_event_details_font_size','quote_event_details_line_height','quote_margin_left_mm','quote_margin_right_mm','quote_margin_top_mm','quote_margin_bottom_mm'];
// Pass the same configured values to the quote stylesheet, without allowing
// arbitrary CSS or HTML in the PDF renderer.
function statementStyle(config){
 const result={};
 for(const key of quoteStyleKeys){
  const value=String(config[key]??'').trim();
  if(!value)continue;
  if(key==='quote_background_image'){
   const url=httpsUrl(value);if(url)result[key]=url.replace(/'/g,'%27').replace(/</g,'%3C').replace(/>/g,'%3E');
  }else if(key==='quote_text_color'){
   if(/^#[0-9a-f]{3,8}$/i.test(value))result[key]=value;
  }else if(/^\d+(?:\.\d+)?$/.test(value)&&Number(value)<=100)result[key]=value;
 }
 return result;
}


const round=value=>Math.round(value*100)/100;
const num=value=>Number.isFinite(Number(value))?Number(value):0;
const enabled=value=>value===true||value==='true';
const line=value=>String(value??'').replace(/[\r\n\t]+/g,' ').trim();
const date=value=>/^\d{4}-\d{2}-\d{2}/.test(value||'')?String(value).slice(0,10).split('-').reverse().join('.'):'';
const israelDay=now=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
const symbol=currency=>currency==='USD'?'$':'₪';
export const statementMoney=(amount,currency)=>symbol(currency)+num(amount).toLocaleString('he-IL',{minimumFractionDigits:2,maximumFractionDigits:2});
function convert(amount,from,to,rate){
 return from===to||!from?amount:from==='USD'&&to==='ILS'?amount*rate:from==='ILS'&&to==='USD'?amount/rate:amount;
}
export function statementRates(config){
 return {vatRate:(Number(config.vat_rate)||18)/100,exchangeRate:Number(config.usd_ils_exchange_rate)||3.6};
}
const order=(a,b)=>num(a.order_index)-num(b.order_index);
export const statementServices=rows=>[...rows].sort(order);
// Use the same default entity ordering as EventDetails before its stable
// order_index sort. Paginate the full set rather than truncate the statement.
export async function readStatementServices(entity,eventId){
 const rows=[];
 for(let skip=0;;skip+=500){
  const page=await entity.filter({event_id:eventId},undefined,500,skip);
  rows.push(...page);if(page.length<500)return rows;
 }
}
const pendingPayment=p=>p.payment_status==='pending';
function httpsUrl(url){
 try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password?u.href:null;}catch{return null;}
}
// Do not issue or reuse a QA, expired, partially paid, mismatched or ambiguous link.
export function findStatementLink(payments,financials,config,now=Date.now(),language='he'){
 const balance=round(financials.balance);
 if(balance<=0)return {state:'settled',link:null};
 if(config.billing_enabled!=='true'||config.invoice4u_env!=='production'||!config.invoice4u_clearing_company_type)
  return {state:'unavailable',link:null};
 const pending=payments.filter(pendingPayment);
 if(payments.some(p=>p.payment_status==='completed'&&!recordedPayment(p)))return {state:'blocked',link:null};
 if(!pending.length)return {state:'create',link:null};
 if(pending.length!==1)return {state:'blocked',link:null};
 const p=pending[0],url=httpsUrl(p.payment_link_url),fee=calculateProcessingFee(config,balance,language);
 if(p.is_payment_link!==true||p.invoice_environment!=='production'||p.agreement_id||p.charge_type!=='regular'||
    p.currency!==financials.currency||round(num(p.amount))!==balance||round(num(p.processing_fee_amount))!==fee.amount||
    !url||(p.link_expires_at&&!(Date.parse(p.link_expires_at)>now)))return {state:'blocked',link:null};
 return {state:'ready',link:{url,expiresAt:p.link_expires_at||'',fee:fee.amount,feeLabel:line(fee.label),chargeTotal:round(balance+fee.amount)}};
}
// Follow the actual card presentation: included packages, standalone services,
// then external packages and standalone. Child order is the saved order_index.
function addRows(event,services,catalog,packages,rate,vat,l){
 const currency=event.primary_currency||'ILS';
 const guest=enabled(event.is_price_per_guest)&&num(event.price_per_guest)>0&&num(event.guest_count)>0;
 const fixed=guest||(enabled(event.all_inclusive)&&num(event.all_inclusive_price)>0)||num(event.total_override)!==0;
 const name=s=>line(s.service_name||catalog.get(s.service_id)||l.service);
 const quantity=s=>num(s.quantity)||1;
 const member=s=>({name:name(s),quantity:quantity(s)});
 const visible=s=>s.show_price_in_quote!==false&&s.show_price!==false;
 const make=(s,{title=name(s),qty=quantity(s),price=num(s.custom_price),tax=s.includes_vat,children=[],kind='service',external=false,orphan=false}={})=>{
  const gross=convert(price*(tax?1:1+vat),s.currency||currency,currency,rate);
  const shown=!external&&!orphan&&!fixed&&visible(s);
  return {name:title,quantity:qty,kind,children,unit:shown?round(gross):null,total:shown?round(gross*qty):null,
    note:external?l.external:orphan?l.orphan:fixed?l.fixed:shown?'':l.hidden};
 };
 const group=(list,external)=>{
  const groups=new Map(),standalone=[];
  for(const s of list){
   if(s.is_package_main_item)groups.set(s.id,{row:s,legacy:false,children:[]});
   else if(s.package_id&&!s.parent_package_event_service_id&&!groups.has(s.package_id))
     groups.set(s.package_id,{row:s,legacy:true,children:[]});
  }
  for(const s of list){
   if(s.is_package_main_item)continue;
   const key=s.parent_package_event_service_id||s.package_id;
   if(key&&groups.has(key))groups.get(key).children.push(s);
   else standalone.push(s);
  }
  const bundle=[...groups.values()].sort((a,b)=>{
   const ord=g=>g.legacy?Math.min(...g.children.map(x=>num(x.order_index))):num(g.row.order_index);
   return ord(a)-ord(b);
  }).map(({row:s,legacy,children})=>make(s,{title:line(s.package_name||(!legacy&&s.service_name)||packages.get(s.package_id)||l.package),
    qty:legacy?1:quantity(s),price:legacy?num(s.package_price):num(s.custom_price),tax:legacy?s.package_includes_vat:s.includes_vat,
    kind:'package',children:children.map(member),external}));
  return [...bundle,...standalone.map(s=>make(s,{external,orphan:!!s.parent_package_event_service_id,kind:external?'external':'service'}))];
 };
 const rows=[...group(services.filter(s=>!s.is_external),false),...group(services.filter(s=>s.is_external),true)];
 let pricingNote='';
 if(guest)pricingNote=l.guestNote(num(event.guest_count),statementMoney(num(event.price_per_guest)*(1+vat),currency));
 else if(fixed)pricingNote=l.fixedNote;
 return {rows,pricingNote};
}
export function buildAccountStatement({event,services=[],payments=[],config={},catalog=new Map(),packages=new Map(),now=Date.now(),language='he'}){
 language=languageOf(language);const l=copy[language];
 const {vatRate,exchangeRate}=statementRates(config),sorted=statementServices(services);
 const paid=payments.filter(recordedPayment),regular=paid.filter(p=>p.charge_type!=='exceptional');
 const financials=calculateEventBalance(event,sorted,regular,vatRate,exchangeRate);
 const gross=calculateEventBalance({...event,discount_amount:0},sorted,[],vatRate,exchangeRate).finalTotal;
 const currency=financials.currency;
 const paymentRow=p=>({date:date(p.payment_date),method:l[p.payment_method]||l.payment,
   amount:round(convert(num(p.amount),p.currency||currency,currency,exchangeRate)),
   original:p.currency&&p.currency!==currency?statementMoney(num(p.amount),p.currency):''});
 const paymentsByDate=(a,b)=>String(a.payment_date||'').localeCompare(String(b.payment_date||''))||String(a.id||'').localeCompare(String(b.id||''));
 const paymentRows=[...regular].sort(paymentsByDate).map(paymentRow);
 const separatePayments=paid.filter(p=>p.charge_type==='exceptional').sort(paymentsByDate).map(paymentRow);
 const {rows,pricingNote}=addRows(event,sorted,catalog,packages,exchangeRate,vatRate,l);
 const result=findStatementLink(payments,financials,event.stored_card_qa_only||event.whatsapp_buttons_qa_fixture?{...config,invoice4u_env:'qa'}:config,now,language);
 let {state,link}=result;
 // Use a fresh-balance, authenticated client route if available. It creates no
 // pending record merely by opening or exporting a statement.
 if(state==='create'&&config.client_clearing_allowed==='true'&&getClientContacts(event).some(c=>String(c.email||'').includes('@'))){
  const fee=calculateProcessingFee(config,financials.balance,language);
  state='self';link={url:'https://pulse-system.base44.app/EventDetails?id='+encodeURIComponent(event.id)+'&clearing=self&lang='+language,
    kind:'self',fee:fee.amount,chargeTotal:round(financials.balance+fee.amount)};
 }
 const rawBank=String(config.company_bank_details||'').trim(),englishBank=String(config.company_bank_details_en||'').trim();
 const bankTranslationMissing=language==='en'&&financials.balance>0&&isHebrew(rawBank)&&(!englishBank||isHebrew(englishBank));
 const bankDetails=financials.balance>0?(language==='en'?(bankTranslationMissing?rawBank:englishBank||rawBank):rawBank):'';
 const mixed=sorted.some(s=>s.currency&&s.currency!==currency)||paid.some(p=>p.currency&&p.currency!==currency);
 const title=line(event.event_name||event.family_name||getEventDisplayName(event));
 return {language,title:language==='en'&&title==='אירוע ללא שם'?l.unnamed:title, family:line(event.family_name)!==title?line(event.family_name):'',
  eventDate:date(event.event_date),asOf:date(israelDay(now)),business:line(customerBusinessName(config,language)),
  currency,rows,pricingNote,paymentRows,separatePayments,summary:{gross,discount:round(gross-financials.finalTotal),
    total:financials.finalTotal,paid:financials.totalPaid,balance:financials.balance},
  exchangeNote:mixed?l.exchange(currency,exchangeRate):'',quoteStyle:statementStyle(config),
  bankDetails,bankTranslationMissing,link,linkState:state};
}
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stateLabel=(balance,l)=>balance>0?l.due:balance<0?l.credit:l.settled;
function feeLine(m,l,money){
 return m.link?.fee>0?l.fee+': '+money(m.link.fee)+' · '+l.cardTotal+': '+money(m.link.chargeTotal)+(m.link.kind==='self'?'. '+l.currentFee:''):'';
}
export function accountStatementText(m){
 const l=docCopy(m),money=n=>statementMoney(n,m.currency);
 const lines=[m.business,l.title+' | '+m.title,m.family,m.eventDate?l.eventDate+': '+m.eventDate:'',l.asOf+m.asOf,'',l.services+' ('+l.vat+')'];
 if(!m.rows.length)lines.push(l.emptyServices);
 for(const r of m.rows){
  lines.push('• '+r.name+' · '+l.quantity+' '+r.quantity+(r.total===null?' — '+r.note:r.kind==='package'?' — '+money(r.total):' × '+money(r.unit)+' = '+money(r.total)));
  for(const c of r.children)lines.push('  – '+c.name+(c.quantity!==1?' × '+c.quantity:''));
 }
 if(m.pricingNote)lines.push(m.pricingNote);
 lines.push('',l.paidSection);
 if(!m.paymentRows.length)lines.push(l.noPayments);
 for(const p of m.paymentRows)lines.push('• '+[p.date,p.method,money(p.amount)+(p.original?' ('+p.original+')':'')].filter(Boolean).join(' · '));
 if(m.separatePayments.length){
  lines.push(l.separate+':');
  for(const p of m.separatePayments)lines.push('• '+[p.date,p.method,money(p.amount)+(p.original?' ('+p.original+')':'')].filter(Boolean).join(' · '));
 }
 lines.push('',l.summary);
 if(m.summary.discount!==0)lines.push(l.beforeDiscount+': '+money(m.summary.gross),l.discount+': '+money(m.summary.discount));
 lines.push(l.totalVat+': '+money(m.summary.total),l.paid+': '+money(m.summary.paid),
  stateLabel(m.summary.balance,l)+(m.summary.balance!==0?': '+money(Math.abs(m.summary.balance)):''));
 if(m.exchangeNote)lines.push(m.exchangeNote);
 if(m.summary.balance>0){
  if(m.link){
   lines.push('',(m.link.kind==='self'?l.selfPay:l.pay)+': '+m.link.url);
   if(feeLine(m,l,money))lines.push(feeLine(m,l,money));
   if(m.link.kind==='self')lines.push(l.selfHelp);
   if(m.link.expiresAt)lines.push(l.expiry+': '+date(m.link.expiresAt));
  }
  if(m.bankDetails)lines.push('',l.bank+':',...(m.bankTranslationMissing?[l.originalBank]:[]),m.bankDetails);
  lines.push('',l.updated);
 }
 lines.push('',l.thanks,m.business,'',l.disclaimer);
 return lines.filter((v,i)=>v||i>4).join('\n').replace(/\n{3,}/g,'\n\n');
}
export function accountStatementHtml(m){
 const l=docCopy(m),dir=m.language==='en'?'ltr':'rtl',style=m.quoteStyle||{};
 const money=n=>esc(statementMoney(n,m.currency)),amount=n=>'<bdi class="amount">'+money(n)+'</bdi>';
 const row=(label,value,cls='')=>'<tr class="'+cls+'"><td class="label">'+esc(label)+'</td><td class="numeric value">'+amount(value)+'</td></tr>';
 const paymentRows=rows=>rows.map(p=>'<tr><td>'+esc(p.date)+'</td><td>'+esc(p.method)+'</td><td class="numeric">'+amount(p.amount)+(p.original?'<small> ('+esc(p.original)+')</small>':'')+'</td></tr>').join('');
 const items=m.rows.map(r=>'<tr><td><strong>'+esc(r.name)+'</strong>'+(r.note?'<small>'+esc(r.note)+'</small>':'')+'</td><td class="numeric">'+esc(r.quantity)+'</td><td class="numeric">'+(r.unit===null||r.kind==='package'?'—':amount(r.unit))+'</td><td class="numeric">'+(r.total===null?'—':amount(r.total))+'</td></tr>'+
  r.children.map(c=>'<tr class="package-member"><td colspan="4"><span class="package-service-bullet">•</span>'+esc(c.name)+(c.quantity!==1?' × '+esc(c.quantity):'')+'</td></tr>').join('')).join('');
 const payTable=rows=>'<table class="statement-table"><thead><tr><th>'+l.date+'</th><th>'+l.method+'</th><th class="numeric">'+l.amount+'</th></tr></thead><tbody>'+paymentRows(rows)+'</tbody></table>';
 // Share quote CSS and its exact per-page background and print margins. The
 // supplemental CSS affects only the compact statement structure.
 return '<!doctype html><html lang="'+languageOf(m.language)+'" dir="'+dir+'"><head><meta charset="utf-8"><title>'+l.title+'</title>'+quoteDocumentStyle(style)+
 '<style>.statement-shell{border:0;margin:0}.statement-shell>thead>tr>td,.statement-shell>tfoot>tr>td,.statement-shell>tbody>tr>td{padding:0;border:0}.statement-shell>thead{display:table-header-group}.statement-shell>tfoot{display:table-footer-group}.statement-content{text-align:start}.brand{font-weight:700;color:#8B0000;border-bottom:2px solid #DAA520;padding-bottom:6px}h1{font-size:1.55em;margin:14px 0 4px;color:#8B0000}.statement-content .section-title{margin:16px 0 6px;padding-bottom:4px;break-after:avoid;font-size:1.04em}.meta,small{color:#666}small{display:block;font-size:.82em}.statement-table{margin:0 0 8px}.statement-table th,.statement-table td{text-align:start;padding:5px 7px;border-bottom:1px solid rgba(218,165,32,.35);vertical-align:top;font-size:.92em}.statement-table th{background:rgba(248,248,248,.65)}.statement-table thead{display:table-header-group}.statement-table tr{break-inside:avoid}.statement-table .numeric,.numeric{text-align:end;white-space:nowrap}.amount{direction:ltr;unicode-bidi:isolate}.package-member td{padding-inline-start:18px;font-size:.86em;border-bottom:1px solid rgba(218,165,32,.15)}.package-member .package-service-bullet{margin-inline-end:6px;margin-inline-start:0}.summary{padding:6px 0;break-inside:avoid;margin-top:12px}.summary table{margin:0}.summary .label{text-align:start}.summary .value{text-align:end}.summary .balance td{font-size:1.12em;font-weight:700;color:#8B0000;border-top:2px solid #DAA520;padding-top:7px}.pay{border-top:1px solid #DAA520;margin-top:10px;break-inside:avoid}.pay .section-title{border:0;margin:8px 0 4px}.bank{white-space:pre-wrap;overflow-wrap:anywhere}.button{display:inline-block;background:#8B0000;color:white;padding:5px 13px;text-decoration:none;border-radius:4px;margin:3px 0}.foot{font-size:.82em;color:#666;margin-top:14px;border-top:1px solid #DAA520;padding-top:6px}p{margin:4px 0}</style></head><body>'+
 '<table class="statement-shell"><thead><tr><td><div style="height:'+(style.quote_margin_top_mm||'20')+'mm"></div></td></tr></thead><tbody><tr><td><div class="page-content statement-content">'+
 '<div class="brand">'+esc(m.business)+'</div><h1>'+l.title+'</h1><strong>'+esc(m.title)+'</strong>'+(m.family?' · '+esc(m.family):'')+
 '<div class="meta">'+(m.eventDate?l.eventDate+': '+esc(m.eventDate)+' · ':'')+l.asOf+esc(m.asOf)+'</div>'+
 '<h2 class="section-title">'+l.services+' <small style="display:inline">('+l.vat+')</small></h2>'+
 (m.rows.length?'<table class="statement-table"><thead><tr><th>'+l.item+'</th><th class="numeric">'+l.quantity+'</th><th class="numeric">'+l.unit+'</th><th class="numeric">'+l.total+'</th></tr></thead><tbody>'+items+'</tbody></table>':'<p>'+l.emptyServices+'</p>')+
 (m.pricingNote?'<p class="meta">'+esc(m.pricingNote)+'</p>':'')+
 '<h2 class="section-title">'+l.paidSection+'</h2>'+(m.paymentRows.length?payTable(m.paymentRows):'<p>'+l.noPayments+'</p>')+
 (m.separatePayments.length?'<h2 class="section-title">'+l.separate+'</h2>'+payTable(m.separatePayments):'')+
 '<section class="summary"><table class="summary-table">'+(m.summary.discount!==0?row(l.beforeDiscount,m.summary.gross)+row(l.discount,m.summary.discount):'')+
 row(l.totalVat,m.summary.total)+row(l.paid,m.summary.paid)+row(stateLabel(m.summary.balance,l),Math.abs(m.summary.balance),'balance')+
 '</table>'+(m.exchangeNote?'<small>'+esc(m.exchangeNote)+'</small>':'')+'</section>'+
 (m.summary.balance>0&&(m.link||m.bankDetails)?'<section class="pay"><h2 class="section-title">'+l.ways+'</h2>'+
   (m.link?'<a class="button" href="'+esc(m.link.url)+'">'+(m.link.kind==='self'?l.selfPay:l.pay)+'</a>'+(feeLine(m,l,n=>statementMoney(n,m.currency))?'<p>'+esc(feeLine(m,l,n=>statementMoney(n,m.currency)))+'</p>':'')+(m.link.kind==='self'?'<small>'+l.selfHelp+'</small>':'')+(m.link.expiresAt?'<small>'+l.expiry+': '+esc(date(m.link.expiresAt))+'</small>':''):'')+
   (m.bankDetails?'<p><strong>'+l.bank+'</strong></p>'+(m.bankTranslationMissing?'<small>'+l.originalBank+'</small>':'')+'<div class="bank" dir="'+(m.bankTranslationMissing?'rtl':dir)+'">'+esc(m.bankDetails)+'</div>':'')+'</section>':'')+
 '<div class="foot">'+(m.summary.balance>0?l.updated+'<br>':'')+l.thanks+' '+esc(m.business)+'<br>'+l.disclaimer+'</div></div></td></tr></tbody>'+
 '<tfoot><tr><td><div style="height:'+(style.quote_margin_bottom_mm||'35')+'mm"></div></td></tr></tfoot></table></body></html>';
}
export async function statementRevision(model){
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(model)));
 return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
export async function loadAccountStatement(client,eventId,language='he'){
 language=languageOf(language);
 const db=client.asServiceRole.entities;
 const event=await db.Event.get(eventId);
 if(!event)return null;
 const keys=['vat_rate','usd_ils_exchange_rate','business_name','company_name','business_name_en','company_name_en','company_bank_details','company_bank_details_en','billing_enabled','invoice4u_env','invoice4u_clearing_company_type','client_clearing_allowed','processing_fee_enabled','processing_fee_type','processing_fee_value','processing_fee_label','processing_fee_label_en',...quoteStyleKeys];
 const [services,payments,settings,index]=await Promise.all([
  readStatementServices(db.EventService,eventId),readAll(db.Payment,{event_id:eventId}),readAll(db.AppSettings,{setting_key:{$in:keys}}),
  loadQuoteTranslations(client,language)
 ]);
 const sids=[...new Set(services.filter(s=>!s.service_name&&s.service_id).map(s=>s.service_id))];
 const pids=[...new Set(services.filter(s=>!s.package_name&&s.package_id&&!s.parent_package_event_service_id&&(!s.is_package_main_item||!s.service_name)).map(s=>s.package_id))];
 const [catalog,packages]=await Promise.all([sids.length?readAll(db.Service,{id:{$in:sids}}):[],pids.length?readAll(db.Package,{id:{$in:pids}}):[]]);
 let modelEvent=event,modelServices=services,modelCatalog=catalog,modelPackages=packages;
 if(language==='en'){
  const missing=new Set(),samples=[];
  const translate=(entity,id,key,source,label)=>{
   if(!source||!isHebrew(source))return source;
   const temp=new Set(),translated=translateOrMissing(index,entity,id,key,source,temp,label);
   if(!temp.size)return translated;
   // The existing editor can review catalog-independent or renderer-only
   // names against the exact source, without making edits to Hebrew data.
   const fallback=new Set(),fragment=translateOrMissing(index,'Event',event.id,quoteVisibleFragmentField(source),source,fallback,'document.visible_text');
   if(!fallback.size)return fragment;
   if(label==='document.visible_text'){missing.add(label);if(samples.length<12)samples.push(source);}
   else missing.add(label);
   return source;
  };
  modelEvent={...event};
  // The quote editor often reviewed only family_name when it is the same
  // source as event_name. Reuse that exact name in either field; never ask
  // for a duplicate spelling of the very same source.
  if(event.event_name&&event.event_name===event.family_name){
   const both=new Set(),family=translateOrMissing(index,'Event',event.id,'family_name',event.family_name,both);
   const other=new Set(),name=translateOrMissing(index,'Event',event.id,'event_name',event.event_name,other);
   const translated=!both.size?family:!other.size?name:translate('Event',event.id,'family_name',event.family_name,'event.family_name');
   modelEvent.event_name=modelEvent.family_name=translated;
  }else{
   for(const key of ['event_name','family_name'])modelEvent[key]=translate('Event',event.id,key,event[key],'event.'+key);
  }
  if(!event.event_name&&!event.family_name){
   const name=getEventDisplayName(event);
   modelEvent.event_name=name==='אירוע ללא שם'?copy.en.unnamed:translate('Event',event.id,quoteVisibleFragmentField(name),name,'document.visible_text');
  }
  // Only one name for each package; never require translations of package
  // descriptions, supplier notes or other labels that are not printed.
  const firstLegacy=new Set();
  modelServices=statementServices(services).map(s=>{
   const result={...s};
   if(!s.is_package_main_item||!s.package_name)
    result.service_name=translate('EventService',s.id,'service_name',s.service_name,'service.'+s.id+'.service_name');
   const legacy=s.package_id&&!s.parent_package_event_service_id&&!s.is_package_main_item;
   const legacyKey=String(!!s.is_external)+':'+s.package_id;
   if(s.is_package_main_item||legacy&&!firstLegacy.has(legacyKey)){
    if(legacy)firstLegacy.add(legacyKey);
    result.package_name=translate('EventService',s.id,'package_name',s.package_name,'service.'+s.id+'.package_name');
   }
   return result;
  });
  modelCatalog=catalog.map(s=>({...s,service_name:translate('Service',s.id,'service_name',s.service_name,'catalog.'+s.id+'.service_name')}));
  modelPackages=packages.map(p=>({...p,package_name:translate('Package',p.id,'package_name',p.package_name,'document.visible_text')}));
  try{ensureCompleteEnglish(missing);}catch(e){e.samples=samples;throw e;}
 }
 return buildAccountStatement({event:modelEvent,services:modelServices,payments,config:Object.fromEntries(settings.map(s=>[s.setting_key,s.setting_value])),
  catalog:new Map(modelCatalog.map(s=>[s.id,s.service_name])),packages:new Map(modelPackages.map(p=>[p.id,p.package_name])),language});
}
