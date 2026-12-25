import React from 'react';
import {ChevronDown,HelpCircle,Loader2,MapPin} from 'lucide-react';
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
export const tileControl='h-9 w-full min-w-0 border-0 bg-transparent px-2 text-sm font-medium shadow-none focus:ring-0 focus:ring-offset-0 focus-visible:ring-0 focus-visible:ring-offset-0 md:text-sm';

// Fits as many tiles in one line as the available width allows; a tile that wraps fills its line.
export function FieldGrid({children,min='6.25rem',className=''}) {
  return <div className={`flex flex-wrap gap-2 [&>*]:grow [&>*]:basis-[var(--tile-min)] ${className}`} style={{'--tile-min':min}}>{children}</div>;
}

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
    <div className="flex items-center gap-1 px-2 pt-1.5">
      <label htmlFor={htmlFor} className={`truncate text-[11px] font-medium leading-4 ${style.label}`}>{label}</label>
      {help&&<FieldHelp>{help}</FieldHelp>}
      {saving&&<Loader2 className="ms-auto h-3 w-3 shrink-0 animate-spin text-gray-400"/>}
    </div>
    {children}
  </div>;
}

// A closed row says what is set now, so opening it is needed only to change it.
export function FieldSection({id,icon:Icon,title,summary,tone='client',open,onToggle,children}) {
  return <div className={open?'bg-gray-50/70':''}>
    <button type="button" aria-expanded={open} aria-controls={id} onClick={onToggle}
      className="flex min-h-[2.75rem] w-full items-center gap-2 px-2.5 py-1.5 text-start hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-red-800/40">
      <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${TONES[tone].icon}`}><Icon className="h-4 w-4"/></span>
      <span className="shrink-0 text-sm font-medium text-gray-900">{title}</span>
      <span className="min-w-0 flex-1 truncate text-end text-xs text-gray-500">{open?'':summary}</span>
      <ChevronDown className={`h-4 w-4 shrink-0 text-gray-400 transition-transform motion-reduce:transition-none ${open?'rotate-180':''}`}/>
    </button>
    {open&&<div id={id} className="space-y-2 px-2.5 pb-3 pt-1">{children}</div>}
  </div>;
}

export function TimeTile({id,value,onChange,onBlur,saving}) {
  const {t}=useLanguage();
  return <FieldTile label={t('שעת התייצבות')} htmlFor={id} tone="supplier" saving={saving}
    help={t('אופציונלי. אם הוגדרה - היא תופיע לספק במקום שעת האירוע (ביומן, התראות, הודעות וממשק). אם תישאר ריקה - הספק יראה את שעת האירוע הרגילה.')}>
    <Input id={id} type="time" value={value||''} onChange={e=>onChange(e.target.value)} onBlur={onBlur} disabled={saving} className={tileControl}/>
  </FieldTile>;
}

export function LocationTile({id,label,value,onChange,onBlur,placeholder,help,saving,className=''}) {
  const {t}=useLanguage();
  return <FieldTile label={label||t('מיקום התייצבות')} htmlFor={id} tone="supplier" saving={saving} className={className}
    help={help||t('אופציונלי. אם הוגדר - הספק יקבל אותו במקום מיקום האירוע בהודעות, בתזכורות, ביומן ובמערכת. אם יישאר ריק - הספק יקבל את מיקום האירוע.')}>
    <div className="relative">
      <MapPin className="pointer-events-none absolute start-2 top-2.5 h-4 w-4 text-sky-700/60"/>
      <Input id={id} value={value||''} maxLength={180} placeholder={placeholder} onChange={e=>onChange(e.target.value)} onBlur={onBlur} disabled={saving} className={`${tileControl} ps-8`}/>
    </div>
  </FieldTile>;
}

// The arrival fields of one service, the same in every dialog that edits it.
export function SupplierArrivalFields({idPrefix,time,location,defaultLocation='',eventTime='',eventLocation='',onTime,onLocation,onTimeBlur,onLocationBlur,savingField}) {
  const {t}=useLanguage();
  const fallback=eventLocation?`${t('מיקום האירוע')}: ${eventLocation}`:t('מיקום האירוע');
  return <div className="space-y-1.5">
    <div className="flex flex-wrap gap-2 [&>*]:grow [&>*:first-child]:basis-[7.75rem] [&>*:last-child]:grow-[3] [&>*:last-child]:basis-40">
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
