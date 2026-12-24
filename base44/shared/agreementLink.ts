// A link grants access to verification only. All protected operations still need a live session.
export const replacementMessage='הקישור הזה בוטל כי הופקה גרסה חדשה יותר של ההסכם או קישור חדש. יש לפתוח את הקישור האחרון שקיבלתם מהמשרד.';
export const renewalMessage='יש לאמת מחדש את מספר הטלפון באמצעות אותו קישור.';
export const quotaMessage='מכסת האימות הזמנית מוצתה. ניתן לנסות שוב כעבור 24 שעות או לפנות למשרד.';
export async function checkAgreementAccess(a:any,body:any,sessionOnly:boolean,digest:(v:string)=>Promise<string>,now=Date.now()){
 const unavailable='הקישור אינו זמין או בוטל';
 if(!a||a.state==='cancelled')return unavailable;
 if(!a.active)return a.superseded_by_id||a.state==='issued'?replacementMessage:unavailable;
 const matches=async (value:any,hash:any)=>!!hash&&typeof value==='string'&&value.length>0&&value.length<=100&&await digest(value)===hash;
 if(Date.parse(a.session_expires_at)>now&&await matches(body.session,a.session_hash))return null;
 if(await matches(body.token,a.link_hash)||await matches(body.token,a.completion_link_hash))return sessionOnly?renewalMessage:null;
 if((a.link_hash||a.completion_link_hash)&&typeof body.token==='string'&&/^[a-f0-9-]{72}$/i.test(body.token))return replacementMessage;
 return unavailable;
}
export function otpWindow(a:any,now=Date.now()){
 const start=Date.parse(a.otp_window_started_at||a.otp_sent_at);
 const reset=Number.isFinite(start)&&now-start>=86400000;
 return {otp_window_started_at:new Date(reset||!Number.isFinite(start)?now:start).toISOString(),
  otp_sends:reset?0:a.otp_sends||0,otp_attempts:reset?0:a.otp_attempts||0};
}

// One-tap entry from the WhatsApp verification message. The token is an HMAC
// over the CURRENT code hash, so nothing extra is stored: a new code, any
// successful verification or the 10-minute expiry invalidates it.
export const entryMessage='הכניסה הזו כבר נוצלה או שפג תוקפה. אפשר לחזור לעמוד שכבר נפתח, או להיכנס דרך הקישור האחרון שקיבלתם ולבקש קוד חדש.';
const ENTRY_TOKEN=/^[a-f0-9]{64}$/;
export async function agreementEntryToken(secret:string,id:string,revision:any,codeHash:string){
 if(String(secret||'').length<32||!id||!/^[1-9][0-9]*$/.test(String(revision??''))||!ENTRY_TOKEN.test(codeHash||''))return '';
 const bytes=(v:string)=>new TextEncoder().encode(v);
 const key=await crypto.subtle.importKey('raw',bytes(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const mac=await crypto.subtle.sign('HMAC',key,bytes(JSON.stringify(['agreement-entry-v1',id,String(revision),codeHash])));
 return Array.from(new Uint8Array(mac),v=>v.toString(16).padStart(2,'0')).join('');
}
// Every refusal is the same message, so the endpoint reveals nothing about an ID.
export async function checkAgreementEntry(a:any,token:any,secret:string,now=Date.now()){
 if(!a?.active||a.state==='cancelled'||typeof token!=='string'||!ENTRY_TOKEN.test(token)||
  !(Date.parse(a.otp_expires_at)>now)||(a.otp_attempts||0)>=5)return entryMessage;
 const expected=await agreementEntryToken(secret,a.id,a.otp_issued_revision,a.otp_hash);
 if(!expected)return entryMessage;
 let difference=0;
 for(let i=0;i<expected.length;i++)difference|=expected.charCodeAt(i)^token.charCodeAt(i);
 return difference?entryMessage:null;
}
