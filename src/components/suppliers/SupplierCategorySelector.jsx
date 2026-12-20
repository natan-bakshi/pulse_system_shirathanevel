import React, {useState} from 'react';
import { Check, ChevronDown, Info, Plus, Table2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useLanguage } from '@/i18n/LanguageProvider';

function CategoryServices({entry, loading, failed}) {
  const {t}=useLanguage();
  return <div className="rounded-md border bg-muted/50 px-3 py-2 text-xs space-y-1" role="region" aria-label={t('שירותים בקטגוריה')}>
    <p className="font-medium">{t('שירותים בקטגוריה')}</p>
    {loading ? <p>{t('טוען שירותים...')}</p> : failed ? <p>{t('לא ניתן לטעון שירותים')}</p> :
      entry.services.length ? <ul className="list-disc ps-4 space-y-1">{entry.services.map(name=><li key={name}>{name}</li>)}</ul> :
        <p className="text-muted-foreground">{t('אין שירותים בקטגוריה זו')}</p>}
  </div>;
}

export default function SupplierCategorySelector({catalog, selectedCategories, onChange, loading, failed, boardSettingsError, boardSettingsLoading=false, supplierCategoriesError=false, multiple=true, label}) {
  const {t}=useLanguage();
  const [open,setOpen]=useState(false);
  const [expanded,setExpanded]=useState(null);
  const [selectedInfo,setSelectedInfo]=useState(null);
  const [newCategory,setNewCategory]=useState('');
  const normalized=[...new Set(selectedCategories.map(item=>item.trim()).filter(Boolean))];
  const selected=multiple?normalized:normalized.slice(0,1);
  const available=catalog.filter(entry=>!selected.includes(entry.name));
  const add=name=>{
    const clean=name.trim();
    if(clean&&!selected.includes(clean)){
      onChange(multiple?[...selected,clean]:[clean]);
      if(!multiple)setSelectedInfo(null);
    }
    setNewCategory('');
    setOpen(false);
    setExpanded(null);
  };
  return <div className="space-y-2">
    <Label>{label??t("קטגוריות שיבוץ")}</Label>
    {boardSettingsLoading&&<p className="text-xs text-muted-foreground" role="status">{t('טוען את סימון לוח האירועים...')}</p>}
    {supplierCategoriesError&&<p className="text-xs text-amber-700" role="status">{t('לא ניתן לטעון את כל קטגוריות הספקים')}</p>}
    {boardSettingsError&&<p className="text-xs text-amber-700" role="status">{t('לא ניתן לטעון את סימון לוח האירועים')}</p>}
    {/* Inline disclosure stays inside the modal's focus and scroll boundary. */}
    <Button type="button" variant="outline" className="w-full justify-between font-normal"
      aria-expanded={open} onClick={()=>{setOpen(!open);setExpanded(null);}}>
      {t('בחר קטגוריה קיימת')}<ChevronDown className={`h-4 w-4 opacity-60 transition-transform ${open?'rotate-180':''}`}/>
    </Button>
    {open&&<div className="rounded-md border bg-background p-2 max-h-64 overflow-y-auto overscroll-y-contain touch-pan-y">
        <div className="space-y-1">
          {available.map(entry=><div key={entry.name} className="space-y-1">
            <div className={`flex items-center gap-1 rounded-md ${entry.onBoard?'bg-blue-50 border border-blue-100':'hover:bg-muted'}`}>
              <button type="button" onClick={()=>add(entry.name)} className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-start p-2 text-sm">
                {entry.name}{entry.onBoard&&<Badge variant="outline" className="gap-1 border-blue-200 text-blue-700 bg-blue-50"><Table2 className="h-3 w-3"/>{t('בלוח אירועים')}</Badge>}
              </button>
              <Button type="button" variant="ghost" size="icon" className="h-8 w-8 shrink-0" aria-label={t('שירותים בקטגוריה')+' '+entry.name}
                aria-expanded={expanded===entry.name} onClick={()=>setExpanded(expanded===entry.name?null:entry.name)}>
                <Info className="h-4 w-4"/>
              </Button>
            </div>
            {expanded===entry.name&&<CategoryServices entry={entry} loading={loading} failed={failed}/>}
          </div>)}
          {!available.length&&<p className="p-2 text-sm text-muted-foreground">{loading?t('טוען שירותים...'):t('אין קטגוריות נוספות')}</p>}
        </div>
    </div>}
    <div className="flex gap-2">
      <Input value={newCategory} onChange={e=>setNewCategory(e.target.value)} placeholder={t('או הקלד קטגוריה חדשה')} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();add(newCategory);}}}/>
      <Button type="button" variant="outline" onClick={()=>add(newCategory)} disabled={!newCategory.trim()} aria-label={t('הוסף קטגוריה')}><Plus className="h-4 w-4"/></Button>
    </div>
    <div className="flex flex-wrap gap-2">
      {selected.map(name=>{
        const entry=catalog.find(item=>item.name===name)||{name,onBoard:false,services:[]};
        return <Badge key={name} variant="secondary" className={`gap-1 ${entry.onBoard?'bg-blue-50 text-blue-800 border-blue-200':''}`}>
          <Check className="h-3 w-3"/>
          <button type="button" className="inline-flex items-center gap-1 hover:underline" aria-expanded={selectedInfo===name}
            onClick={()=>setSelectedInfo(selectedInfo===name?null:name)} aria-label={t('שירותים בקטגוריה')+' '+name}>
            {entry.onBoard&&<Table2 className="h-3 w-3"/>}{name}{entry.onBoard&&!multiple&&<span className="text-[10px] text-blue-700">{t('בלוח אירועים')}</span>}<Info className="h-3 w-3"/>
          </button>
          <button type="button" onClick={()=>{onChange(selected.filter(item=>item!==name));if(selectedInfo===name)setSelectedInfo(null);}} aria-label={t('הסר קטגוריה')+' '+name} className="p-1 hover:text-red-600"><X className="h-3 w-3"/></button>
        </Badge>;
      })}
    </div>
    {selectedInfo&&selected.includes(selectedInfo)&&<CategoryServices entry={catalog.find(item=>item.name===selectedInfo)||{name:selectedInfo,services:[]}} loading={loading} failed={failed}/>}
  </div>;
}
