// Pure identity rules shared by the browser and the server. No data access here.
// Both rules are switched on and off by the administrator, each with its own minimum in
// shekels (VAT and processing fee included). Until they are saved once, these apply.
export const identityRuleDefaults={invoice_identity_enabled:'true',invoice_identity_min_amount:'6000',cash_warning_enabled:'true',cash_warning_min_amount:'6000'};
const DOCUMENTS_WITH_IDENTITY=['invoice','invoice_receipt','receipt'];
export const identityRequiredMessage='במסמך בסכום הזה חובה להזין ת.ז. או ח.פ. של הלקוח';
export const identityInvalidMessage='מספר הזהות או הח.פ. אינו תקין. יש לבדוק את הספרות, או לסמן דרכון / מזהה זר';
export const signerIdentityMessage='יש להזין תעודת זהות תקינה, או לסמן דרכון ולהזין את מספרו. אם השדה אינו מופיע, יש לרענן את העמוד';

// Israeli ID and company numbers share the same nine digits and check digit.
export function normalizeIdentity(value,type='il'){
 const compact=String(value??'').replace(/[\s\-\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,'');
 if(type==='passport')return /^(?=.*\d)[A-Za-z0-9]{5,20}$/.test(compact)?{number:compact.toUpperCase(),type}:null;
 if(!/^\d{5,9}$/.test(compact))return null;
 const number=compact.padStart(9,'0');
 if(/^0+$/.test(number))return null;
 const sum=[...number].reduce((total,digit,i)=>{const n=Number(digit)*(i%2+1);return total+(n>9?n-9:n);},0);
 return sum%10===0?{number,type:'il'}:null;
}
// An empty or broken amount falls back to the default, so a typing slip never disables a rule.
export const validMinimum=value=>String(value??'').trim()!==''&&Number.isFinite(Number(value))&&Number(value)>=0;
const ruleMinimum=(settings,rule)=>{
 if((settings?.[rule+'_enabled']??identityRuleDefaults[rule+'_enabled'])!=='true')return null;
 const value=settings?.[rule+'_min_amount'];
 return Number(validMinimum(value)?value:identityRuleDefaults[rule+'_min_amount']);
};
const inShekels=(amount,currency,settings)=>(Number(amount)||0)*(currency==='USD'?Number(settings?.usd_ils_exchange_rate)||3.6:1);
export function amountNeedsIdentity(amount,currency='ILS',settings={}){
 const minimum=ruleMinimum(settings,'invoice_identity');
 return minimum!==null&&inShekels(amount,currency,settings)>minimum;
}
export const documentNeedsIdentity=(documentType,amount,currency,settings)=>
 DOCUMENTS_WITH_IDENTITY.includes(documentType)&&amountNeedsIdentity(amount,currency,settings);
// All cash of one event together. Returns null when there is nothing to warn about.
export function cashWarning(payments,currency='ILS',settings={}){
 const minimum=ruleMinimum(settings,'cash_warning');
 if(minimum===null)return null;
 const total=payments.filter(p=>(p.payment_method||p.type)==='cash').reduce((sum,p)=>sum+inShekels(p.amount,p.currency||currency,settings),0);
 return total>minimum?{total:Math.round(total*100)/100,minimum}:null;
}
// Photos are kept until one year after the event. Dates are YYYY-MM-DD strings.
export function photoExpired(eventDate,today){
 const date=String(eventDate||'').slice(0,10);
 return /^\d{4}-\d{2}-\d{2}$/.test(date)&&String(Number(date.slice(0,4))+1).padStart(4,'0')+date.slice(4)<=today;
}
export const identityNote=(identity,language='he')=>!identity?'':
 (language==='en'?(identity.type==='passport'?'Passport: ':'ID / company no.: '):(identity.type==='passport'?'דרכון: ':'ת.ז. / ח.פ.: '))+identity.number;

const text=value=>String(value??'').trim().replace(/\s+/g,' ');
const phoneKey=value=>{const digits=String(value??'').replace(/\D/g,'');return digits.length>=9?digits.slice(-9):'';};
// Older contacts have no id, and a phone may be shared by both parents. A phone alone
// therefore identifies a person only when exactly one contact of the event uses it.
export function findContact(contacts,person){
 const byId=person?.id&&contacts.find(c=>c.id===person.id);
 if(byId)return byId;
 const name=text(person?.name),phone=phoneKey(person?.phone);
 const named=name?contacts.filter(c=>text(c.name)===name):[];
 if(named.length===1)return named[0];
 if(named.length>1)return named.find(c=>phoneKey(c.phone)===phone)||null;
 const phoned=phone?contacts.filter(c=>phoneKey(c.phone)===phone):[];
 return phoned.length===1?phoned[0]:null;
}
export function findIdentityRow(rows,contact,contacts){
 if(!contact)return null;
 const own=contact.id&&rows.find(row=>row.contact_id===contact.id);
 if(own)return own;
 return rows.find(row=>!contacts.some(c=>c.id&&c.id===row.contact_id)&&
  findContact(contacts,{name:row.contact_name,phone:row.phone})===contact)||null;
}
// Default for an invoice: the payer's own number, otherwise the number given by the signer.
export function pickIdentity(rows,contacts,payer={}){
 const own=row=>row?.id_number?{number:row.id_number,type:row.id_type||'il',name:row.contact_name||'',source:'contact'}:null;
 const signed=row=>row?.signed_id_number?{number:row.signed_id_number,type:row.signed_id_type||'il',name:row.signed_name||row.contact_name||'',source:'signature'}:null;
 const row=findIdentityRow(rows,findContact(contacts,payer),contacts);
 if(row?.id_number)return own(row);
 const latest=rows.filter(r=>r.signed_id_number).sort((a,b)=>String(b.signed_at).localeCompare(String(a.signed_at)))[0];
 if(latest)return signed(latest);
 const known=rows.filter(r=>r.id_number);
 return known.length===1?own(known[0]):null;
}
