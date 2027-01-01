// Friendly, purpose-specific public validation messages. Never soften the
// signed agreement or turn an uncertain payment/send state into a retry prompt.
const errors={
 'הכניסה הזו כבר נוצלה או שפג תוקפה. אפשר לחזור לעמוד שכבר נפתח, או להיכנס דרך הקישור האחרון שקיבלתם ולבקש קוד חדש.':'This entry button was already used or has expired. Go back to the page you already opened, or use the latest link we sent you and request a new code.',
 'הקישור הזה בוטל כי הופקה גרסה חדשה יותר של ההסכם או קישור חדש. יש לפתוח את הקישור האחרון שקיבלתם מהמשרד.':'This link was cancelled because a newer agreement or link was issued. Please open the latest link from the office.',
 'יש לאמת מחדש את מספר הטלפון באמצעות אותו קישור.':'Please verify your phone again using this same link.',
 'מכסת האימות הזמנית מוצתה. ניתן לנסות שוב כעבור 24 שעות או לפנות למשרד.':'The temporary verification limit was reached. Try again in 24 hours or contact the office.',
 'יש להסיר את האזכור לחיוב חריג מהנוסח המותאם לפני שמירת הסכם ללא הרשאה זו.':'Remove the exceptional-charge reference from the customized wording before saving an agreement without that authorization.',
 'הקישור אינו זמין או בוטל':'This link is no longer available. Please ask the office for a new one.',
 'הקישור פג תוקף או שנדרש אימות מחדש':'The link has expired or needs a new verification. The office can help.',
 'מכסת האימות מוצתה. יש לבקש קישור חדש מהמנהל.':'For your security, the verification limit was reached. Please ask the office for a new link.',
 'מכסת ניסיונות האימות מוצתה':'The verification attempt limit was reached. Please contact the office for help.',
 'ניתן לשלוח קוד נוסף לאחר דקה':'You can request another code after one minute.',
 'קוד שגוי או שפג תוקפו':'The code may be incorrect or expired. Please request a new one if needed.',
 'קוד האימות שגוי':'That code does not look right. Please check and try again.',
 'קוד האימות אינו תקין':'That code does not look right. Please check and try again.',
 'קוד האימות פג תוקף':'The code has expired. You can request a new one.',
 'נדרש אימות מחדש':'Please verify again to continue.',
 'יש למלא את שם החותם':'Please enter the name of the person signing.',
 'יש להזין תעודת זהות תקינה, או לסמן דרכון ולהזין את מספרו. אם השדה אינו מופיע, יש לרענן את העמוד':'Please enter a valid ID number, or choose passport and enter its number. If the field is missing, refresh the page.',
 'נדרשת חתימה מצוירת':'Please add your signature with a finger or mouse.',
 'חתימה לא תקינה':'We could not read that signature. Please sign again.',
 'נדרשת חתימה ברורה':'Please sign again so we can save it clearly.',
 'נדרשת הסכמה לכל הסעיפים':'Please review and accept each applicable clause before signing.',
 'פרטי האירוע השתנו מאז התצוגה; יש לפתוח טיוטה מחדש':'Some event details changed. Please ask the office to refresh the agreement.',
 'ההסכם השתנה; יש לרענן':'The agreement was updated. Please refresh the page.',
 'פעולה בהסכם בטיפול; יש לרענן':'A step is being processed. Please refresh the page before trying again.',
 'הספק דחה את הבקשה':'The payment provider did not accept that request. Please contact the office.',
 'תוצאת יצירת התשלום בבירור; יש לפנות למנהל לפני ניסיון נוסף.':'We are checking the payment-link result. Please contact the office before trying again.',
 'הפקת PDF נכשלה; ניתן לנסות שוב':'The signed PDF is not ready yet. Please try opening it again later.'
};
export function localizeClosingError(value,language='he'){
 const raw=String(value||'').trim();
 if(language!=='en')return raw||'הפעולה לא הושלמה. נשמח לעזור בכל שאלה.';
 if(errors[raw])return errors[raw];
 // Uncertain transport and payment outcomes MUST NOT invite a second send.
 if(/תוצאה אינה ודאית|תוצאת השליחה|נדרש בירור|יש לבדוק.*שליחה|אין לשלוח שוב|תור הודעות|WhatsApp/.test(raw))
  return 'The message or payment result needs checking. Please contact the office before repeating this action.';
 if(/תשלום|סליקה|כרטיס|חיוב|הסכם|אימות|חתימ|טלפון|הקישור|לא תקין|נכשל|נדרש/.test(raw))
  return 'We could not complete that step just yet. Please contact the office and we will be happy to help.';
 return raw||'We could not complete that step. Please get in touch if you need help.';
}
