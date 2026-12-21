const clean = v => typeof v === 'string' ? v.replace(/[\r\n*_~`<>]/g,' ').replace(/\s+/g,' ').trim().slice(0,90) : '';
export const defaultCopy = {
 he: {
  ask: '{{greeting}}\n\nשלחנו לכם לאחרונה הצעת מחיר {{occasion}}, ורצינו לשאול אם היא עדיין רלוונטית עבורכם.\n\nאם כן, אפשר לבחור ב״נשמח להתקדם״ או ב״שיחה עם המשרד״ כדי לדבר איתנו על הפרטים.\n\nואם בינתיים התוכניות השתנו, נשמח לעדכון קצר בלחיצה על ״כבר לא רלוונטי״.\n\nתודה רבה והמשך יום נעים,\nצוות שירת הנבל',
  thanks: 'תודה שחזרתם אלינו.\n\nשמחנו להכיר. {{wish}}\n\nנשמח להיפגש בהמשך הדרך,\nצוות שירת הנבל',
  proceed: 'שמחים לשמוע!\n\nקיבלנו את העדכון. ניצור איתכם קשר בהקדם כדי לעבור יחד על הפרטים ולהתקדם לסגירת האירוע.\n\nהמשך יום נעים,\nצוות שירת הנבל',
  close: 'שמחים לשמוע!\n\nאפשר להמשיך לסגירת האירוע בלחיצה על הכפתור למטה. אם יש משהו שתרצו לשאול או לדייק לפני הסגירה, אנחנו כאן בשמחה.\n\nצוות שירת הנבל'
 },
 en: {
  ask: '{{greeting}}\n\nWe recently sent you a quote for {{occasion}}. Are you still interested?\n\nChoose “Let’s proceed” to take the next step or “Chat with us” to discuss the details. If your plans have changed, just tap “No longer interested”.\n\nThank you and have a lovely day,\nShirat HaNevel',
  thanks: 'Thank you for letting us know. It was a pleasure meeting you. {{wish}}\n\nWe hope our paths cross again,\nShirat HaNevel',
  proceed: 'Great to hear from you! We’ll be in touch soon to go over the details and take the next step together.\n\nShirat HaNevel',
  close: 'Great to hear from you! Tap below to continue your booking. If you’d like to discuss any details first, we’re happy to help.\n\nShirat HaNevel'
 }
};
export function quoteWords(e,contact,lang) {
 const en=lang==='en';
 const safe=v=>en&&/[א-ת]/.test(clean(v))?'':clean(v);
 const name=safe(contact?.name), child=safe(e.child_name), title=safe(e.event_name);
 const date=/^\d{4}-\d\d-\d\d/.test(e.event_date||'')?e.event_date.slice(0,10).split('-').reverse().join('/'):'';
 const greeting=en?(name?'Hi '+name+',':'Hello,'):(name?'היי '+name+', מה שלומך?':'שלום, מה שלומכם?');
 let occasion=en?'your event':'לאירוע שלכם';
 let wish=en?'We wish you a wonderful event.':'מאחלים לכם הצלחה בהכנות ואירוע נהדר.';
 if(['bar_mitzvah','bat_mitzvah'].includes(e.event_type)){
  const bar=e.event_type==='bar_mitzvah';
  occasion=en?(child?child+'’s ':'the ')+(bar?'Bar':'Bat')+' Mitzvah':
    (bar?'לבר המצווה':'לבת המצווה')+(child?' של '+child:'');
  wish=en?'Mazel tov! Wishing your family a joyful celebration.':
    'מאחלים לכם המון מזל טוב, הרבה נחת'+(child?' מ'+child:'')+' ושמחה שתיזכר עוד שנים רבות.';
 }else if(e.event_type==='wedding'){
  occasion=en?'your wedding':'לחתונה';
  wish=en?'Congratulations and best wishes for a lifetime of happiness.':'מאחלים לכם המון מזל טוב, אהבה ושנים רבות של שמחה יחד.';
 }else if(['corporate','company','business'].includes(e.event_type)||/אירוע חברה|כנס חברה|company event/i.test(title)){
  occasion=en?'your company event':'לאירוע החברה';
  wish=en?'Wishing you and your team a successful event.':'מאחלים לכם ולצוות כולו אירוע מוצלח והרבה הצלחה בהמשך.';
 }else if(title)occasion=en?'the event “'+title+'”':'לאירוע ״'+title+'״';
 if(date)occasion+=(en?' on ':' בתאריך ')+date;
 return {greeting,occasion,wish};
}
export function renderQuote(stage,words,lang,custom={}){
 const copy=custom?.[lang]?.[stage]?.trim()||defaultCopy[lang][stage];
 return copy.replace(/\{\{(greeting|occasion|wish)\}\}/g,(_,key)=>words[key]);
}
export function localTime(now){
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jerusalem',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
 const get=k=>parts.find(p=>p.type===k).value;
 return get('year')+'-'+get('month')+'-'+get('day')+'T'+get('hour')+':'+get('minute');
}
export function dueTime(delivered,days,time){
 const date=new Date(localTime(new Date(delivered)).slice(0,10)+'T00:00:00Z');
 date.setUTCDate(date.getUTCDate()+days);
 return date.toISOString().slice(0,10)+'T'+time;
}
export function latestQuote(event){
 return [...(event.quote_history||[])].filter(q=>q.file_uri&&q.created_at).sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at))[0];
}
export function eligible(e,q,state,payments,agreements,now){
 const latest=latestQuote(e);
 return e.status===(state==='cancelled'?'cancelled':'quote')&&
  e.event_date?.slice(0,10)>localTime(now).slice(0,10)&&!e.whatsapp_buttons_qa_fixture&&!e.stored_card_qa_only&&
  !!latest&&latest.created_at===q.created&&latest.file_uri===q.file&&
  !payments.some(p=>!['cancelled','failed'].includes(p.payment_status))&&
  !agreements.some(a=>a.signed_at||a.completed_at||a.deposit_received>0||a.deposit_state==='paid'||a.busy_operation);
}
