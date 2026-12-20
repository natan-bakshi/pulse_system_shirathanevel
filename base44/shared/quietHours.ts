// מודול זמן משותף - backend פנימי בלבד.
// מרכז את חישוב שעות השקט והשבת עבור יוצר ההתראות (notificationCore)
// ועבור המעבד המתוזמן (processScheduledPushNotifications), כדי שלא תהיה
// לוגיקת זמן כפולה ולא תלות באזור הזמן של השרת.
// כל החישובים נעשים לפי שעון ירושלים, כולל שעון קיץ.
// כל הפונקציות טהורות ומקבלות `now` להזרקה בבדיקות.

export const TIMEZONE = 'Asia/Jerusalem';
export const DEFAULT_QUIET_START = '22:00';
export const DEFAULT_QUIET_END = '08:00';

const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** מפרסר "HH:mm". ערך חסר/לא תקין -> ברירת המחדל. */
export function parseHHmm(value, fallback) {
    const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
    if (match) {
        const hour = parseInt(match[1], 10);
        const minute = parseInt(match[2], 10);
        if (hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59) {
            return { hour, minute, minutes: hour * 60 + minute };
        }
    }
    const fb = /^(\d{1,2}):(\d{2})$/.exec(String(fallback));
    const fbHour = fb ? parseInt(fb[1], 10) : 0;
    const fbMinute = fb ? parseInt(fb[2], 10) : 0;
    return { hour: fbHour, minute: fbMinute, minutes: fbHour * 60 + fbMinute };
}

/** מחזיר את חלקי הזמן בירושלים (תאריך, שעה, יום בשבוע). */
export function getJerusalemParts(now = new Date()) {
    const formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: TIMEZONE,
        weekday: 'short',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false
    });
    const parts = {};
    for (const part of formatter.formatToParts(now)) parts[part.type] = part.value;
    const hour = parseInt(parts.hour, 10) % 24; // hourCycle h23 guard
    return {
        weekday: parts.weekday,
        weekdayIndex: WEEKDAY_INDEX[parts.weekday] ?? 0,
        year: parseInt(parts.year, 10),
        month: parseInt(parts.month, 10),
        day: parseInt(parts.day, 10),
        hour,
        minute: parseInt(parts.minute, 10),
        second: parseInt(parts.second, 10),
        minutes: hour * 60 + parseInt(parts.minute, 10)
    };
}

/** מפרש שעון-קיר ירושלמי (כולל שעון קיץ) ומחזיר Date אמיתי ב-UTC. */
export function fromJerusalemWallClock(year, month, day, hour, minute) {
    const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
    // חישוב ההיסט בפועל לאותו רגע, ואז תיקון שני למעברי שעון קיץ.
    let offsetMinutes = jerusalemOffsetMinutes(new Date(wall));
    let timestamp = wall - offsetMinutes * 60000;
    offsetMinutes = jerusalemOffsetMinutes(new Date(timestamp));
    timestamp = wall - offsetMinutes * 60000;
    return new Date(timestamp);
}

function jerusalemOffsetMinutes(date) {
    const p = getJerusalemParts(date);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    return Math.round((asUtc - date.getTime()) / 60000);
}

// Global business-message policy, independent of recipient preferences.
// Israel calendar; Jerusalem geographic reference. Candle-lighting guard starts
// 45 min before computed sea-level sunset (40 min + 5 min tolerance), ends
// 75 min after sunset (72 min + tolerance). No external API or date table.
// Intl Hebrew calendar converts the CIVIL daytime date; the preceding evening
// is included explicitly, so successive days form a single uninterrupted block.
const hebrewDate = new Intl.DateTimeFormat('en-u-ca-hebrew', {
    timeZone: TIMEZONE, day: 'numeric', month: 'long', year: 'numeric'
});
const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const solarCache = new Map();
function holyCivilDay(day) {
    if (day.getUTCDay() === 6) return true;
    const parts = hebrewDate.formatToParts(day);
    const month = parts.find(p => p.type === 'month')?.value;
    const date = Number(parts.find(p => p.type === 'day')?.value);
    if (!month || !date) throw new Error('Hebrew calendar unavailable');
    return (month === 'Tishri' && [1, 2, 10, 15, 22].includes(date))
        || (month === 'Nisan' && [15, 21].includes(date))
        || (month === 'Sivan' && date === 6);
}
// NOAA fractional-year solar equation: sunset at zenith 90.833 degrees.
// UTC minutes from the Gregorian civil date; no host timezone dependency.
function jerusalemSunset(day) {
    const key = day.toISOString().slice(0, 10);
    const cached = solarCache.get(key);
    if (cached !== undefined) return cached;
    const y = day.getUTCFullYear();
    const dayOfYear = Math.floor((Date.UTC(y, day.getUTCMonth(), day.getUTCDate()) - Date.UTC(y, 0, 1)) / DAY_MS) + 1;
    const yearDays = (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / DAY_MS;
    const g = 2 * Math.PI / yearDays * (dayOfYear - 1 + 0.25);
    const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g)
        - 0.014615 * Math.cos(2*g) - 0.040849 * Math.sin(2*g));
    const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g)
        - 0.006758 * Math.cos(2*g) + 0.000907 * Math.sin(2*g)
        - 0.002697 * Math.cos(3*g) + 0.00148 * Math.sin(3*g);
    const lat = 31.778 * RAD;
    const ha = Math.acos(Math.cos(90.833 * RAD) / (Math.cos(lat) * Math.cos(decl))
        - Math.tan(lat) * Math.tan(decl)) / RAD;
    const minutes = 720 - 4 * (35.235 - ha) - eq;
    const result = Date.UTC(y, day.getUTCMonth(), day.getUTCDate()) + minutes * 60000;
    if (!Number.isFinite(result)) throw new Error('Jerusalem sunset unavailable');
    if (solarCache.size > 400) solarCache.clear();
    solarCache.set(key, result);
    return result;
}

export function resolveHolyDayDelay(now = new Date()) {
    const p = getJerusalemParts(now);
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day, 12));
    const at = now.getTime();
    // If today or tomorrow is holy, determine whether the interval is active.
    for (const offset of [0, 1]) {
        const holyDay = new Date(day.getTime() + offset * DAY_MS);
        if (!holyCivilDay(holyDay)) continue;
        const start = jerusalemSunset(new Date(holyDay.getTime() - DAY_MS)) - 45 * 60000;
        const end = jerusalemSunset(holyDay) + 75 * 60000;
        if (at < start || at >= end) continue;
        let last = holyDay;
        while (holyCivilDay(new Date(last.getTime() + DAY_MS))) {
            last = new Date(last.getTime() + DAY_MS);
        }
        // Round upward, never release before the calculated boundary.
        const release = Math.ceil((jerusalemSunset(last) + 75 * 60000) / 60000) * 60000;
        return { shouldDelay: true, scheduledFor: new Date(release), reason: 'shabbat_or_holiday' };
    }
    return { shouldDelay: false, scheduledFor: null, reason: '' };
}

/** Existing consumers use these names: both now represent the global holy-day policy. */
export function isShabbat(now = new Date()) { return resolveHolyDayDelay(now).shouldDelay; }
export function getShabbatEndTime(now = new Date()) { return resolveHolyDayDelay(now).scheduledFor; }
/** Re-evaluate a proposed send time, including future scheduled sends. */
export function nextAllowedOutboundTime(requested, now = new Date()) {
    const requestedTime = Date.parse(String(requested || ''));
    const at = new Date(Math.max(now.getTime(), Number.isFinite(requestedTime) ? requestedTime : now.getTime()));
    return resolveHolyDayDelay(at).scheduledFor || at;
}
/** Final provider boundary. No retry attempt has happened if this is thrown. */
export function assertHolyDaySendAllowed(now = new Date()) {
    const hold = resolveHolyDayDelay(now);
    if (hold.shouldDelay) throw Object.assign(new Error('Outbound message deferred for Shabbat or Yom Tov'), {
        outboundDeferredUntil: hold.scheduledFor.toISOString(), deliveryUncertain: false
    });
}

/** האם כרגע בתוך שעות השקט (תומך במעבר חצות). */
export function isInQuietHours(startValue, endValue, now = new Date()) {
    const start = parseHHmm(startValue, DEFAULT_QUIET_START);
    const end = parseHHmm(endValue, DEFAULT_QUIET_END);
    if (start.minutes === end.minutes) return false;
    const current = getJerusalemParts(now).minutes;
    if (start.minutes > end.minutes) {
        // חוצה חצות, לדוגמה 22:00-08:00
        return current >= start.minutes || current < end.minutes;
    }
    return current >= start.minutes && current < end.minutes;
}

/** מועד סיום שעות השקט הקרוב, לפי שעון ירושלים. */
export function getQuietHoursEndTime(endValue, now = new Date()) {
    const end = parseHHmm(endValue, DEFAULT_QUIET_END);
    const p = getJerusalemParts(now);
    let dayOffset = 0;
    if (p.minutes >= end.minutes) dayOffset = 1;
    const shifted = new Date(Date.UTC(p.year, p.month - 1, p.day + dayOffset, 12, 0, 0));
    return fromJerusalemWallClock(
        shifted.getUTCFullYear(),
        shifted.getUTCMonth() + 1,
        shifted.getUTCDate(),
        end.hour,
        end.minute
    );
}

/**
 * מחליט אם להשהות שליחה, לפי העדפות המשתמש בסכמה:
 * quiet_hours_start / quiet_hours_end / quiet_hours_enabled / respect_shabbat.
 * ליעד וירטואלי (user חסר) נשמרת ברירת המחדל השמרנית: שבת ושעות שקט חלות.
 */
export function resolveNotificationDelay(user, options = {}, now = new Date()) {
    const quietEnabled = user?.quiet_hours_enabled !== false;
    const checkQuietHours = options.checkQuietHours !== false;

    const holyDay = resolveHolyDayDelay(now);
    if (holyDay.shouldDelay) return holyDay;

    if (checkQuietHours && quietEnabled
        && isInQuietHours(user?.quiet_hours_start, user?.quiet_hours_end, now)) {
        return {
            shouldDelay: true,
            scheduledFor: nextAllowedOutboundTime(getQuietHoursEndTime(user?.quiet_hours_end, now).toISOString(), now),
            reason: 'quiet_hours'
        };
    }

    return { shouldDelay: false, scheduledFor: null, reason: '' };
}