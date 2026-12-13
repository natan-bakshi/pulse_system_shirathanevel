// Shared, side-effect-free cadence for scheduled supplier and client reminders.
// A row's created_date is the LAST emission time. It is not a delivery receipt.
// Immutable version numbers keep Outbox idempotency keys stable across reruns.
const UNIT_MS={hours:3600_000,days:24*3600_000,weeks:7*24*3600_000};
export function nextReminderAttempt(rows, matches, config={}) {
  const existing=(Array.isArray(rows)?rows:[]).filter(matches);
  if(!existing.length)return {due:true,version:0,latest:null,reason:'first'};
  let latest=null,lastAt=-Infinity,maxVersion=0;
  for(const row of existing){
    const at=Date.parse(String(row.created_date||''));
    const version=Number(row.reminder_count);
    if(Number.isInteger(version)&&version>=0&&version<100000)
      maxVersion=Math.max(maxVersion,version);
    if(Number.isFinite(at)&&at>lastAt){latest=row;lastAt=at;}
  }
  if(!latest)return {due:false,version:maxVersion,latest:null,reason:'invalid_last_date'};
  const interval=Number(config.intervalValue??24);
  const unit=String(config.intervalUnit||'hours');
  const max=Number(config.maxReminders??3);
  const now=Number.isFinite(config.now)?config.now:Date.now();
  if(!Number.isFinite(interval)||interval<0||!UNIT_MS[unit]||
    !Number.isInteger(max)||max<0)
    return {due:false,version:maxVersion,latest,reason:'invalid_policy'};
  // The template documents zero interval as "no repeat" and zero max as
  // "unlimited"; || defaults previously reversed BOTH administrator choices.
  if(interval===0)return {due:false,version:maxVersion,latest,reason:'repeat_disabled'};
  if(max>0&&maxVersion>=max)
    return {due:false,version:maxVersion,latest,reason:'limit_reached'};
  if(now-lastAt<interval*UNIT_MS[unit])
    return {due:false,version:maxVersion,latest,reason:'too_soon'};
  return {due:true,version:maxVersion+1,latest,reason:'repeat_due'};
}
