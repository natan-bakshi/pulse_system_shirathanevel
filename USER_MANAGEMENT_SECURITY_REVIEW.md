# USER MANAGEMENT SECURITY REVIEW — שירת הנבל / Pulse

**תאריך הסקירה:** 2026-12-06  
**מאגר:** natan-bakshi/pulse_system_shirathanevel  
**ענף שנבדק:** main  
**נקודת ייחוס בעת תחילת הבדיקה:** a6a2b7c206dffa29f0a80ab1030089995882359b  
**שיטה:** סקירה סטטית לקריאה בלבד של קוד מקור, הגדרות Base44, סכימות ישויות, הרשאות RLS, פונקציות שרת, לקוח וקובצי תיעוד. לא בוצעו ניסיונות חדירה, שימוש בחשבונות אחרים, בדיקות מול סביבת הייצור או שינוי קוד. יצירת מסמך הסקירה היא שינוי התיעוד היחיד.  
**היקף הביטחון בממצאים:** הפערים מתייחסים לבקרות המופיעות או חסרות *בקוד המאגר*. במקומות שבהם בקרות Base44 חיצוניות עשויות להגביל חשיפה בפועל, הדבר מסומן במפורש; אין להסיק שהצליחה מתקפה בייצור ללא בדיקה מאומתת.

## 1. ארכיטקטורה

### שכבות זהות ונתונים
1. **ספק זהויות ראשי — Base44:** לקוח ה-React משתמש ב-Base44 SDK. שרת Base44 מאמת משתמש באמצעות base44.auth.me() לאחר העברת טוקן, ומספק User עם id, email, role ו-user_type. מסלול ההתחברות וההתנתקות מפנה לשירות המנוהל של Base44 ולא לקוד אימות סיסמאות מקומי. ראיות: src/lib/AuthContext.jsx:20-45,90-129; src/api/base44Client.js:1-14.
2. **רשומות זהות — User:** ישות User המוגדרת ב-base44/entities/User.jsonc מכילה user_type (admin, client, supplier), פרופיל, הגדרות תקשורת ונתוני Google Calendar. השדה Base44 User.role משמש במרבית הפונקציות כגבול הרשאת מנהל; user_type מתאר תפקיד עסקי ואינו שקול אוטומטית ל-role. לא אותרה סכימת SQL נפרדת של משתמשים או טבלת סיסמאות במאגר. ראיות: base44/entities/User.jsonc:21-29,81-106; base44/functions/syncEntityToUser/entry.ts:18-28.
3. **שיוך חשבון לרשומה עסקית:** התאמה בין User.email המאומת לבין Supplier.contact_emails או כתובות אנשי הקשר ב-Event; ספק מקבל קדימות בסיווג. הארגון העסקי כולל גם EventService.supplier_ids, שבו נבדק שיבוץ פעיל בעת גישה לפיד הספק. שיוך החשבון מתבצע בשרת באמצעות פונקציות סנכרון זהות; שינויי self מוגבלים לשדות מוגדרים. ראיות: base44/shared/identitySync.ts:7-13,74-95,121-146,152-174; base44/shared/supplierEventAccess.ts:10-34,159-190.
4. **נתונים ו-RLS:** הנתונים נשמרים בישויות Base44. קבצי base44/entities/*.jsonc מתארים RLS; ישויות פיננסיות ורבות אחרות מוגבלות למנהל. ב-Event ו-EventService הוגדר read כ-{} ללא תנאי בעלות, למרות מסלולי feed ייעודיים ומוגבלים. הספק מפעיל את אכיפת ה-RLS שלו מחוץ לקוד; לא נבדקו מדיניות פריסה חיה או כללי Base44 פנימיים. ראיות: base44/entities/Event.jsonc:347-364; base44/entities/EventService.jsonc:230-247; docs/pulse-event-rls-migration-2026-11-03.md:14-22.
5. **תפקידי שרת וחשבונות שירות:** פונקציות Deno מפיקות לקוח באמצעות createClientFromRequest(req); פעולות רגישות רבות משתמשות ב-base44.asServiceRole, העוקף הרשאות משתמש רגיל ולכן חייב להיות מוקדם יותר אימות/אישור או אימות webhook. חשבון השירות עצמו מנוהל על ידי Base44; לא קיימת רשומת User מקומית נפרדת עבורו. לדוגמה, פונקציות גיבוי מתוזמנות משתמשות במחברי Google Drive/Sheets. ראיות: base44/functions/createBackup/entry.ts:8-24,56-83; base44/functions/scheduledBackup/entry.ts:3-22.
6. **גישה ללא חשבון Base44:** צפייה בהצעת מחיר מודולרית נעשית באמצעות share_token אקראי, וחתימת הסכם באמצעות קישור בעל token, session ואימות OTP. אלה הרשאות capability או זהות נמען, לא משתמש Base44 קבוע. ראיות: base44/functions/modularQuote/entry.ts:4-25,34-42; base44/functions/eventAgreement/entry.ts:41-47,206-250.
7. **Cloudflare Access:** קיים Worker נפרד לטיוטות תרגום, המסומן בקוד כטרם הופעל, עם בדיקת JWT חתום מול JWKS, issuer, audience, רשימת כתובות מותרות ומכסה יומית ב-Durable Object. חשבון Access חיצוני אינו ממופה בקטע זה לרשומת Base44 User. ראיות: cloudflare/translation-worker/src/index.mjs:1-3,68-124; cloudflare/translation-worker/wrangler.example.toml:1-27.

### סודות, טוקנים, אישורים ושמירה
- **בדפדפן:** הטוקן access_token מתקבל גם מפרמטר URL, מוסר מהכתובת ונשמר ב-window.localStorage תחת המפתח base44_access_token. ה-SDK משתמש בו עבור הקריאות; פעולת ההתנתקות מועברת ל-Base44 SDK. לא נצפתה במאגר שכבת session מבוססת HttpOnly cookie עבור אפליקציית React הראשית. ראיות: src/lib/app-params.js:9-47; src/api/base44Client.js:4-14; src/lib/AuthContext.jsx:113-129.
- **בשרת:** סודות ספקים נקראים דרך Deno.env.get או base44:runtime secrets.get, למשל ONESIGNAL_API_KEY, FIREBASE_SERVICE_ACCOUNT_JSON, GREEN_API_TOKEN, WHATSAPP_INTERACTIVE_SIGNING_SECRET, INVOICE4U_API_TOKEN, INVOICE4U_API_TOKEN_QA. חיבורי Google נגישים באמצעות asServiceRole.connectors.getAccessToken/getConnection עבור googlecalendar, googledrive ו-googlesheets. ערכים סודיים לא נכללו במסמך. ראיות: base44/functions/sendOneSignalPush/entry.ts:3-4; base44/functions/sendPushNotification/entry.ts:14; base44/functions/sendEventReminders/entry.ts:61-62; base44/functions/legacyGreenPilotAdmin/entry.ts:35; base44/shared/invoice4uClient.ts:1-10; base44/functions/createAndShareUserCalendar/entry.ts:40-49.
- **בנתונים:** User כולל שדות google_calendar_access_token, google_calendar_refresh_token ו-google_calendar_token_expiry; הרשומות הללו נכללות ללא סינון שדות בגיבויי User אם הן מאוכלסות. Payment כולל invoice4u_callback_token; ModularQuote כולל share_token; EventAgreement כולל שדות hash ותוקף לקישור/session. ראיות: base44/entities/User.jsonc:81-96; base44/functions/createBackup/entry.ts:56-67,88-103; base44/entities/Payment.jsonc; base44/entities/ModularQuote.jsonc:8-16; base44/functions/eventAgreement/entry.ts:41-47.
- **Cloudflare Worker:** נבדק Cf-Access-Jwt-Assertion או Cookie בשם CF_Authorization באמצעות חתימת JWT ומכסת משתמש; שם קובץ תצורה לדוגמה אינו ראיה לפריסה פעילה. ראיות: cloudflare/translation-worker/src/index.mjs:69-87; cloudflare/translation-worker/wrangler.example.toml:20-27.

## 2. סוגי חשבונות

| סוג חשבון | ספק זהויות | רשומות מאוחסנות | תפקיד והרשאות |
|---|---|---|---|
| מנהל מערכת / מפעיל | Base44 Auth, role=admin | User; נתוני ניהול בכל ישויות Base44 | קריאה/כתיבה לישויות מנהל לפי RLS; פעולות שרת עם בדיקת role; חלק מההגדרות דורשות גם בעל מערכת |
| לקוח קצה | Base44 Auth, user_type=client | User; אירועי Event דרך created_by ו/או אנשי קשר; תשלומים ומסמכים הקשורים לאירוע | צפייה בפידים מצומצמים באימות כתובת אימייל; אפשרות לתשלום לפי הגדרה; אין זכות עריכת ישויות מנהל |
| ספק / שותף ביצוע | Base44 Auth, user_type=supplier | User; Supplier לפי contact_emails; שיבוצים ב-EventService.supplier_ids | צפייה באירועיו ובשירותים המשויכים לו באמצעות פידים מבוקרים; עדכון סטטוס שיבוץ דרך פונקציה ייעודית |
| מפעיל אוטומציה / חשבון שירות | Base44 service role; מחברי Google עם OAuth נפרד | אין User עצמאי מוכח; רשומות כל הישויות ותוצרים בגיבוי/תורים; חשבונות המחברים אצל ספקים חיצוניים | asServiceRole עם הרשאות מערכת רחבות; מיועד לטריגרים, גיבויים, סליקה, הודעות וסנכרון |
| נמען הסכם / משלם ללא חשבון קבוע | קישור אקראי, session, OTP ותהליך ספק סליקה | EventAgreement, Payment, CardSetupRequest ו-BillingCustomer, לפי הזרימה | צפייה, אישור וחתימה על הסכם ספציפי בלבד; אינו role של User |
| צופה הצעת מחיר משותפת | share_token אקראי | ModularQuote | צפייה/הורדת הצעה ספציפית באמצעות קישור; ללא חשבון Base44 |
| משתמש Worker לתרגום — בתכנון | Cloudflare Access JWT | Cloudflare Durable Object למכסות; לא זוהתה רשומת User נוספת | גישה לטיוטות תרגום בכפוף ל-allowlist ומכסה; הקוד מציין שאינו מופעל עדיין |

## 3. תהליכי כניסה, שהייה והתנתקות

### 3.1 מנהל
1. גולש מגיע לאפליקציית React. AuthContext טוען הגדרות ציבוריות של Base44 ובודק אם קיים טוקן.
2. ללא טוקן/עם דרישת אימות — base44.auth.redirectToLogin מפנה לשירות ההתחברות של Base44; רישום, סיסמה, התחברות חברתית ואיפוס סיסמה אינם ממומשים במאגר ולכן הספק המדויק ומדיניותו דורשים בדיקה ב-Base44.
3. הטוקן שנקלט מה-URL נשמר ב-localStorage; base44.auth.me() מאשר זהות ו-role=admin.
4. RouteRoleAccess ו-Layout מציגים דפי מנהל; פונקציות מנהל חייבות לבחון role=admin בשרת, וחלקן גם כתובת בעל מערכת.
5. מצב חיבור נשמר לפי הטוקן שב-SDK; התנהגות פקיעה ורענון בפועל אינה מתועדת בקוד המקומי. logout מפעיל base44.auth.logout; ביטול אסימונים בשרת מחייב בדיקת ספק.

### 3.2 לקוח
1. נרשם או מוזמן ומתחבר באמצעות Base44 Auth באותו מסלול SDK; בהיעדר מידע בקוד לא ניתן לקבוע אילו מסלולי סיסמה/Google או איפוס זמינים.
2. base44.auth.me() מחזיר email מאומת ו-user_type=client, או הסיווג מסתנכרן מכתובת איש קשר באירוע במימוש self.
3. clientDashboardFeed מחפש אירועים לפי זהות המתקשר בשרת ומחזיר תקציר; EventDetails משתמש ב-clientEventDetailsFeed ובבדיקת created_by/איש קשר מורשה.
4. טוקן לקוח נשמר בדפדפן באותו אופן; logout מפעיל SDK. זרימת רענון/פקיעה נמצאת אצל Base44 ולא הוכחה מקוד זה.

### 3.3 ספק
1. מתחבר ל-Base44 Auth באמצעות אותו מנגנון; User.email מזוהה מול Supplier.contact_emails ומוגדר user_type=supplier.
2. הספק מבקש supplierAssignmentsFeed או supplierEventView. השרת בודק auth.me(), התאמת אימייל ושיבוץ מול EventService; בקשות אינן מקבלות supplierId שרירותי מהדפדפן.
3. השהייה וההתנתקות מנוהלות דרך אותו SDK וטוקן מקומי. הפיכת Supplier.is_active ל-false אינה נאכפת בנתיבי הפיד שנבדקו — ראו פער בטבלה.

### 3.4 חשבון שירות / טריגר אוטומציה
1. אין התחברות אנושית; סביבת Base44 מפעילה טריגר או פונקציה עם הרשאות asServiceRole.
2. פונקציות המיועדות לטריגרים מקבלות payload של ישויות ומבצעות פעולות מערכת, ולעתים ניגשות למחברי OAuth של Google ולסודות ספקים.
3. חלק מהפונקציות אינן מאמתות בקוד חתימה, זהות או מקור טריגר; האם שער Base44 מונע קריאות ישירות זקוק לבדיקת פריסה.
4. חיי מפתחות וחידוש OAuth מנוהלים אצל Base44/מחברים, לא בקוד המקומי.

### 3.5 נמען הסכם / צופה הצעה
1. מנהל יוצר הצעה או הסכם ונוצר קישור בעל טוקן אקראי.
2. הצעה מודולרית: הטוקן תואם ל-ModularQuote.share_token; אין בדיקת תאריך תפוגה בקוד צפייה/הורדה.
3. הסכם: השרת בודק hash ותאריך פקיעה של link/session. OTP מוגבל לשליחה שלוש פעמים ולחמישה ניסיונות, עם השהיית 60 שניות; לאחר אישור מופק session זמני. פעולות מסוימות נרשמות ב-audit.
4. מסלול תשלום מאמת callback token ייחודי מול Payment, אך מסלול callback רגיל אינו מאמת מחדש הצלחה מול ספק הסליקה לפני כתיבת סטטוס.
5. אין לסוגי גישה אלה “התנתקות” של User; ביטול/פקיעה/סיבוב הטוקן הם מנגנוני הניתוק הרלוונטיים.

### 3.6 Cloudflare Access / Worker
1. אם יופעל, Access מנפיק JWT באמצעות Header או Cookie.
2. Worker מאמת issuer, audience, חתימת RS256 ו-email ברשימת ALLOWED_EMAILS.
3. Durable Object מקצה מכסה יומית; חידוש/ביטול cookie/JWT מתנהל מול Cloudflare. קובץ ה-Worker מציין שהשירות לא הופעל בשירת הנבל בעת כתיבתו.

## 4. בקרות שכבר קיימות

- **בדיקות תפקיד בשרת** עבור פונקציות רבות, לרבות syncEntityToUser, יצירת התראות, ניהול גיבויים, ניהול תשלום ופעולות בעל מערכת: base44/functions/syncEntityToUser/entry.ts:16-28; base44/functions/createNotification/entry.ts:13-27; base44/functions/restoreFromBackup/entry.ts:7-14.
- **הפרדה בין ממשק להרשאות:** routeRoleAccess מכריז שצמצום דפי React אינו גבול אבטחה של API; המסלולים המוגנים משתמשים בהקשר אימות. src/lib/routeRoleAccess.js:1-24; src/lib/AuthContext.jsx:90-110.
- **שיוך לקוח וספק בשרת** והחזרת שדות מאושרים בלבד; בקשת eventId אינה נחשבת כשלעצמה להוכחת הרשאה. base44/shared/clientEventLinkAccess.ts:5-16; base44/shared/clientDashboardFeed.ts:113-132; base44/shared/supplierEventAccess.ts:159-190.
- **אי-הסתמכות על טלפון פרופיל כהוכחת זהות בנתיב supplierEventView**, וכמו כן ספק שנדחה או שהשיבוץ שלו בוטל אינו נחשב בעל שיבוץ פעיל. base44/shared/supplierEventAccess.ts:10-34.
- **סנכרון User מאובטח:** syncUserIdentity לוקח זהות אך ורק מ-auth.me, לא מגוף הבקשה; פונקציית syncEntityToUser דורשת admin, קוראת רשומת מקור מחדש, ומגבילה שדות עדכון. base44/functions/syncUserIdentity/entry.ts:4-45; base44/functions/syncEntityToUser/entry.ts:16-64; base44/shared/identitySync.ts:7-8,121-146.
- **RLS בישות Supplier ובישויות פיננסיות** כולל בדרך כלל כתיבת admin בלבד; Event ו-EventService מוגבלות ל-admin בכתיבה אף שקריאתן פתוחה. base44/entities/Supplier.jsonc:83-114; base44/entities/Payment.jsonc; base44/entities/StoredCard.jsonc; base44/entities/Event.jsonc:347-364.
- **הסכמים:** token/session נשמרים כ-hash עם תפוגה, OTP עם מכסות, חתימה ו-audit מיועדים להסכם. base44/functions/eventAgreement/entry.ts:41-47,225-250; base44/shared/agreementLifecycle.ts.
- **סליקה בכרטיס שמור:** callback סט-אפ בודק hash, מצב ותוקף, ומבצע בדיקות מול ספק; לא לבלבל עם callback הסליקה הרגיל שבפערי האבטחה. base44/functions/invoice4uStoredCards/entry.ts:82-105; base44/shared/storedCardProvider.ts.
- **סודות שרת** נקראים ממשתני סביבה ומ-Base44 runtime ולא נמצאו ערכי סוד שנדרש להעתיק לדוח. Cloudflare Worker המתוכנן כולל JWT מאומת ומכסות שימוש. base44/shared/invoice4uClient.ts:1-10; cloudflare/translation-worker/src/index.mjs:68-124.

## 5. פערי אבטחה

הממצאים להלן מדורגים לפי חומרה. “יכול” משמעו יכולת שהקוד מאפשר בהתקיים התנאים שצוינו; כאשר נדרש שמסלול פונקציה יהיה נגיש חיצונית ללא שער נוסף של Base44, הדבר מצוין.

| # | פער | חומרה (גבוהה / בינונית / נמוכה) | קטגוריה | ראיות (קובץ ושורה) | מה תוקף יכול לעשות |
|---|---|---|---|---|---|
| 1 | קריאה ללא RLS מצומצם ב-Event, בניגוד למסלולי הפיד המאובטחים | גבוהה | בידוד נתונים | base44/entities/Event.jsonc:347-364; docs/pulse-event-rls-migration-2026-11-03.md:14-21 | משתמש שקיבל גישת SDK לישות יכול לנסות לקרוא אירועים של אחרים, כולל שמות ופרטי קשר, ישירות ולא דרך feed שמאמת בעלות |
| 2 | קריאה ללא RLS מצומצם ב-EventService | גבוהה | בידוד נתונים | base44/entities/EventService.jsonc:230-247; docs/pulse-event-rls-migration-2026-11-03.md:14-21 | משתמש יכול לנסות לקרוא שירותים ושיבוצים של אירועים זרים, לרבות מידע עסקי ומחירים |
| 3 | ניקוי Google Calendar מקבל userId, role, user_type, email ומצבי שינוי מהבקשה ללא אימות זהות או מקור טריגר | גבוהה | אמון זהויות | base44/functions/handleUserCalendarDisconnection/entry.ts:12-43,45-74,80-94,129-150 | אם הפונקציה נגישה ישירות, שולח בקשה מזויפת יכול להפעיל מחיקת אירועי יומן ואף יומן ייעודי באמצעות הרשאות מחבר Google ולשבש שיוכים |
| 4 | טריגר סנכרון Google Calendar סומך על אירוע ומזהים שמספק המתקשר לפני פעילות asServiceRole, ללא auth.me או אימות webhook בקוד | גבוהה | אימות | base44/functions/syncEventToGoogleCalendars/entry.ts:405-418,440-449 | מתקשר לנתיב זמין יכול לגרום לסנכרון/שינויי יומן בלתי מורשים או להפעיל שימוש במחבר משותף |
| 5 | פונקציית ביטול התראות מתוזמנות תומכת בפעולה ישירה לפי מזהי אירוע/ספק בלי אימות בקוד | גבוהה | הרשאה | base44/functions/cancelScheduledNotifications/entry.ts:12-22,86-113 | מתקשר לנתיב זמין יכול למחוק PendingPushNotification של אירוע או ספק אחר ולמנוע משלוח התראות |
| 6 | יצירת בקשת סליקה ללקוח אינה מאמתת בעלות או הרשאת איש קשר ל-eventId לפני יצירת Payment באמצעות service role | גבוהה | הרשאה | base44/functions/invoice4uCreateClearingRequest/entry.ts:23-37,68-79,87-109 | כאשר billing_enabled ו-client_clearing_allowed דולקים, לקוח יכול לנסות ליצור דרישת תשלום וקישור לאירוע שאינו שייך לו |
| 7 | טריגר תזכורות אירוע מקבל eventId מהבקשה ומריץ קריאת שירות ללא אימות מקור/תפקיד בקוד | גבוהה | אימות | base44/functions/scheduleEventLifecycleNotifications/entry.ts:27-60,67-85 | אם חשוף, תוקף יכול להפעיל או לשבש תזמוני התראות לאירועים שאינו מורשה לנהל |
| 8 | endpoint לחישוב סטטוס אירוע מחדש מקבל eventId חופשי ללא אימות ופועל עם service role | בינונית | הרשאה | base44/functions/recalcEventStatus/entry.ts:19-23,68-99 | מתקשר לנתיב זמין יכול לבצע חישוב/שינוי סטטוס של אירועים אחרים, ללא סמכות מנהל |
| 9 | קבלת תשלומים מלקוח ב-clientEventFinance אינה בודקת client_access!==false, בניגוד למנגנון הרשאת EventDetails | בינונית | הרשאה | base44/functions/clientEventFinance/entry.ts:14-27; base44/shared/clientEventLinkAccess.ts:9-15 | איש קשר שהוסרה לו גישה יכול עדיין לבקש תשלומים וכתובות מסמכים של האירוע לפי מזהה |
| 10 | נתיבי הספק אינם בודקים Supplier.is_active לפני החזרת שיבוצים או אירוע | בינונית | הרשאה | base44/entities/Supplier.jsonc:45-48; base44/shared/supplierAssignmentsFeed.ts:159-174; base44/shared/supplierEventAccess.ts:159-173 | ספק שסומן לא-פעיל אך נשאר עם רשומת שיבוץ תקינה יכול להמשיך לצפות במידע על אירועים |
| 11 | כלל RLS לקריאת Supplier מאפשר התאמה לפי User.phone, שדה שאינו הוכחת טלפון מאומת | בינונית | אמון זהויות | base44/entities/Supplier.jsonc:83-98; base44/shared/supplierEventAccess.ts:10-19 | אם המשתמש יכול לערוך את phone, הוא יכול לנסות להתחזות למספר של ספק אחר ולקרוא את רשומת Supplier שלו דרך SDK |
| 12 | AppSettings מוגדר לקריאה ללא תנאי, אף ש-setting_value מכיל הגדרות תפעוליות | בינונית | תצורה וסודות | base44/entities/AppSettings.jsonc:5-11,29-49 | משתמש יכול לקרוא מפתחות וערכי הגדרה עסקיים/מערכתיים ישירות; נוכחות סודות ממשיים בין הערכים דורשת בדיקה |
| 13 | callback סליקה רגיל מקבל Success מגוף הבקשה ומעדכן Payment לאחר בדיקת טוקן בלבד, ללא אימות עסקה מחדש מול הספק במסלול הכללי | בינונית | אמון זהויות | base44/functions/invoice4uClearingCallback/entry.ts:12-29,30-36,56-65 | מי שהשיג invoice4u_callback_token תקין יכול להגיש תוצאת סליקה מזויפת ולסמן תשלום כהושלם או נכשל |
| 14 | טוקן התחברות נשמר ב-localStorage לאחר הגעה בפרמטר URL | בינונית | אחסון לקוח | src/lib/app-params.js:9-47; src/api/base44Client.js:4-14 | קוד זדוני בדפדפן או XSS שירוץ באותו origin יכול לקרוא טוקן ולנסות להשתמש בזהות המשתמש |
| 15 | Google Calendar access/refresh tokens מופיעים בשדות User, וגיבוי User מעתיק רשומות מלאות ללא החרגת שדות אלה | בינונית | תצורה וסודות | base44/entities/User.jsonc:81-96; base44/functions/createBackup/entry.ts:56-67,88-103; base44/functions/scheduledFullBackup/entry.ts:18-29,34-46 | אם השדות מאוכלסים, מי שיקבל גישה לקובץ גיבוי עשוי לקבל גם אישורי OAuth שנשמרו ברשומות |
| 16 | share_token להצעה מודולרית אינו מוגבל בזמן, והמימוש משתמש מחדש באותו טוקן | בינונית | מחזור חיי אסימון | base44/entities/ModularQuote.jsonc:8-16; base44/functions/modularQuote/entry.ts:9-25,34-42 | מי שקיבל או מצא קישור ישן יכול להמשיך להציג או להוריד הצעה כל עוד הטוקן נשאר ברשומה |
| 17 | כל משתמש מאומת רשאי להפעיל updateExpiredEvents, המחולל שינויי סטטוס לכל האירועים ומחזיר נתוני אירועים מעודכנים | בינונית | הרשאה | base44/functions/updateExpiredEvents/entry.ts:4-16,43-59,64-88 | משתמש רגיל יכול להפעיל פעולת תחזוקה כלל-מערכתית ולקבל רשימת אירועים שהושפעו, כולל שמות משפחה |
| 18 | endpoint יצירת ושיתוף Google Calendar מאפשר לכל משתמש מאומת ליצור יומן נוסף ללא מכסת קריאות או קצב בקוד | בינונית | מניעת שימוש לרעה | base44/functions/createAndShareUserCalendar/entry.ts:11-18,40-85 | משתמש מחובר יכול להפעיל ברצף יצירת יומנים ושיתוף דרך מחבר Google המשותף, בכפוף למגבלות ספק חיצוניות |
| 19 | מפתח QA לסליקה נופל אוטומטית למפתח production כשחסר מפתח QA | בינונית | תצורה וסודות | base44/shared/invoice4uClient.ts:3-14 | תפעול QA שגוי עלול לשלוח אישור מערכת ייצור אל סביבת בדיקות ולערבב בין גבולות סוד וסביבה |
| 20 | השבת גיבוי מאפשרת מחיקה ושחזור רחבים, ובקוד אין רישום פעולת מנהל לישות audit מתמיד נפרדת | בינונית | ביקורת וניטור | base44/functions/restoreFromBackup/entry.ts:7-33,90-155,172-205 | מנהל שיבצע שחזור מזיק עשוי להשאיר רק לוגים ומייל למבצע, ללא נתיב ביקורת אפליקטיבי בלתי תלוי לצורך חקירה |
| 21 | פונקציית חתימת הסכם סומכת על כתובות IP מכותרות בקשה ועל userAgent שנשלח ב-body, ומרשמת אימייל ו-URI ללוג | נמוכה | ביקורת וניטור | base44/functions/signAgreement/entry.ts:9-22,29-33,40-45,52-65 | בעל חשבון יכול למסור metadata מטעה לראיית החתימה; גישה ללוגים יכולה לחשוף פרטי זיהוי וקישור קובץ |

## 6. דורש אימות

הנקודות הבאות **אינן ממצאים מאומתים בטבלה** משום שהמאגר אינו מכיל את בקרת Base44/ספק החיצונית או את נתוני הפריסה הנדרשים:

1. **חשיפה בפועל של פונקציות טריגר:** בדיקת שער Base44, מיפוי URL, אימות מובנה עבור automation/webhook ויכולת קריאה ישירה של endpoint ללא Auth; משפיע על סעיפים 3–5, 7–8. אין להכריז על exploit מרחוק ללא בדיקת פריסה מבוקרת.
2. **סטטוס live של RLS:** הקוד מציג read={} ב-Event/EventService, והמסמך מנובמבר מאשר שהיה פער בייצור אז; צריך לבדוק read policies בייצור ביום הסקירה ומבחן cross-account נגד LIST/FILTER/GET. יש לבדוק גם Supplier/Service/AppSettings.
3. **הגדרת Base44 User המובנית:** האם אפשר למשתמש רגיל לשנות phone, user_type, role או פרטי משתמש אחר באמצעות SDK/הפרופיל; מי יכול להזמין/לרשום משתמש ולערוך role, וכיצד אוכפים השעיה. קובצי User.jsonc ו-UserManagement אינם מתעדים את מערכת ההרשאות המנוהלת.
4. **מנגנון Auth של Base44:** ספק זהות מדויק, אימייל/סיסמה, התחברות באמצעות Google/רשתות חברתיות, מדיניות MFA, אימות אימייל, טיפול בחשבונות שלא אומתו, session cookie, TTL של access token, refresh rotation, reset password, logout/revocation של כל המכשירים ומדיניות lockout/rate-limit של login.
5. **מחיקת משתמש:** deleteMyAccount מוחק User בעזרת serviceRole אך לא מציג פעולת ביטול טוקנים או מחיקת המידע העסקי הקשור; יש לאמת האם Base44 מוחק/משעה זהות וסשנים, ומה נשאר בגיבויים, אצל ספקים ובחשבונות שירות. ראיות לרכיב הקוד: base44/functions/deleteMyAccount/entry.ts:3-15.
6. **חשבונות מושעים או ספקים לא-פעילים:** האם Backend Base44 חוסם כניסה של User מושעה והאם יש אוטומציה חיצונית המסירה שיבוצי Supplier.is_active=false. הקוד הגלוי של הפיד אינו בודק דגל זה.
7. **מגבלות קצב חיצוניות:** שערי Base44, Cloudflare ו-Invoice4U עשויים להטיל quota על כניסה, API, יצירת יומנים ופונקציות טריגר; היעדר limiter בקוד אינו הוכחה שאין מגבלה תשתיתית. מסלול OTP של ההסכם כולל מכסה בקוד.
8. **סודות בפועל והצפנה:** האם User.google_calendar_access_token ו-refresh_token אכן מאוכלסים, האם הם מוצפנים במנוחה, האם נשמרים בגיבויים ומשותפים; האם AppSettings.setting_value מכיל ערכים סודיים — אין לחשוף אותם במהלך האימות.
9. **אימות provider של callback רגיל:** האם Invoice4U עצמה חותמת callback, אוכפת רשימת מקור, שולחת מזהה עסקה הניתן לאימות, והאם endpoint מוגן בשכבת תשתית; בקוד לא מופיעה קריאת verify עבור Payment רגיל.
10. **ביקורת מערכת רוחבית:** האם Base44 או Google Drive שומרים audit בלתי ניתן לשינוי עבור User.update, restore ומחברי שירות, גם אם אין כתיבה לישות ביקורת בקוד האפליקציה.
11. **קיצורי דרך לפרודקשן:** בדיקת כל דגלי QA, חשבונות מנהל ראשוניים, מזהי fixture, webhook-ים, סודות ברירת מחדל והרשאות deployment בזמן אמת. נמצאו דגלים וקודי QA במערכת אך לא הוכחה הפעלה בלתי מוגנת בייצור; ב-Cloudflare Wrangler יש workers_dev=false וקובץ תצורה לדוגמה בלבד.
12. **עומק נתיבי בעלות:** ב-EventFinance הוכח אי-כיבוד client_access, אך בדיקת IDOR מלאה צריכה לבצע מבחני שתי זהויות לקוח ושתי זהויות ספק, כולל ביטולי גישה וחשבונות שנמחקו, ללא פגיעה בנתונים אמיתיים.
13. **יכולת הרשאת טוקן שמגיע ב-URL:** האם Base44 SDK מסיר/מחדש/מבטל access_token בכל נסיבות פתיחת tab, רענון ו-logout, והאם header/cookie נשלחים באופן מאובטח.
14. **Cloudflare translation-worker:** קובץ המקור מציין שטרם הופעל; דרוש אימות האם נפרס, אילו Access policies בפועל חלות ואם הוגדרו ALLOWED_EMAILS ו-ACCESS_AUD באופן תואם.

## 7. קבצי מקור

### זהות, לקוח ונתיבי הרשאה
- src/lib/app-params.js
- src/api/base44Client.js
- src/lib/AuthContext.jsx
- src/lib/routeRoleAccess.js
- src/components/ProtectedRoute.jsx
- src/App.jsx
- src/Layout.jsx
- src/pages/UserManagement.jsx
- src/pages/UserSettings.jsx
- src/pages/ClientDashboard.jsx
- base44/config.jsonc
- base44/shared/identitySync.ts
- base44/functions/syncUserIdentity/entry.ts
- base44/functions/syncEntityToUser/entry.ts
- base44/functions/deleteMyAccount/entry.ts

### RLS, ישויות ומידע שמור
- base44/entities/User.jsonc
- base44/entities/Supplier.jsonc
- base44/entities/Event.jsonc
- base44/entities/EventService.jsonc
- base44/entities/AppSettings.jsonc
- base44/entities/Payment.jsonc
- base44/entities/ModularQuote.jsonc
- base44/entities/EventAgreement.jsonc
- base44/entities/SignedAgreement.jsonc
- base44/entities/StoredCard.jsonc
- base44/entities/FinancialDocument.jsonc
- base44/entities/InAppNotification.jsonc
- base44/entities/AgreementAuditEvent.jsonc
- יתר קובצי base44/entities/*.jsonc — נבדקו כללי RLS והימצאות שדות מזהים ורגישים.

### פונקציות, שירותים וסודות
- base44/functions/clientDashboardFeed/entry.ts
- base44/functions/clientEventDetailsFeed/entry.ts
- base44/functions/clientEventFinance/entry.ts
- base44/functions/supplierAssignmentsFeed/entry.ts
- base44/functions/supplierEventView/entry.ts
- base44/functions/invoice4uCreateClearingRequest/entry.ts
- base44/functions/invoice4uClearingCallback/entry.ts
- base44/functions/invoice4uStoredCards/entry.ts
- base44/functions/modularQuote/entry.ts
- base44/functions/eventAgreement/entry.ts
- base44/functions/signAgreement/entry.ts
- base44/functions/handleUserCalendarDisconnection/entry.ts
- base44/functions/syncEventToGoogleCalendars/entry.ts
- base44/functions/createAndShareUserCalendar/entry.ts
- base44/functions/cancelScheduledNotifications/entry.ts
- base44/functions/scheduleEventLifecycleNotifications/entry.ts
- base44/functions/recalcEventStatus/entry.ts
- base44/functions/updateExpiredEvents/entry.ts
- base44/functions/checkAutomatedTriggers/entry.ts
- base44/functions/createBackup/entry.ts
- base44/functions/scheduledBackup/entry.ts
- base44/functions/scheduledFullBackup/entry.ts
- base44/functions/restoreFromBackup/entry.ts
- base44/functions/registerPushToken/entry.ts
- base44/functions/sendOneSignalPush/entry.ts
- base44/functions/sendPushNotification/entry.ts
- base44/functions/sendEventReminders/entry.ts
- base44/functions/legacyGreenPilotAdmin/entry.ts
- base44/functions/WhatsAppQueueAdmin/entry.ts
- base44/functions/WhatsApp_ProviderConfig/entry.ts
- base44/functions/syncAllEventsToCalendar/entry.ts
- base44/functions/viewQuote/entry.ts
- base44/shared/clientEventLinkAccess.ts
- base44/shared/clientDashboardFeed.ts
- base44/shared/clientEventDetailsFeed.ts
- base44/shared/supplierEventAccess.ts
- base44/shared/supplierAssignmentsFeed.ts
- base44/shared/invoice4uClient.ts
- base44/shared/agreementLifecycle.ts
- base44/shared/storedCardProvider.ts

### תצורה חיצונית ותיעוד
- cloudflare/translation-worker/src/index.mjs
- cloudflare/translation-worker/wrangler.example.toml
- docs/pulse-event-rls-migration-2026-11-03.md
- docs/p0-supplier-feed-incident-2026-11-04.md
- README.md

**הערת היקף:** קבצי המקור מציגים את הקוד שהוגש לסקירה, אך לא נצפו הגדרות סיסמאות וסשנים פנימיות של Base44, רישומי IAM של Google, סודות מנוהלים או לוגי פרודקשן. הסעיף “דורש אימות” מונע הצגת ניחושים כפערים מוכחים.
