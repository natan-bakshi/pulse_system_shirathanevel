import React from 'react';
import {ChevronDown,HelpCircle,Loader2} from 'lucide-react';
import {Input} from '@/components/ui/input';
import {Popover,PopoverContent,PopoverTrigger} from '@/components/ui/popover';
import {useLanguage} from '@/i18n/LanguageProvider';

// Shared building blocks of every service editor. One tone per subject:
// money, the supplier's arrival, and what the client sees.
export const TONES={
  money:{tile:'border-emerald-200/80 bg-emerald-50/50',label:'text-emerald-900',icon:'bg-emerald-100 text-emerald-800'},
  supplier:{tile:'border-sky-200/80 bg-sky-50/50',label:'text-sky-900',icon:'bg-sky-100 text-sky-800'},
  client:{tile:'border-red-200/70 bg-red-50/40',label:'text-red-900',icon:'bg-red-100/80 text-red-800'}
};
// 16px text on phones: a smaller field makes iPhones zoom the whole page in.
export const tileControl='h-8 w-full min-w-0 border-0 bg-transparent px-1.5 text-base font-medium shadow-none focus:ring-0 focus:ring-offset-0 focus-visible:ring-0 focus-visible:ring-offset-0 md:text-sm';

// Without the desktop arrows, which take the room of a digit or two.
export const numberControl=`${tileControl} px-1 [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`;

// Editors take the width they are given and never widen the dialog around
// them, however long a name, a location or a description is.
export const fitWidth='w-full min-w-0 [contain:inline-size]';

// Opens on tap as well, unlike a hover-only tooltip.
export function FieldHelp({children}) {
  const {t,dir}=useLanguage();
  return <Popover>
    <PopoverTrigger asChild>
      <button type="button" aria-label={t('הסבר')} className="shrink-0 rounded-full p-0.5 text-gray-400 hover:text-gray-600"><HelpCircle className="h-3.5 w-3.5"/></button>
    </PopoverTrigger>
    <PopoverContent dir={dir} side="top" className="w-64 p-3 text-xs leading-5 text-gray-700">{children}</PopoverContent>
  </Popover>;
}

export function FieldTile({label,htmlFor,tone='money',help,saving=false,className='',children}) {
  const style=TONES[tone];
  return <div className={`min-w-0 rounded-lg border ${style.tile} focus-within:ring-2 focus-within:ring-red-800/30 ${className}`}>
    <div className="flex min-w-0 items-center gap-0.5 px-1.5 pt-1">
      <label htmlFor={htmlFor} className={`truncate text-[11px] font-medium leading-4 ${style.label}`}>{label}</label>
      {help&&<FieldHelp>{help}</FieldHelp>}
      {saving&&<Loader2 className="ms-auto h-3 w-3 shrink-0 animate-spin text-gray-400"/>}
    </div>
    {children}
  </div>;
}

// The groups of less frequent fields as compact buttons, two in a line on a
// phone. Each says what is set now; the open one shows its fields underneath.
export function FieldSections({sections,open,onToggle}) {
  const shown=sections.filter(Boolean),active=shown.find(section=>section.name===open);
  return <div className="space-y-1.5">
    <div className="grid grid-cols-2 gap-1.5 md:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
      {shown.map(({name,id,icon:Icon,title,summary,tone='client'})=>{
        const isOpen=name===open;
        return <button key={name} type="button" aria-expanded={isOpen} aria-controls={id} onClick={()=>onToggle(isOpen?null:name)}
          className={`flex min-h-[2.75rem] min-w-0 items-center gap-1.5 rounded-lg border px-1.5 py-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-800/40 ${isOpen?`${TONES[tone].tile} ring-1 ring-inset ring-current/10`:'border-gray-200 bg-white hover:bg-gray-50'}`}>
          <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md sm:h-7 sm:w-7 ${TONES[tone].icon}`}><Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4"/></span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium leading-4 text-gray-900">{title}</span>
            <span className="block truncate text-[11px] leading-4 text-gray-500">{summary}</span>
          </span>
          <ChevronDown className={`hidden h-3.5 w-3.5 shrink-0 sm:block text-gray-400 transition-transform motion-reduce:transition-none ${isOpen?'rotate-180':''}`}/>
        </button>;
      })}
    </div>
    {active&&<div id={active.id} role="group" aria-label={active.title} className="space-y-1.5">{active.children}</div>}
  </div>;
}

export function TimeTile({id,value,onChange,onBlur,saving}) {
  const {t}=useLanguage();
  return <FieldTile label={t('שעת התייצבות')} htmlFor={id} tone="supplier" saving={saving}
    help={t('אופציונלי. אם הוגדרה - היא תופיע לספק במקום שעת האירוע (ביומן, התראות, הודעות וממשק). אם תישאר ריקה - הספק יראה את שעת האירוע הרגילה.')}>
    <Input id={id} type="time" value={value||''} onChange={e=>onChange(e.target.value)} onBlur={onBlur} disabled={saving} className={`${tileControl} max-md:[&::-webkit-calendar-picker-indicator]:hidden`}/>
  </FieldTile>;
}

export function LocationTile({id,label,value,onChange,onBlur,placeholder,help,saving,className=''}) {
  const {t}=useLanguage();
  return <FieldTile label={label||t('מיקום התייצבות')} htmlFor={id} tone="supplier" saving={saving} className={className}
    help={help||t('אופציונלי. אם הוגדר - הספק יקבל אותו במקום מיקום האירוע בהודעות, בתזכורות, ביומן ובמערכת. אם יישאר ריק - הספק יקבל את מיקום האירוע.')}>
    <Input id={id} value={value||''} title={value||undefined} maxLength={180} placeholder={placeholder} onChange={e=>onChange(e.target.value)} onBlur={onBlur} disabled={saving} className={tileControl}/>
  </FieldTile>;
}

// The arrival fields of one service, the same in every dialog that edits it.
export function SupplierArrivalFields({idPrefix,time,location,defaultLocation='',eventTime='',eventLocation='',onTime,onLocation,onTimeBlur,onLocationBlur,savingField}) {
  const {t}=useLanguage();
  const fallback=eventLocation?`${t('מיקום האירוע')}: ${eventLocation}`:t('מיקום האירוע');
  return <div className={`${fitWidth} space-y-1.5`}>
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-1.5">
      <TimeTile id={`${idPrefix}-supplier_arrival_time`} value={time} onChange={onTime} onBlur={onTimeBlur} saving={savingField==='supplier_arrival_time'}/>
      <LocationTile id={`${idPrefix}-supplier_location`} value={location} onChange={onLocation} onBlur={onLocationBlur} placeholder={fallback} saving={savingField==='supplier_location'}/>
    </div>
    {defaultLocation&&!String(location||'').trim()&&
      <button type="button" onClick={()=>onLocation(defaultLocation,true)} className="text-xs font-medium text-sky-800 underline-offset-2 hover:underline">
        {t('השתמש בברירת המחדל:')} {defaultLocation}
      </button>}
    {!time&&eventTime&&<p className="text-xs text-gray-500">{t('ללא שעה, הספק יקבל את שעת האירוע:')} {eventTime}</p>}
  </div>;
}
