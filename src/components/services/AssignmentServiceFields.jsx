import React from 'react';
import {Textarea} from '@/components/ui/textarea';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {FieldTile,SupplierArrivalFields,tileControl} from '@/components/services/ServiceFields';
import {useLanguage} from '@/i18n/LanguageProvider';

// Service details inside the two assignment dialogs (dashboard and board).
export default function AssignmentServiceFields({value,onChange,eventTime='',eventLocation=''}) {
  const {t}=useLanguage();
  return <div className="space-y-2">
    <SupplierArrivalFields idPrefix="assignment" time={value.arrivalTime} location={value.location} defaultLocation={value.defaultLocation}
      eventTime={eventTime} eventLocation={eventLocation} onTime={arrivalTime=>onChange({arrivalTime})} onLocation={location=>onChange({location})}/>
    <div className="flex flex-wrap gap-2 [&>*]:grow [&>*:first-child]:basis-[7.75rem] [&>*:last-child]:grow-[3] [&>*:last-child]:basis-40">
      <FieldTile label={t('שיבוצים נדרשים')} htmlFor="assignment-min_suppliers" tone="supplier">
        <Select value={String(value.minSuppliers||0)} onValueChange={minSuppliers=>onChange({minSuppliers})}>
          <SelectTrigger id="assignment-min_suppliers" className={tileControl}><SelectValue/></SelectTrigger>
          <SelectContent>{[0,1,2,3,4,5,6,7,8,9,10].map(n=><SelectItem key={n} value={String(n)}>{String(n)}</SelectItem>)}</SelectContent>
        </Select>
      </FieldTile>
      <FieldTile label={t('הערה ללקוח')} htmlFor="assignment-client_notes" tone="client">
        <Textarea id="assignment-client_notes" rows={1} value={value.serviceNotes} onChange={e=>onChange({serviceNotes:e.target.value})}
          className="min-h-[2.25rem] resize-y border-0 bg-transparent px-2 py-1.5 text-sm shadow-none focus-visible:ring-0"/>
      </FieldTile>
    </div>
  </div>;
}
