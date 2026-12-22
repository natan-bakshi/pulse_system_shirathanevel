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
