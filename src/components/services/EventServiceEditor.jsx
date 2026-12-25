import React,{useRef} from 'react';
import ReactQuill from 'react-quill';
import 'react-quill/dist/quill.snow.css';
import {Bus,Clock,FileText,Loader2,MapPin,MessageSquareText,Pencil,Plus,Save,Tag,Trash2} from 'lucide-react';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Switch} from '@/components/ui/switch';
import {Checkbox} from '@/components/ui/checkbox';
import {Textarea} from '@/components/ui/textarea';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuLabel,DropdownMenuSeparator,DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import ContactPicker from '@/components/ui/ContactPicker';
import {FieldSections,FieldTile,fitWidth,numberControl,SupplierArrivalFields,tileControl} from '@/components/services/ServiceFields';
import {addPoint,readTransportUnits,removePoint,transportPatch,withPoint} from '@/lib/transportUnits';
import {getCurrencySymbol,getEffectiveCurrency,convertCurrency} from '@/components/utils/currencyUtils';
import {useLanguage} from '@/i18n/LanguageProvider';

export const isTransport=definition=>definition?.category==='נסיעות';
const SUPPLIER_COUNTS=[0,1,2,3,4,5,6,7,8,9,10];
const SECTION_OF={supplier_arrival_time:'arrival',supplier_location:'arrival',show_price_in_quote:'quote',price_display_mode:'quote',
  service_name:'text',service_description:'text',client_notes:'note',pickup_point:'transport'};
const fieldId=(serviceId,field)=>`service-${serviceId}-${field}`;
const plainText=html=>String(html||'').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/\s+/g,' ').trim();
const requiredSuppliers=(service,definition)=>service.min_suppliers??definition?.default_min_suppliers??0;

function useServiceSummaries(service,definition,primaryCurrency) {
  const {t}=useLanguage();
  const caption={direct_payment:t('תשלום ישיר'),estimated_price:t('מחיר מוערך'),custom_text:service.price_display_text||t('טקסט חופשי')}[service.price_display_mode]||'';
  return {
    caption,
    price:getCurrencySymbol(getEffectiveCurrency(service.currency,primaryCurrency))+(Number(service.custom_price)||0).toLocaleString(),
    vat:service.includes_vat?t('כולל'):t('לא כולל'),
    shown:service.show_price_in_quote===false?t('מוסתר'):t('מוצג'),
    time:service.supplier_arrival_time||t('שעת האירוע'),
    location:service.supplier_location||t('מיקום האירוע'),
    required:String(requiredSuppliers(service,definition)),
    note:service.client_notes||t('ללא'),
    name:service.service_name||definition?.service_name||''
  };
}

// The list of everything that can be changed on one service. Picking an item
// opens only the group it belongs to and puts the cursor in the right field.
export function ServiceEditMenu({service,definition,allInclusive=false,primaryCurrency='ILS',onPick}) {
  const {t,dir}=useLanguage();
  const picked=useRef(null);
  const s=useServiceSummaries(service,definition,primaryCurrency);
  const groups=[
    [t('מחיר וכמות'),[
      !allInclusive&&['custom_price',t('מחיר'),s.price],
      ['quantity',t('כמות'),String(service.quantity||1)],
      !allInclusive&&['includes_vat',t('מע"מ'),s.vat]]],
    [t('ספק'),[
      ['supplier_arrival_time',t('שעת התייצבות'),s.time],
      ['supplier_location',t('מיקום התייצבות'),s.location],
      ['min_suppliers',t('שיבוצים נדרשים'),s.required]]],
    [t('הצגה ללקוח'),[
      ['service_name',t('שם השירות'),s.name],
      ['show_price_in_quote',t('הצגת מחיר'),s.shown],
      ['price_display_mode',t('כיתוב נוסף'),s.caption||t('ללא')],
      ['service_description',t('תיאור השירות'),''],
      ['client_notes',t('הערה ללקוח'),service.client_notes?s.note:''],
      isTransport(definition)&&['pickup_point',t('פרטי נסיעה'),'']]]
  ];
  return <DropdownMenu dir={dir}>
    <DropdownMenuTrigger asChild>
      <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 gap-1.5 border-red-200 px-2.5 text-xs text-red-800 hover:bg-red-50 hover:text-red-900">
        <Pencil className="h-3.5 w-3.5"/>{t('שינוי')}
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="max-h-[min(28rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto"
      onCloseAutoFocus={event=>{
        if(!picked.current)return;
        event.preventDefault();
        const target=document.getElementById(fieldId(service.id,picked.current));
        picked.current=null;
        target?.scrollIntoView({block:'center'});
        (target?.querySelector('.ql-editor')||target)?.focus();
      }}>
      {groups.map(([title,items],index)=><React.Fragment key={title}>
        {index>0&&<DropdownMenuSeparator/>}
        <DropdownMenuLabel className="py-1 text-[11px] font-semibold text-gray-500">{title}</DropdownMenuLabel>
        {items.filter(Boolean).map(([field,label,value])=><DropdownMenuItem key={field} className="min-h-[2.25rem] gap-3"
          onSelect={()=>{picked.current=field;onPick(SECTION_OF[field]||null);}}>
          <span className="shrink-0">{label}</span>
          <span className="ms-auto min-w-0 truncate text-xs text-gray-500">{value}</span>
        </DropdownMenuItem>)}
      </React.Fragment>)}
    </DropdownMenuContent>
  </DropdownMenu>;
}

// Only what differs from the event itself, for the closed card.
export function ServiceFacts({service}) {
  const {caption}=useServiceSummaries(service,null,'ILS');
  const {t}=useLanguage();
  const facts=[
    service.supplier_arrival_time&&[Clock,service.supplier_arrival_time,'border-sky-200 bg-sky-50 text-sky-900',t('שעת התייצבות')],
    service.supplier_location&&[MapPin,service.supplier_location,'border-sky-200 bg-sky-50 text-sky-900',t('מיקום התייצבות')],
    caption&&[Tag,caption,'border-red-200/70 bg-red-50/60 text-red-900',t('כיתוב נוסף')],
    service.show_price_in_quote===false&&[Tag,t('מחיר מוסתר'),'border-red-200/70 bg-red-50/60 text-red-900',t('הצגת מחיר')]
  ].filter(Boolean);
  if(!facts.length)return null;
  return <div className={`${fitWidth} flex flex-wrap gap-1.5`}>
    {facts.map(([Icon,text,tone,title])=><span key={title} title={title} className={`inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs ${tone}`}>
      <Icon className="h-3 w-3 shrink-0"/><span className="sr-only">{title}: </span><span className="truncate">{text}</span>
    </span>)}
  </div>;
}

function TransportFields({service,onChange,onSave}) {
  const {t}=useLanguage();
  const units=readTransportUnits(service);
  const edit=next=>onChange(transportPatch(next));
  const apply=next=>{edit(next);onSave(transportPatch(next));};
  const save=()=>onSave(transportPatch(units));
  return <div id={fieldId(service.id,'pickup_point')} tabIndex={-1} className="space-y-2 outline-none">
    {units.map((unit,u)=><div key={u} className="space-y-2">
      {units.length>1&&<div className="text-xs font-semibold text-gray-700">{t('רכב')} {u+1}</div>}
      {unit.pickupPoints.map((point,p)=>{
        const id=name=>fieldId(service.id,`pickup-${u}-${p}-${name}`);
        const set=patch=>edit(withPoint(units,u,p,patch));
        return <div key={p} className="rounded-lg border bg-white p-2">
          <div className="mb-1.5 flex items-center justify-between text-xs text-gray-500">
            <span>{t('נקודה')} {p+1}</span>
            <span className="flex items-center gap-1">
              <ContactPicker className="" onContactSelect={contact=>apply(withPoint(units,u,p,{contact:{name:contact.name||'',phone:contact.phone||''}}))}/>
              {p>0&&<Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={t('מחק נקודה')} onClick={()=>apply(removePoint(units,u,p))}><Trash2 className="h-4 w-4 text-red-500"/></Button>}
            </span>
          </div>
          <div className="grid grid-cols-2 gap-1.5 md:grid-cols-4">
            <FieldTile label={t('שעה')} tone="supplier" htmlFor={id('time')}><Input id={id('time')} type="time" value={point.time||''} onChange={e=>set({time:e.target.value})} onBlur={save} className={tileControl}/></FieldTile>
            <FieldTile label={t('מיקום')} tone="supplier" htmlFor={id('location')}><Input id={id('location')} value={point.location||''} onChange={e=>set({location:e.target.value})} onBlur={save} className={tileControl}/></FieldTile>
            <FieldTile label={t('איש קשר')} tone="supplier" htmlFor={id('name')}><Input id={id('name')} value={point.contact?.name||''} onChange={e=>set({contact:{name:e.target.value}})} onBlur={save} className={tileControl}/></FieldTile>
            <FieldTile label={t('טלפון')} tone="supplier" htmlFor={id('phone')}><Input id={id('phone')} type="tel" dir="ltr" value={point.contact?.phone||''} onChange={e=>set({contact:{phone:e.target.value}})} onBlur={save} className={`${tileControl} text-end`}/></FieldTile>
          </div>
        </div>;
      })}
      <Button type="button" variant="ghost" size="sm" className="h-8 text-xs text-sky-800" onClick={()=>apply(addPoint(units,u))}><Plus className="me-1 h-3.5 w-3.5"/>{t('הוסף נקודה')}</Button>
    </div>)}
  </div>;
}

/**
 * The one editor of a service inside an event, used while creating an event,
 * editing it and on the event page.
 *  onChange(patch)        updates the local row on every keystroke.
 *  onCommit(field,value)  optional. Saves one field at once (event page). Text
 *                         is committed on blur, and only when it differs from `saved`.
 */
export default function EventServiceEditor({service,saved,definition,allInclusive=false,primaryCurrency='ILS',exchangeRate=3.6,
  eventTime='',eventLocation='',section,onSectionChange,onChange,onCommit,savingField,onSaveGlobalDescription}) {
  const {t}=useLanguage();
  const s=useServiceSummaries(service,definition,primaryCurrency);
  const id=field=>fieldId(service.id,field);
  const saving=field=>savingField===field;
  const same=(a,b)=>JSON.stringify(a??'')===JSON.stringify(b??'')||String(a??'')===String(b??'');
  const commit=(field,value)=>{if(onCommit&&!same(saved?.[field],value))onCommit(field,value);};
  const choose=(field,value)=>onCommit?onCommit(field,value):onChange({[field]:value});
  const text=field=>({id:id(field),disabled:saving(field),onChange:e=>onChange({[field]:e.target.value}),onBlur:e=>commit(field,e.target.value)});
  const description=service.service_description||(onCommit&&definition?.service_description)||'';

  const switchCurrency=()=>{
    const from=getEffectiveCurrency(service.currency,primaryCurrency),currency=from==='ILS'?'USD':'ILS';
    const price=parseFloat(service.custom_price)||0;
    const custom_price=price>0?Math.round(convertCurrency(price,from,currency,exchangeRate)*100)/100:0;
    onChange({currency,custom_price});
    if(onCommit){onCommit('currency',currency);onCommit('custom_price',custom_price);}
  };

  return <div className={`${fitWidth} mt-1.5 space-y-1.5`}>
    <div className={`grid gap-1.5 ${allInclusive?'grid-cols-2':'grid-cols-2 min-[350px]:grid-cols-[minmax(0,1fr)_2.75rem_4.5rem_3.25rem] md:grid-cols-4'}`}>
      {!allInclusive&&<FieldTile label={t('מחיר ליחידה')} htmlFor={id('custom_price')} saving={saving('custom_price')}>
        <div className="flex items-center">
          <Input {...text('custom_price')} type="number" inputMode="decimal" placeholder="0" value={service.custom_price||''} className={numberControl}/>
          <button type="button" onClick={switchCurrency} title={t('לחץ להחלפת מטבע')} aria-label={t('לחץ להחלפת מטבע')}
            className="flex h-8 w-6 shrink-0 items-center justify-center rounded-md text-sm font-semibold text-emerald-900 hover:bg-emerald-100">
            {getCurrencySymbol(getEffectiveCurrency(service.currency,primaryCurrency))}
          </button>
        </div>
      </FieldTile>}
      <FieldTile label={t('כמות')} htmlFor={id('quantity')} saving={saving('quantity')}>
        <Input {...text('quantity')} type="number" inputMode="numeric" placeholder="1" value={service.quantity||''} className={numberControl}/>
      </FieldTile>
      <FieldTile label={t('שיבוצים')} htmlFor={id('min_suppliers')} tone="supplier" saving={saving('min_suppliers')}
        help={t('מספר הספקים המינימלי שצריך לשבץ לשירות זה כדי שהאירוע ייחשב "תפור"')}>
        <Select value={s.required} disabled={saving('min_suppliers')} onValueChange={value=>choose('min_suppliers',value)}>
          <SelectTrigger id={id('min_suppliers')} className={tileControl}><SelectValue/></SelectTrigger>
          <SelectContent>{SUPPLIER_COUNTS.map(n=><SelectItem key={n} value={String(n)}>{String(n)}</SelectItem>)}</SelectContent>
        </Select>
      </FieldTile>
      {!allInclusive&&<FieldTile label={t('מע"מ')} htmlFor={id('includes_vat')} saving={saving('includes_vat')}>
        <div className="flex h-8 items-center px-1.5">
          <Switch dir="ltr" aria-label={`${t('מע"מ')}: ${s.vat}`} id={id('includes_vat')} checked={!!service.includes_vat} disabled={saving('includes_vat')} onCheckedChange={value=>choose('includes_vat',value)}/>
        </div>
      </FieldTile>}
    </div>

    <FieldSections open={section} onToggle={onSectionChange} sections={[
      {name:'arrival',id:id('section-arrival'),icon:MapPin,title:t('התייצבות'),tone:'supplier',
        summary:service.supplier_arrival_time||service.supplier_location?`${s.time} · ${s.location}`:t('לפי האירוע'),
        children:<>
        <SupplierArrivalFields idPrefix={`service-${service.id}`} time={service.supplier_arrival_time} location={service.supplier_location}
          defaultLocation={definition?.default_supplier_location} eventTime={eventTime} eventLocation={eventLocation} savingField={savingField}
          onTime={value=>onChange({supplier_arrival_time:value})} onTimeBlur={e=>commit('supplier_arrival_time',e.target.value)}
          onLocation={(value,now)=>{onChange({supplier_location:value});if(now)commit('supplier_location',value);}}
          onLocationBlur={e=>commit('supplier_location',e.target.value.trim())}/>
      </>},
      {name:'quote',id:id('section-quote'),icon:Tag,title:t('מחיר בהצעה'),
        summary:[s.shown,s.caption].filter(Boolean).join(' · '),
        children:<>
        <div className="grid grid-cols-2 gap-1.5">
          <FieldTile label={t('הצגת מחיר')} tone="client" htmlFor={id('show_price_in_quote')} saving={saving('show_price_in_quote')}>
            <div className="flex h-8 items-center gap-1.5 px-1.5">
              <Checkbox id={id('show_price_in_quote')} checked={service.show_price_in_quote!==false} onCheckedChange={value=>choose('show_price_in_quote',value===true)}/>
              <span className="text-xs text-gray-700">{s.shown}</span>
            </div>
          </FieldTile>
          <FieldTile label={t('כיתוב נוסף')} tone="client" htmlFor={id('price_display_mode')} saving={saving('price_display_mode')}>
            <Select value={service.price_display_mode||'default'} onValueChange={value=>choose('price_display_mode',value)}>
              <SelectTrigger id={id('price_display_mode')} className={tileControl}><SelectValue/></SelectTrigger>
              <SelectContent>
                <SelectItem value="default">{t('ללא כיתוב נוסף')}</SelectItem>
                <SelectItem value="direct_payment">{t('תשלום ישיר')}</SelectItem>
                <SelectItem value="estimated_price">{t('מחיר מוערך')}</SelectItem>
                <SelectItem value="custom_text">{t('טקסט חופשי')}</SelectItem>
              </SelectContent>
            </Select>
          </FieldTile>
          {service.price_display_mode==='custom_text'&&<FieldTile label={t('טקסט חופשי')} tone="client" className="col-span-2" htmlFor={id('price_display_text')} saving={saving('price_display_text')}>
            <Input {...text('price_display_text')} value={service.price_display_text||''} placeholder={t('הזן טקסט חופשי...')} className={tileControl}/>
          </FieldTile>}
        </div>
      </>},
      {name:'text',id:id('section-text'),icon:FileText,title:t('שם ותיאור'),
        summary:plainText(description)||s.name,
        children:<>
        <FieldTile label={t('שם השירות באירוע זה')} tone="client" htmlFor={id('service_name')} saving={saving('service_name')}>
          <Input {...text('service_name')} value={service.service_name||definition?.service_name||''} className={tileControl}/>
        </FieldTile>
        <div id={id('service_description')} className="rounded-lg border bg-white [&_.ql-container]:border-0 [&_.ql-toolbar]:border-x-0 [&_.ql-toolbar]:border-t-0 [&_.ql-toolbar]:p-1">
          <ReactQuill
            value={description}
            onChange={(value,delta,source)=>{
              onChange({service_description:value});
              // A paste is saved at once so it cannot be lost before blur.
              if(source==='user'&&delta?.ops?.some(op=>typeof op.insert==='string'&&op.insert.length>1))commit('service_description',value);
            }}
            onBlur={(_range,_source,editor)=>{if(editor)commit('service_description',editor.getHTML());}}
            modules={{toolbar:[['bold','italic','underline'],[{list:'ordered'},{list:'bullet'}],['clean']],clipboard:{matchVisual:false}}}
            formats={['bold','italic','underline','list','bullet','header','align','link']}
            placeholder={t('תיאור מפורט של השירות')}/>
        </div>
        {saving('service_description')&&<p role="status" className="flex items-center gap-1 text-xs text-gray-500"><Loader2 className="h-3 w-3 animate-spin"/>{t('שומר...')}</p>}
        <div className="flex flex-wrap items-center justify-between gap-x-2">
          <p className="text-xs text-gray-500">{t('השינוי כאן משפיע רק על האירוע הזה.')}</p>
          {onSaveGlobalDescription&&<Button type="button" variant="ghost" size="sm" className="h-8 gap-1 text-xs text-red-800" onClick={onSaveGlobalDescription}><Save className="h-3.5 w-3.5"/>{t('עדכן כברירת מחדל גלובלית')}</Button>}
        </div>
      </>},
      {name:'note',id:id('section-note'),icon:MessageSquareText,title:t('הערה ללקוח'),
        summary:s.note,
        children:<>
        <FieldTile label={t('הערה שתוצג בהצעת המחיר')} tone="client" htmlFor={id('client_notes')} saving={saving('client_notes')}>
          <Textarea {...text('client_notes')} value={service.client_notes||''} rows={2} className="min-h-[3.25rem] resize-y border-0 bg-transparent px-1.5 py-1 text-base md:text-sm shadow-none focus-visible:ring-0"/>
        </FieldTile>
      </>},
      isTransport(definition)&&{name:'transport',id:id('section-transport'),icon:Bus,title:t('פרטי נסיעה'),tone:'supplier',
        summary:readTransportUnits(service).flatMap(unit=>unit.pickupPoints).map(point=>[point.time,point.location].filter(Boolean).join(' ')).filter(Boolean).join(' · ')||t('ללא'),
        children:<>
        <TransportFields service={service} onChange={onChange} onSave={patch=>Object.entries(patch).forEach(([field,value])=>commit(field,value))}/>
      </>},
    ]}/>
  </div>;
}
