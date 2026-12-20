import React, {useMemo,useRef,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {base44} from '@/api/base44Client';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select,SelectContent,SelectItem,SelectTrigger,SelectValue} from '@/components/ui/select';
import {Switch} from '@/components/ui/switch';
import {Textarea} from '@/components/ui/textarea';
import {Dialog,DialogContent,DialogHeader,DialogTitle,DialogFooter} from '@/components/ui/dialog';
import {Save,Loader2,Calendar,MessageCircle,Link as LinkIcon} from 'lucide-react';
import ContactPicker from '@/components/ui/ContactPicker';
import SupplierCategorySelector from './SupplierCategorySelector';
import {supplierFormData,supplierFormPayload,supplierCategoryCatalog} from '@/lib/supplierFormData';
import {useLanguage} from '@/i18n/LanguageProvider';

// Mounted only while open, so a new session cannot inherit another supplier's form.
export default function SupplierFormDialog({open,...props}) {
  return open ? <SupplierFormDialogBody key={props.editingSupplier?.id || 'new'} {...props}/> : null;
}

function SupplierFormDialogBody({onOpenChange,editingSupplier=null,suppliers=[],onSaved,lockDismiss=false}) {
  const {t,dir}=useLanguage();
  const uiTranslate=t;
  const queryClient=useQueryClient();
  const [formData,setFormData]=useState(()=>supplierFormData(editingSupplier));
  const [contactImportFeedback,setContactImportFeedback]=useState(null);
  const [isSaving,setIsSaving]=useState(false);
  const savingRef=useRef(false);
  // Complete service inventory, separate cache key so existing board queries
  // and service ordering/filtering remain untouched.
  const {data:services=[],isLoading:catalogLoading,isError:catalogError}=useQuery({
    queryKey:['supplier-form-category-services'],
    queryFn:async()=>{
      const found=new Map();
      for(let skip=0;;skip+=100){
        const page=await base44.entities.Service.list('id',100,skip);
        if(!Array.isArray(page))throw Error('Service catalog unavailable');
        const previous=found.size;
        for(const row of page)found.set(row.id,row);
        if(page.length<100)break;
        if(found.size===previous)throw Error('Service catalog pagination did not advance');
      }
      return [...found.values()];
    },staleTime:0
  });
  const {data:settings=[],isError:boardSettingsError}=useQuery({
    queryKey:['supplier-form-board-categories'],
    queryFn:()=>base44.entities.AppSettings.filter({setting_key:'events_board_categories'}),
    staleTime:0
  });
  const selected=formData.categories.split(',').map(category=>category.trim()).filter(Boolean);
  const catalog=useMemo(()=>supplierCategoryCatalog(services,suppliers,settings,selected),[services,suppliers,settings,formData.categories]);
  const handleContactSelect=contactData=>setFormData(prev=>({
    ...prev,supplier_name:contactData.name||prev.supplier_name,
    contact_person:contactData.name||prev.contact_person,phone:contactData.phone||prev.phone,
    contact_emails:contactData.email||prev.contact_emails
  }));
  const handleSaveSupplier=async()=>{
    if(savingRef.current)return;
    if(contactImportFeedback?.kind === 'error' && !String(formData.phone||'').trim() && !String(formData.contact_emails||'').trim()){
      setContactImportFeedback({kind:'error',message:t('פרטי איש הקשר לא נקלטו. כדי למנוע יצירת ספק בלי פרטי קשר, יש להזין טלפון/מייל או לנסות ייבוא VCF לפני השמירה.')});
      return;
    }
    savingRef.current=true;
    setIsSaving(true);
    let saved;
    try{
      const payload=supplierFormPayload(formData,!editingSupplier);
      saved=editingSupplier?await base44.entities.Supplier.update(editingSupplier.id,payload):await base44.entities.Supplier.create(payload);
    }catch(error){
      console.error('Failed to save supplier:',error);
      setContactImportFeedback({kind:'error',message:t('שמירת הספק נכשלה. הפרטים לא נשמרו; אפשר לנסות שוב.')});
      savingRef.current=false;setIsSaving(false);
      return;
    }
    // Close after the supplier record is persisted. A later assignment error
    // must not let a retry create a duplicate supplier.
    setContactImportFeedback(null);
    queryClient.setQueryData(['suppliers'],current=>Array.isArray(current)
      ? (editingSupplier ? current.map(row=>row.id===saved.id?{...row,...saved}:row)
        : current.some(row=>row.id===saved.id)?current:[...current,saved])
      : current);
    onOpenChange(false);
    // Refresh existing lists without blocking the assignment callback.
    void queryClient.invalidateQueries({queryKey:['suppliers']}).catch(error=>console.error('Supplier list refresh failed',error));
    try{
      await onSaved?.(saved);
    }catch(error){
      console.error('Supplier saved; follow-up failed',error);
      alert(t('הספק נשמר, אך עדכון השיבוץ לא הושלם. ניתן לבחור את הספק הקיים.'));
    }
  };
  const guardDismiss=event=>{if(lockDismiss||savingRef.current)event.preventDefault();};
  return <Dialog open={true} onOpenChange={next=>{if(!savingRef.current)onOpenChange(next);}}>
    <DialogContent aria-describedby={undefined} dir={dir} className="max-w-lg max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-y-contain"
      onInteractOutside={guardDismiss} onPointerDownOutside={guardDismiss} onEscapeKeyDown={guardDismiss}>
      <DialogHeader><DialogTitle>{t(editingSupplier?'ערוך ספק':'הוסף ספק')}</DialogTitle></DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="flex items-center gap-2">
              <Input 
                id="s_name" 
                value={formData.supplier_name} 
                onChange={e => setFormData({...formData, supplier_name: e.target.value})}
                placeholder={t("שם הספק")}
                className="flex-1"
              />
              <ContactPicker
                onContactSelect={handleContactSelect}
                onImportStatus={setContactImportFeedback}
                className="shrink-0"
              />
            </div>
            <p className="text-xs text-gray-600">
              {t("בבחירה מהטלפון: סמן ✓ ליד איש קשר אחד ואז לחץ אישור או שיתוף.")}
            </p>
            {contactImportFeedback && (
              <p
                role={contactImportFeedback.kind === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                className={`text-sm rounded-md px-3 py-2 ${contactImportFeedback.kind === 'error' ? 'bg-red-50 text-red-800 border border-red-200' : contactImportFeedback.kind === 'success' ? 'bg-green-50 text-green-800 border border-green-200' : 'bg-slate-50 text-slate-700'}`}
              >
                {contactImportFeedback.message}
              </p>
            )}
            <div><Label htmlFor="s_contact">{t("איש קשר")}</Label><Input id="s_contact" value={formData.contact_person} onChange={e => setFormData({...formData, contact_person: e.target.value})} /></div>
            <div><Label htmlFor="s_phone">{t("טלפון")}</Label><Input id="s_phone" value={formData.phone} onChange={e => setFormData({...formData, phone: e.target.value})} /></div>
            <div><Label htmlFor="s_emails">{t("אימיילים (מופרדים בפסיק)")}</Label><Input id="s_emails" value={formData.contact_emails} onChange={e => setFormData({...formData, contact_emails: e.target.value})} /></div>
            
            <div className="border-t pt-4 mt-4">
              <div className="flex items-center gap-2 mb-4">
                <MessageCircle className="h-5 w-5 text-green-600" />
                <h3 className="font-semibold text-gray-900">{t("הגדרות WhatsApp")}</h3>
              </div>
              
              <div className="grid gap-4">
                <div className="flex items-center justify-between border p-3 rounded-md bg-green-50/50">
                  <Label htmlFor="s_wa_enabled" className="cursor-pointer flex-1">{t("הפעל התראות WhatsApp")}</Label>
                  <Switch 
                    id="s_wa_enabled" 
                    checked={formData.whatsapp_enabled} 
                    onCheckedChange={checked => setFormData({...formData, whatsapp_enabled: checked})} 
                  />
                </div>

                {formData.whatsapp_enabled && (
                  <>
                    <div>
                      <Label htmlFor="s_wa_channel">{t("ערוץ מועדף")}</Label>
                      <Select 
                        value={formData.preferred_channel} 
                        onValueChange={val => setFormData({...formData, preferred_channel: val})}
                      >
                        <SelectTrigger id="s_wa_channel">
                          <SelectValue placeholder={t("בחר ערוץ")} />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="phone">{t("טלפון ישיר")}</SelectItem>
                          <SelectItem value="group">{t("קבוצת WhatsApp")}</SelectItem>
                          <SelectItem value="both">{t("גם וגם")}</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    <div>
                      <Label htmlFor="s_wa_group">{t("קישור לקבוצת WhatsApp")}</Label>
                      <div className="relative">
                        <LinkIcon className="absolute right-3 top-3 h-4 w-4 text-gray-400" />
                        <Input 
                          id="s_wa_group" 
                          value={formData.whatsapp_group_url} 
                          onChange={e => setFormData({...formData, whatsapp_group_url: e.target.value})} 
                          placeholder="https://chat.whatsapp.com/..."
                          className="pr-10 dir-ltr text-left"
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div className="mt-4"><Label htmlFor="s_services">{t("שירותים (מופרדים בפסיק)")}</Label><Textarea id="s_services" value={formData.services_provided} onChange={e => setFormData({...formData, services_provided: e.target.value})} /></div>
            <SupplierCategorySelector
              catalog={catalog}
              loading={catalogLoading}
              failed={catalogError}
              boardSettingsError={boardSettingsError}
              selectedCategories={formData.categories.split(',').map(category => category.trim()).filter(Boolean)}
              onChange={(categories) => setFormData({ ...formData, categories: categories.join(', ') })}
            />

            <div className="border-t pt-4 mt-4">
              <div className="flex items-center gap-2 mb-4">
                <Calendar className="h-5 w-5 text-blue-600" />
                <h3 className="font-semibold text-gray-900">Google Calendar</h3>
              </div>
              <div>
                <Label htmlFor="s_gcal_id">{t("מזהה יומן Google (Calendar ID)")}</Label>
                <Input 
                  id="s_gcal_id" 
                  value={formData.google_calendar_id || ''} 
                  onChange={e => setFormData({...formData, google_calendar_id: e.target.value})} 
                  placeholder={uiTranslate("example@gmail.com או Calendar ID")}
                  className="dir-ltr text-left"
                />
                <p className="text-xs text-gray-500 mt-1">{t("מזהה יומן Google לסנכרון אירועים")}</p>
              </div>
            </div>
          </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={()=>onOpenChange(false)} disabled={isSaving}>{t('ביטול')}</Button>
        <Button type="button" onClick={handleSaveSupplier} disabled={isSaving}>
          {isSaving?<Loader2 className="animate-spin h-4 w-4 ml-2"/>:<Save className="h-4 w-4 ml-2"/>}{t('שמור')}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
