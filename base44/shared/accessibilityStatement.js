export const statementKey='accessibility_statement_v1';
export const initialStatement={
 email:'shirathanevel@gmail.com',
 text:`שירת הנבל פועלת לאפשר לכל אדם להשתמש באתר ולקבל שירות באופן עצמאי ושוויוני.

התאמות באתר
תפריט ״נגיש לי״ זמין דרך סמל הנגישות בפינת המסך. ניתן לשנות בו את גודל הטקסט, להתאים את הניגודיות ולהדגיש קישורים. ניתן גם להשתמש באפשרויות ההגדלה של הדפדפן.

מצב הנגישות
טרם הושלמה בדיקת התאמה מלאה של כלל המסכים והמסמכים לתקן הישראלי 5568 ברמה AA. ייתכן שחלק מהתכנים או הפעולות עדיין אינם נגישים במלואם.

פניות ובקשות להתאמה
אם נתקלתם בקושי, ניתן לפנות אלינו בדוא״ל המופיע בהמשך ולבקש סיוע, התאמת נגישות או קבלת מידע בדרך חלופית. כדי שנוכל לטפל בפנייה, רצוי לציין את שם העמוד, הפעולה שניסיתם לבצע ותיאור הקושי. אין לשלוח סיסמאות או פרטי תשלום.`
};
export function parseStatement(value){
 const data=JSON.parse(value);
 if(typeof data?.text!=='string'||!data.text.trim()||data.text.length>12000||
    typeof data.email!=='string'||data.email.length>254||
    !/^[a-zA-Z0-9._+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(data.email))throw Error('Invalid statement');
 return {text:data.text.trim(),email:data.email};
}
