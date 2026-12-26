// TEMPORARY. Remove together with the quote_format_test branch in whatsappSend.ts.
import {resolveMessageQuote} from './greenAssignmentQuote.ts';
import {PULSE_ORIGIN} from './notificationValidation.ts';
const OWNER='natib8000@gmail.com';
const reply=[{buttonId:'quote_test_yes',buttonText:'אישור (בדיקה)'},
 {buttonId:'quote_test_no',buttonText:'דחייה (בדיקה)'}];

export async function quoteFormatProbe(input:any):Promise<{method:string;body:any}|null>{
 const {client,job,provider,chatId,text,toChatId}=input;
 const [owner]=await client.asServiceRole.entities.User.filter({email:OWNER},'-created_date',1);
 if(provider!=='green'||owner?.role!=='admin'||!owner.phone||toChatId(owner.phone)!==chatId)return null;
 const {quotedMessageId}=await resolveMessageQuote({client,job,provider,
  senderAccountId:input.senderAccountId,getGreenMessage:input.getGreenMessage});
 if(!quotedMessageId)return null;
 if(job.source_id==='reply_buttons')return {method:'sendInteractiveButtonsReply',
  body:{chatId,body:text,buttons:reply,quotedMessageId}};
 if(job.source_id==='mixed_buttons')return {method:'sendInteractiveButtons',
  body:{chatId,body:text,quotedMessageId,buttons:[...reply.map(b=>({type:'reply',...b})),
   {type:'url',buttonId:'quote_test_url',buttonText:'כניסה למערכת',url:PULSE_ORIGIN}]}};
 if(job.source_id==='poll')return {method:'sendPoll',
  body:{chatId,message:text,options:reply.map(b=>({optionName:b.buttonText})),
   multipleAnswers:false,quotedMessageId}};
 return null;
}
