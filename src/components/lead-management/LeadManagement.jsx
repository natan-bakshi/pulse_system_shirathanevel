import React,{useState,useRef} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {base44} from '@/api/base44Client';
import {useLanguage} from '@/i18n/LanguageProvider';
import {Card,CardHeader,CardTitle,CardContent} from '@/components/ui/card';
import {Button} from '@/components/ui/button';
import {Switch} from '@/components/ui/switch';
import {leadManagementKey,leadFields,leadClosedDateField,israelDate,parseLeadConfig,initialLeadFields,closedLeadFields,isClosingTransition,staffName} from '../../../base44/shared/leadManagement.js';

const settingsQuery={queryKey:['leadManagementConfig'],queryFn:()=>base44.entities.AppSettings.filter({setting_key:leadManagementKey},'-created_date',2),staleTime:300000};
const userQuery={queryKey:['currentUser'],queryFn:()=>base44.auth.me(),staleTime:300000};
const staffQuery={queryKey:['leadManagementStaff'],queryFn:()=>base44.entities.User.filter({role:'admin'}),staleTime:300000};
const captions=[['בעל הליד','Lead owner'],['סגר את האירוע','Closed by'],['אחראי טיפול','Current handler']];
const editableFields=[...leadFields,leadClosedDateField];
const control='w-full rounded-md border border-gray-300 bg-white px-2 py-2 text-sm text-gray-900';

export function useLeadManagement(settings,allowed=true,forceStaff=false){
 const settingQuery=useQuery({...settingsQuery,enabled:allowed});
 const rows=settingQuery.data??settings;
 const cfg=parseLeadConfig(rows);
 const user=useQuery({...userQuery,enabled:allowed&&(cfg.enabled||forceStaff)});
 const admin=allowed&&user.data?.role==='admin';
 const staff=useQuery({...staffQuery,enabled:admin&&(cfg.enabled||forceStaff)});
 return {config:cfg,enabled:admin&&cfg.enabled,staff:staff.data||[],staffReady:staff.isSuccess,
  loading:allowed&&(!rows||((cfg.enabled||forceStaff)&&(!user.data||admin&&staff.isLoading))),user:user.data};
}

// On save resolve the same cached settings/staff even if the form was submitted before queries finished.
export async function leadFieldsOnSave(cache,previous,status,draft){
 if(previous&&!draft&&!isClosingTransition(previous.status,status))return {};
 try{
  const cfg=parseLeadConfig(await cache.fetchQuery(settingsQuery));
  if(!cfg.enabled)return {};
  const user=await cache.fetchQuery(userQuery);
  if(user?.role!=='admin')return {};
  const patch=previous?closedLeadFields(cfg,previous.status,status,user.id):
   initialLeadFields(cfg,user.id,(await cache.fetchQuery(staffQuery)).map(u=>u.id),status);
  if(draft){
   const ids=(await cache.fetchQuery(staffQuery)).map(u=>u.id);
   for(const key of leadFields){
    if(!Object.hasOwn(draft,key))continue;
    const value=draft[key];
    if(value===''||ids.includes(value))patch[key]=value;
   }
  }
  // An actual new closure is attributed to the administrator who performed it.
  if(isClosingTransition(previous?.status,status))patch.lead_closed_by_id=user.id;
  return patch;
 }catch{console.warn('[LeadManagement] attribution unavailable');return {};}
}
function StaffSelect({value,onChange,staff,label,disabled,options=[],emptyLabel}){
 const {locale}=useLanguage();
 const en=locale==='en';
 const known=options.some(o=>o.value===value)||staff.some(s=>s.id===value);
 return <label className="block space-y-1 min-w-0"><span className="text-sm font-medium">{label}</span>
  <select className={control} value={value||''} disabled={disabled} onChange={e=>onChange(e.target.value)}>
   <option value="">{emptyLabel||(en?'Unassigned':'ללא שיוך')}</option>
   {value&&!known&&<option value={value}>{en?'Previously assigned (inactive)':'משויך למשתמש שאינו זמין'}</option>}
   {options.map(o=><option key={o.value} value={o.value}>{o.label}</option>)}
   {staff.map(s=><option key={s.id} value={s.id}>{staffName(staff,s.id)}</option>)}
  </select>
 </label>;
}
export function LeadFieldsEditor({values,onChange,staff,disabled=false,includeClosed=true}){
 const {locale}=useLanguage();
 return <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
 {leadFields.map((key,i)=>key==='lead_closed_by_id'&&!includeClosed?null:
  <StaffSelect key={key} value={values[key]} onChange={value=>onChange(key,value)} staff={staff}
   label={captions[i][locale==='en'?1:0]} disabled={disabled}/>)}
  {includeClosed&&<label className="block space-y-1 min-w-0"><span className="text-sm font-medium">{locale==='en'?'Closing date':'תאריך סגירה'}</span>
   <input type="date" dir="ltr" className={control} max={israelDate()} value={values[leadClosedDateField]||''} disabled={disabled} onChange={e=>onChange(leadClosedDateField,e.target.value)}/>
  </label>}
 </div>;
}
function LeadSummary({event,management}){
 const {locale}=useLanguage();
 if(!management?.enabled)return null;
 return <div className="text-sm text-gray-700 rounded-md border bg-gray-50 p-2 space-y-1">
  {leadFields.map((key,i)=><div key={key} className="break-words">
   <span className="font-medium">{captions[i][locale==='en'?1:0]}: </span>
   {staffName(management.staff,event[key])||(event[key]?(management.staffReady?(locale==='en'?'Inactive staff member':'משתמש שאינו זמין'):'…'):(locale==='en'?'Unassigned':'טרם שויך'))}
  </div>)}
  {event[leadClosedDateField]&&<div><span className="font-medium">{locale==='en'?'Closing date':'תאריך סגירה'}: </span>{event[leadClosedDateField].split('-').reverse().join('/')}</div>}
 </div>;
}
export function LeadDetailsCard({event,allowed}){
 const {locale}=useLanguage(),en=locale==='en',cache=useQueryClient();
 const management=useLeadManagement(undefined,allowed);
 const [draft,setDraft]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false);
 if(!management.enabled)return null;
 const save=async()=>{
  if(lock.current||!draft)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const fresh=await base44.entities.Event.get(event.id);
   const patch=Object.fromEntries(editableFields.filter(k=>Object.hasOwn(draft,k)&&draft[k]!==String(fresh[k]||'')).map(k=>[k,draft[k]]));
   if(Object.keys(patch).length){
    const config=parseLeadConfig(await cache.fetchQuery({...settingsQuery,staleTime:0}));
    if(!config.enabled)throw Error('disabled');
    if(leadFields.some(key=>patch[key]&&!management.staff.some(s=>s.id===patch[key])))throw Error('staff');
    const match={id:event.id,...Object.fromEntries(Object.keys(patch).map(k=>[k,draft.original[k]??null]))};
    const result=await base44.entities.Event.updateMany(match,{$set:patch});
    if(result?.updated!==1)throw Error('changed');
    cache.setQueryData(['event',event.id],old=>old?{...old,...patch}:old);
    cache.setQueriesData({queryKey:['events']},old=>Array.isArray(old)?old.map(e=>e.id===event.id?{...e,...patch}:e):old);
    cache.invalidateQueries({queryKey:['event',event.id]});
    cache.invalidateQueries({queryKey:['events']});
    cache.invalidateQueries({queryKey:['leadClosings']});
   }
   setDraft(null);
  }catch{setError(en?'Could not save. Refresh and try again.':'לא ניתן לשמור כרגע. יש לרענן ולנסות שוב.');}
  finally{lock.current=false;setBusy(false);}
 };
 return <Card className="bg-white/95 shadow-sm">
  <CardHeader className="flex flex-row items-center justify-between gap-2"><CardTitle className="text-base">{en?'Event responsibility':'אחריות על האירוע'}</CardTitle>
   {!draft&&<Button variant="outline" size="sm" disabled={!management.staffReady} onClick={()=>{setError('');setDraft({original:Object.fromEntries(editableFields.map(k=>[k,event[k]]))});}}>{en?'Edit':'עריכה'}</Button>}
  </CardHeader>
  <CardContent className="space-y-3">
   {draft?<><LeadFieldsEditor values={{...event,...draft}} staff={management.staff} disabled={busy} onChange={(key,value)=>setDraft(d=>({...d,[key]:value}))}/>
    <div className="flex gap-2"><Button size="sm" disabled={busy} onClick={save}>{busy?(en?'Saving…':'שומר…'):(en?'Save':'שמירה')}</Button><Button size="sm" variant="outline" disabled={busy} onClick={()=>setDraft(null)}>{en?'Cancel':'ביטול'}</Button></div>
   </>:<LeadSummary event={event} management={management}/>}
   {error&&<p role="alert" className="text-sm text-red-700">{error}</p>}
  </CardContent>
 </Card>;
}
export function LeadManagementSettings({settings}){
 const {locale}=useLanguage(),en=locale==='en',cache=useQueryClient();
 const management=useLeadManagement(settings,true,true);
 const [draft,setDraft]=useState(null),[busy,setBusy]=useState(false),[msg,setMsg]=useState('');
 const lock=useRef(false);
 const cfg=draft||management.config;
 const save=async()=>{
  if(lock.current)return;
  lock.current=true;setBusy(true);setMsg('');
  try{
   const rows=await base44.entities.AppSettings.filter({setting_key:leadManagementKey},'-created_date',2);
   if(rows.length>1)throw Error('Duplicate settings');
   const valid=id=>!id||management.staff.some(s=>s.id===id);
   if(cfg.enabled&&(!['creator',''].includes(cfg.defaultOwner)&&!valid(cfg.defaultOwner)||!['owner','creator',''].includes(cfg.defaultHandler)&&!valid(cfg.defaultHandler)))throw Error('Invalid staff');
   const data={setting_key:leadManagementKey,setting_value:JSON.stringify(cfg)};
   if(rows[0])await base44.entities.AppSettings.update(rows[0].id,data);
   else await base44.entities.AppSettings.create(data);
   await Promise.all([cache.invalidateQueries({queryKey:['leadManagementConfig']}),cache.invalidateQueries({queryKey:['appSettings']})]);
   setDraft(null);setMsg(en?'Settings saved':'ההגדרות נשמרו');
  }catch{setMsg(en?'Unable to save settings':'לא ניתן לשמור את ההגדרות');}
  finally{lock.current=false;setBusy(false);}
 };
 return <Card className="bg-white/95 shadow-xl"><CardHeader><CardTitle>{en?'Lead and event responsibility':'ניהול לידים ואחריות על אירועים'}</CardTitle></CardHeader>
  <CardContent className="space-y-4">
   <label className="flex items-center gap-3"><Switch checked={cfg.enabled} disabled={busy} onCheckedChange={enabled=>setDraft({...cfg,enabled})}/><span className="font-medium">{en?'Enable lead ownership':'הפעלת שיוך אנשי צוות ללידים ואירועים'}</span></label>
   {cfg.enabled&&<><div className="grid sm:grid-cols-2 gap-3">
    <StaffSelect label={en?'Default lead owner':'בעל ליד כברירת מחדל'} staff={management.staff} value={cfg.defaultOwner} onChange={defaultOwner=>setDraft({...cfg,defaultOwner})} disabled={busy||!management.staffReady} options={[{value:'creator',label:en?'Event creator':'יוצר האירוע'}]}/>
    <StaffSelect label={en?'Default handler':'אחראי טיפול כברירת מחדל'} staff={management.staff} value={cfg.defaultHandler} onChange={defaultHandler=>setDraft({...cfg,defaultHandler})} disabled={busy||!management.staffReady} options={[{value:'owner',label:en?'Lead owner':'בעל הליד'},{value:'creator',label:en?'Event creator':'יוצר האירוע'}]}/>
   </div><p className="text-sm text-gray-600">{en?'Defaults apply to new events. Automatic closing is credited to the agreement creator. Existing assignments are kept when disabled.':'ברירות המחדל חלות על אירועים חדשים. סגירה אוטומטית משויכת למנהל שהכין את ההסכם. כיבוי ההגדרה מסתיר את השיוכים ושומר אותם.'}</p></>}
   <Button disabled={busy||!draft||(cfg.enabled&&!management.staffReady)} onClick={save}>{busy?(en?'Saving…':'שומר…'):(en?'Save responsibility settings':'שמור הגדרות אחריות')}</Button>
   {msg&&<p role="status" className="text-sm">{msg}</p>}
  </CardContent>
 </Card>;
}
