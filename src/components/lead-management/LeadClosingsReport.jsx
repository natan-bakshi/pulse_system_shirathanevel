import React,{useMemo,useState} from 'react';
import {Link} from 'react-router-dom';
import {useQuery} from '@tanstack/react-query';
import {ChevronDown} from 'lucide-react';
import {base44} from '@/api/base44Client';
import {useLanguage} from '@/i18n/LanguageProvider';
import {Button} from '@/components/ui/button';
import {Card,CardContent,CardHeader,CardTitle} from '@/components/ui/card';
import {Collapsible,CollapsibleContent,CollapsibleTrigger} from '@/components/ui/collapsible';
import {getEventDisplayName} from '@/lib/eventDisplayName';
import {israelDate,staffName} from '../../../base44/shared/leadManagement.js';
import {useLeadManagement} from './LeadManagement';
import {closedStatuses,closingRows,periodRange,summarizeClosings,unassigned} from './leadClosings.js';

const eventFields=['id','status','event_name','family_name','child_name','organizer_type','custom_organizer_fields','event_date',
 'lead_closed_by_id','lead_closed_date','stored_card_qa_only','whatsapp_buttons_qa_fixture'];
const pageSize=500;
async function readAll(entity,query,fields){
 const rows=[];
 for(let skip=0;;skip+=pageSize){
  const page=await entity.filter(query,'-created_date',pageSize,skip,fields);
  rows.push(...page);
  if(page.length<pageSize)return rows;
 }
}
async function loadClosings(){
 const [events,agreements]=await Promise.all([
  readAll(base44.entities.Event,{status:{$in:closedStatuses}},eventFields),
  readAll(base44.entities.EventAgreement,{closing_applied:true},['id','event_id','completed_at'])
 ]);
 return closingRows(events,agreements);
}
const control='w-full rounded-md border border-gray-300 bg-white px-2 py-2 text-sm text-gray-900';
const showDate=date=>date.split('-').reverse().join('/');

export default function LeadClosingsReport(){
 const {locale}=useLanguage(),en=locale==='en';
 const management=useLeadManagement();
 const [open,setOpen]=useState(false);
 const [period,setPeriod]=useState('year');
 const [range,setRange]=useState(()=>periodRange('year',israelDate()));
 const [managerId,setManagerId]=useState('all');
 const closings=useQuery({queryKey:['leadClosings'],queryFn:loadClosings,enabled:open&&management.enabled});
 const rows=closings.data;
 const summary=useMemo(()=>summarizeClosings(rows||[],{...range,managerId}),[rows,range,managerId]);
 if(!management.enabled)return null;

 const name=id=>id===unassigned?(en?'Unassigned':'טרם שויך'):staffName(management.staff,id)||(en?'Inactive staff member':'משתמש שאינו זמין');
 const formerStaff=[...new Set((rows||[]).map(row=>row.managerId))].filter(id=>id!==unassigned&&!management.staff.some(s=>s.id===id));
 const choosePeriod=value=>{setPeriod(value);if(value!=='custom')setRange(periodRange(value,israelDate()));};
 const eventRow=({event,date,managerId:id})=><li key={event.id} className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-b py-2 last:border-0">
  <Link className="font-medium text-blue-700 underline" to={`/EventDetails?id=${event.id}`}>{getEventDisplayName(event)}</Link>
  <span className="text-gray-600">{name(id)}{date&&` · ${showDate(date)}`}</span>
 </li>;

 return <Card className="bg-white/95"><Collapsible open={open} onOpenChange={setOpen}>
  <CardHeader>
   <CollapsibleTrigger asChild><button type="button" className="flex items-center gap-2 text-start">
    <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${open?'rotate-180':''}`}/>
    <CardTitle>{en?'Closings by manager':'סגירות לפי מנהל'}</CardTitle>
   </button></CollapsibleTrigger>
  </CardHeader>
  <CollapsibleContent><CardContent className="space-y-4">
   <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
    <label className="space-y-1"><span className="text-xs text-gray-500">{en?'Period':'תקופה'}</span>
     <select className={control} value={period} onChange={e=>choosePeriod(e.target.value)}>
      <option value="month">{en?'This month':'החודש'}</option>
      <option value="previous">{en?'Last month':'החודש הקודם'}</option>
      <option value="year">{en?'This year':'השנה'}</option>
      <option value="custom">{en?'Custom dates':'תאריכים לבחירה'}</option>
     </select></label>
    <label className="space-y-1"><span className="text-xs text-gray-500">{en?'Manager':'מנהל'}</span>
     <select className={control} value={managerId} onChange={e=>setManagerId(e.target.value)}>
      <option value="all">{en?'All managers':'כל המנהלים'}</option>
      {[...management.staff.map(s=>s.id),...formerStaff,unassigned].map(id=><option key={id} value={id}>{name(id)}</option>)}
     </select></label>
    {[['from',en?'From':'מתאריך'],['to',en?'To':'עד תאריך']].map(([key,label])=><label key={key} className="space-y-1"><span className="text-xs text-gray-500">{label}</span>
     <input type="date" dir="ltr" className={control} value={range[key]} onChange={e=>{const value=e.target.value;setPeriod('custom');setRange(old=>({...old,[key]:value}));}}/></label>)}
   </div>
   {closings.isError?<div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-700">{en?'Could not load closings.':'לא ניתן לטעון את הסגירות כרגע.'}<Button size="sm" variant="outline" onClick={()=>closings.refetch()}>{en?'Try again':'לנסות שוב'}</Button></div>
   :!rows?<p role="status" className="py-6 text-center text-gray-500">{en?'Loading closings…':'טוען סגירות...'}</p>
   :<>
    {summary.total===0?<p className="py-6 text-center text-gray-500">{en?'No closings in this selection.':'אין סגירות בסינון שנבחר.'}</p>:<>
     <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead><tr className="border-b text-xs text-gray-500">
       <th scope="col" className="p-2 text-start">{en?'Month':'חודש'}</th>
       {summary.managers.map(id=><th scope="col" key={id} className="p-2 text-center">{name(id)}</th>)}
       <th scope="col" className="p-2 text-center">{en?'Total':'סה״כ'}</th></tr></thead>
      <tbody>{summary.months.map(({month,total,counts})=><tr key={month} className="border-b">
       <th scope="row" className="p-2 text-start font-medium">{month.split('-').reverse().join('/')}</th>
       {summary.managers.map(id=><td key={id} className="p-2 text-center">{counts[id]||0}</td>)}
       <td className="p-2 text-center font-semibold">{total}</td></tr>)}</tbody>
      <tfoot><tr className="font-bold">
       <th scope="row" className="p-2 text-start">{en?'Total':'סה״כ'}</th>
       {summary.managers.map(id=><td key={id} className="p-2 text-center">{summary.totals[id]}</td>)}
       <td className="p-2 text-center text-red-800">{summary.total}</td></tr></tfoot>
     </table></div>
     <details className="text-sm"><summary className="cursor-pointer font-medium">{en?'Closed events':'פירוט האירועים'} ({summary.total})</summary><ul className="mt-2">{summary.rows.map(eventRow)}</ul></details>
    </>}
    {summary.undated.length>0&&<details className="text-sm"><summary className="cursor-pointer font-medium">{en?'Not counted, closing date missing':'לא נספרו, חסר תאריך סגירה'} ({summary.undated.length})</summary><ul className="mt-2">{summary.undated.map(eventRow)}</ul></details>}
   </>}
  </CardContent></CollapsibleContent>
 </Collapsible></Card>;
}
