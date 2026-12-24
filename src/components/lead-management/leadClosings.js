import {israelDate} from '../../../base44/shared/leadManagement.js';

export const closedStatuses=['confirmed','in_progress','completed'];
export const unassigned='unassigned';

// Closings recorded before lead_closed_date existed fall back to the day their agreement first completed.
function agreementDates(agreements){
 const dates=new Map();
 for(const agreement of agreements){
  const date=agreement.completed_at?israelDate(agreement.completed_at):'';
  if(date&&(!dates.has(agreement.event_id)||date<dates.get(agreement.event_id)))dates.set(agreement.event_id,date);
 }
 return dates;
}

// One row per closed event. Events with neither a date nor a credited manager say nothing about closings.
export function closingRows(events,agreements){
 const dates=agreementDates(agreements);
 return events.filter(event=>closedStatuses.includes(event.status)&&!event.stored_card_qa_only&&!event.whatsapp_buttons_qa_fixture)
  .map(event=>({event,date:event.lead_closed_date||dates.get(event.id)||'',managerId:event.lead_closed_by_id||unassigned}))
  .filter(row=>row.date||row.managerId!==unassigned);
}

export function periodRange(period,today){
 const year=Number(today.slice(0,4)),month=Number(today.slice(5,7));
 const bounds=(y,m)=>({from:new Date(Date.UTC(y,m-1,1)).toISOString().slice(0,10),to:new Date(Date.UTC(y,m,0)).toISOString().slice(0,10)});
 if(period==='month')return bounds(year,month);
 if(period==='previous')return bounds(year,month-1);
 return {from:`${year}-01-01`,to:`${year}-12-31`};
}

export function summarizeClosings(rows,{from,to,managerId='all'}){
 const mine=rows.filter(row=>managerId==='all'||row.managerId===managerId);
 const dated=mine.filter(row=>row.date&&(!from||row.date>=from)&&(!to||row.date<=to)).sort((a,b)=>b.date.localeCompare(a.date));
 const totals={},months=new Map();
 for(const {date,managerId:id} of dated){
  const month=date.slice(0,7);
  if(!months.has(month))months.set(month,{month,total:0,counts:{}});
  const bucket=months.get(month);
  bucket.total++;bucket.counts[id]=(bucket.counts[id]||0)+1;
  totals[id]=(totals[id]||0)+1;
 }
 const managers=Object.keys(totals).sort((a,b)=>(a===unassigned)-(b===unassigned)||totals[b]-totals[a]);
 return {rows:dated,undated:mine.filter(row=>!row.date),managers,totals,total:dated.length,
  months:[...months.values()].sort((a,b)=>b.month.localeCompare(a.month))};
}
