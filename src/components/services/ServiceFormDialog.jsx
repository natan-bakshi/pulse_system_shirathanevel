import React, {useEffect,useMemo,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {base44} from '@/api/base44Client';
import {refreshEventStatus} from '@/lib/eventStatus';
import {persistCatalogEnglish} from '@/lib/catalogEnglish';
import CatalogEnglishFields from '@/components/services/CatalogEnglishFields';
import SupplierCategorySelector from '@/components/suppliers/SupplierCategorySelector';
import {supplierCategoryCatalog} from '@/lib/supplierFormData';
import {readCategoryInventory} from '@/lib/categoryDetailsCatalog';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Textarea} from '@/components/ui/textarea';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogFooter} from '@/components/ui/dialog';
import {FieldTile,LocationTile,numberControl,tileControl} from '@/components/services/ServiceFields';
import {Loader2} from 'lucide-react';
import ReactQuill from 'react-quill';
import 'react-quill/dist/quill.snow.css';
import {useLanguage} from '@/i18n/LanguageProvider';

// The service-management editor is the single form for creation and edit.
// Mount only when open so independent sessions never share draft data.
export default function ServiceFormDialog({open,...props}) {
  return open ? <ServiceFormDialogBody key={props.editingService?.id || 'new'} {...props}/> : null;
}
function ServiceFormDialogBody({editingService=null,services=[],onOpenChange,onSaved,onCatalogSaved}) {
  const {t,dir}=useLanguage();
  const uiTranslate=t;
  const queryClient=useQueryClient();
  const [formData,setFormData]=useState(()=>({
    service_name: editingService?.service_name || '',
    service_description: editingService?.service_description || '',
    base_price: editingService?.base_price ?? '',
    category: editingService?.category || '',
    default_includes_vat: editingService?.default_includes_vat || false,
    default_min_suppliers: editingService?.default_min_suppliers || 0,
    default_supplier_location: editingService?.default_supplier_location || '',
    admin_notes: editingService?.admin_notes || ''
  }));
  const [isSaving,setIsSaving]=useState(false);
  const savingRef=useRef(false);
  const savedRecordRef=useRef(editingService);
  const didPersistRef=useRef(false);
  const needsStatusRefresh=useRef(false);
  const [englishValues,setEnglishValues]=useState({});
  const [englishTouched,setEnglishTouched]=useState([]);
  const [englishRecord,setEnglishRecord]=useState(null);
  const [englishLoading,setEnglishLoading]=useState(!!editingService);
  const [englishError,setEnglishError]=useState('');
  const [saveError,setSaveError]=useState('');
  // Share the supplier editor's full-catalog/board queries. Use the catalog
  // already supplied by this screen immediately; refresh in the background.
  const {data:categoryServices,isLoading:catalogLoading,isError:catalogError}=useQuery({
    queryKey:['supplier-form-category-services'],
    queryFn:()=>readCategoryInventory(base44.entities.Service,['id','service_name','category']),
    staleTime:0
  });
  const {data:boardSettings,isLoading:boardSettingsLoading,isError:boardSettingsError}=useQuery({
    queryKey:['supplier-form-board-categories'],
    queryFn:()=>base44.entities.AppSettings.filter({setting_key:'events_board_categories'}),
    staleTime:0
  });
  const {data:supplierCategories,isError:supplierCategoriesError}=useQuery({
    queryKey:['suppliers','category-inventory'],
    // Only the category field and ID, never contact details.
    queryFn:()=>readCategoryInventory(base44.entities.Supplier,['id','categories']),
    staleTime:0
  });
  const serviceCategoryCatalog=useMemo(()=>supplierCategoryCatalog(
    categoryServices ?? services,
    supplierCategories ?? [],
    boardSettings ?? [],
    formData.category?[formData.category]:[]
  ),[categoryServices,services,supplierCategories,boardSettings,formData.category]);

  useEffect(()=>{
    if(!editingService?.id)return;
    let cancelled=false;
    (async()=>{
      try{
        const rows=await base44.entities.ContentTranslation.filter({source_entity:'Service',source_id:editingService.id,locale:'en'});
        if(cancelled)return;
        if(rows.length>1)throw Error('Duplicate English records require review');
        const row=rows[0]||null;
        setEnglishRecord(row);
        setEnglishValues(Object.fromEntries(Object.entries(row?.fields||{}).map(([key,pair])=>[key,pair.value||''])));
      }catch(error){if(!cancelled)setEnglishError(error.message||'Could not load English fields');}
      finally{if(!cancelled)setEnglishLoading(false);}
    })();
    return ()=>{cancelled=true;};
  },[editingService?.id]);

  const changeEnglish=(key,value)=>{
    setEnglishValues(v=>({...v,[key]:value}));
    setEnglishTouched(old=>old.includes(key)?old:[...old,key]);
  };
  const cacheSavedService=record=>{
    const updateCatalog=current=>{
      if(!Array.isArray(current))return current;
      return current.some(row=>row.id===record.id)
        ? current.map(row=>row.id===record.id?{...row,...record}:row)
        : [...current,record];
    };
    queryClient.setQueryData(['services'],updateCatalog);
    queryClient.setQueryData(['supplier-form-category-services'],current=>{
      if(!Array.isArray(current))return current;
      const details={id:record.id,service_name:record.service_name,category:record.category};
      return current.some(row=>row.id===record.id)
        ?current.map(row=>row.id===record.id?details:row)
        :[...current,details];
    });
  };
  const handleSave=async()=>{
    if(savingRef.current||!formData.service_name.trim()||englishLoading&&englishTouched.length)return;
    savingRef.current=true;
    setIsSaving(true);setSaveError('');setEnglishError('');
    let record;
    try{
      const dataToSave={...formData,service_name:formData.service_name.trim(),default_supplier_location:formData.default_supplier_location.trim(),base_price:parseFloat(formData.base_price)||0};
      if(savedRecordRef.current?.id){
        const previous=savedRecordRef.current;
        const result=await base44.entities.Service.update(previous.id,dataToSave);
        record={...previous,...dataToSave,...result,id:previous.id};
        savedRecordRef.current=record;
        didPersistRef.current=true;
        cacheSavedService(record);
        onCatalogSaved?.(record);
        if(editingService&&dataToSave.default_min_suppliers!==previous.default_min_suppliers)needsStatusRefresh.current=true;
        if(needsStatusRefresh.current){
          await refreshEventStatus(undefined,{serviceId:previous.id});
          needsStatusRefresh.current=false;
        }
      }else{
        const maxOrder=services.reduce((max,service)=>Math.max(max,service.default_order_index||0),-1);
        const payload={...dataToSave,default_order_index:maxOrder+1,is_active:true};
        const result=await base44.entities.Service.create(payload);
        if(!result?.id)throw Error('Service create returned no ID');
        record={...payload,...result};
        // If English persistence fails, retry updates this same service.
        savedRecordRef.current=record;
        didPersistRef.current=true;
        cacheSavedService(record);
        onCatalogSaved?.(record);
      }
      if(englishTouched.length){
        await persistCatalogEnglish(base44,{entity:'Service',id:record.id,source:dataToSave,
          values:englishValues,changed:englishTouched,loadedRecord:englishRecord});
      }
    }catch(error){
      console.error('Failed to save service:',error);
      setSaveError(didPersistRef.current
        ? t('השירות נשמר במאגר, אך השמירה לא הושלמה. אפשר לנסות שוב ללא יצירת כפילות.')
        : t(editingService?'שגיאה בשמירת השירות':'שגיאה ביצירת השירות'));
      if(englishTouched.length)setEnglishError(t('נדרש לבדוק את שמירת הגרסה האנגלית: ')+(error.message||''));
      savingRef.current=false;setIsSaving(false);return;
    }
    try{
      await onSaved?.(record);
    }catch(error){
      console.error('Service saved; follow-up failed:',error);
      alert(t('השירות נשמר במאגר, אך לא צורף. ניתן לבחור אותו מתוך השירותים הקיימים.'));
    }finally{
      onOpenChange(false);
      void queryClient.invalidateQueries({queryKey:['services']}).catch(error=>console.error('Catalog refresh failed',error));
    }
  };
  const guardDismiss=event=>{if(savingRef.current)event.preventDefault();};
  return <Dialog open={true} onOpenChange={next=>{if(!savingRef.current)onOpenChange(next);}}>
    <DialogContent aria-describedby={undefined} dir={dir} className="max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-y-contain"
      onInteractOutside={guardDismiss} onPointerDownOutside={guardDismiss} onEscapeKeyDown={guardDismiss}>
      <DialogHeader><DialogTitle>{t(editingService?'עריכת שירות':'שירות חדש')}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-4">
            <div>
              <Label>{t("שם השירות")}</Label>
              <Input 
                placeholder={t("שם השירות")} 
                value={formData.service_name} 
                onChange={e => setFormData({ ...formData, service_name: e.target.value })} 
              />
            </div>
            <div>
              <Label>{t("תיאור השירות")}</Label>
              <ReactQuill
                value={formData.service_description}
                onChange={(value) => setFormData({ ...formData, service_description: value })}
                modules={{
                  toolbar: [
                    ['bold', 'italic', 'underline'],
                    [{ 'list': 'ordered'}, { 'list': 'bullet' }],
                    ['clean']
                  ],
                  clipboard: { matchVisual: false },
                }}
                formats={['bold', 'italic', 'underline', 'list', 'bullet', 'header', 'align', 'link']}
                placeholder={t("תיאור מפורט של השירות")}
              />
            </div>
            <CatalogEnglishFields loading={englishLoading}
              fields={[["service_name","English service name"],["service_description","English description"]]}
              source={formData} existing={englishRecord?.fields}
              values={englishValues} touched={englishTouched} onChange={changeEnglish}/>
            {englishError&&<p role="alert" className="text-sm text-red-700">{englishError}</p>}
            <div className="grid grid-cols-3 gap-1.5">
              <FieldTile label={t("מחיר בסיס")} htmlFor="service-base-price">
                <Input id="service-base-price" type="number" inputMode="decimal" placeholder={t("מחיר בסיס")} value={formData.base_price}
                  onChange={e => setFormData({ ...formData, base_price: e.target.value })} className={numberControl} />
              </FieldTile>
              <FieldTile label={t("כולל מע\"מ")} htmlFor="default_includes_vat">
                <div className="flex h-8 items-center gap-1.5 px-1.5">
                  <Switch dir="ltr" id="default_includes_vat" checked={formData.default_includes_vat}
                    onCheckedChange={checked => setFormData({ ...formData, default_includes_vat: checked })} />
                  <span className="hidden truncate text-xs text-gray-700 sm:block">{formData.default_includes_vat ? t("כולל") : t("לא כולל")}</span>
                </div>
              </FieldTile>
              <FieldTile label={t("שיבוצים")} htmlFor="service-min-suppliers" tone="supplier"
                help={t("מספר הספקים המינימלי שצריך לשבץ לשירות זה כדי שהאירוע ייחשב \"תפור\" (ברירת מחדל)")}>
                <Select value={String(formData.default_min_suppliers || 0)}
                  onValueChange={value => setFormData({ ...formData, default_min_suppliers: parseInt(value) })}>
                  <SelectTrigger id="service-min-suppliers" className={tileControl}><SelectValue placeholder="0" /></SelectTrigger>
                  <SelectContent>
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(num => <SelectItem key={num} value={String(num)}>{String(num)}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FieldTile>
            </div>
            <LocationTile id="service-default-location" label={t("מיקום התייצבות ברירת מחדל")} value={formData.default_supplier_location}
              placeholder={t("ריק = מיקום האירוע")} onChange={value => setFormData({ ...formData, default_supplier_location: value })}
              help={t("ייכנס אוטומטית לשירות בכל אירוע שאליו הוא יתווסף מעכשיו. אפשר לשנות אותו בכל אירוע בנפרד.")} />
            <SupplierCategorySelector
              label={uiTranslate("קטגוריה")}
              multiple={false}
              catalog={serviceCategoryCatalog}
              loading={catalogLoading}
              failed={catalogError}
              boardSettingsLoading={boardSettingsLoading}
              boardSettingsError={boardSettingsError}
              supplierCategoriesError={supplierCategoriesError}
              selectedCategories={formData.category ? [formData.category] : []}
              onChange={categories=>setFormData(prev=>({...prev,category:categories[0]||''}))}
            />
            <div>
              <Label>{t("הערות מנהל (פנימי)")}</Label>
              <Textarea 
                placeholder={t("הערות פנימיות למנהל (לא יוצג ללקוחות)")} 
                value={formData.admin_notes} 
                onChange={e => setFormData({ ...formData, admin_notes: e.target.value })} 
                rows={2}
              />
            </div>
          </div>
      {saveError&&<p role="alert" className="text-sm text-red-700">{saveError}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={()=>onOpenChange(false)} disabled={isSaving}>{t('ביטול')}</Button>
        <Button type="button" onClick={handleSave} disabled={isSaving||!formData.service_name.trim()||englishLoading&&englishTouched.length>0}>
          {isSaving?<Loader2 className="animate-spin h-4 w-4 ml-2"/>:t('שמור')}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
