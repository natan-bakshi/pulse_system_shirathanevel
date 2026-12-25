import { newAssignmentRecipients, verifyAndRefreshAssignment } from '@/lib/assignmentWhatsAppGuarantee';
import {withLegacySupplierReplyRevisions} from '../../../base44/shared/legacySupplierReplyRevisions.ts';
import React, { useState, useMemo, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { base44 } from '@/api/base44Client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Loader2, Save, X, Plus, Search } from 'lucide-react';
import ContactPicker from '@/components/ui/ContactPicker';
import { prioritizeSuppliers } from '@/lib/supplierPrioritization';
import AssignmentServiceFields from '@/components/services/AssignmentServiceFields';
import SupplierArrivalTimeChangeDialog from '@/components/event-details/SupplierArrivalTimeChangeDialog';
import {arrivalChangeForSuppliers,changedArrivalFields} from '@/lib/serviceArrival';
import {useLanguage} from '@/i18n/LanguageProvider';

export default function SupplierAssignmentDialog({
  isOpen,
  onClose,
  eventServiceData,
  eventName,
  serviceName,
  allServices,
  suppliers,
  eventTime = '',
  eventLocation = '',
  onSaved
}) {
  const {t: uiTranslate}=useLanguage();
  const queryClient = useQueryClient();
  const [isSaving, setIsSaving] = useState(false);
  const savingAssignmentRef = React.useRef(false);
  const [supplierSearchInDialog, setSupplierSearchInDialog] = useState('');
  const [showNewSupplierDialog, setShowNewSupplierDialog] = useState(false);
  const [isSavingNewSupplier, setIsSavingNewSupplier] = useState(false);
  const [newSupplier, setNewSupplier] = useState({
    supplier_name: '',
    contact_person: '',
    phone: '',
    contact_emails: ['']
  });

  const [editingService, setEditingService] = useState(null);
  const [arrivalChange, setArrivalChange] = useState(null);

  // Initialize editing state when dialog opens
  React.useEffect(() => {
    if (isOpen && eventServiceData) {
      const service = allServices.find(s => s.id === eventServiceData.service_id);

      let supplierIds = [];
      let supplierStatuses = {};
      let supplierNotes = {};

      try {
        supplierIds = JSON.parse(eventServiceData.supplier_ids || '[]');
        supplierStatuses = JSON.parse(eventServiceData.supplier_statuses || '{}');
        supplierNotes = JSON.parse(eventServiceData.supplier_notes || '{}');
      } catch (e) {
        console.error('Error parsing supplier data:', e);
      }

      setEditingService({
        eventServiceId: eventServiceData.id,
        eventName,
        serviceName: serviceName || service?.service_name || 'שירות לא ידוע',
        supplierIds,
        supplierStatuses,
        supplierNotes,
        serviceNotes: eventServiceData.client_notes || '',
        serviceCategory: service?.category || '',
        arrivalTime: eventServiceData.supplier_arrival_time || '',
        location: eventServiceData.supplier_location || '',
        defaultLocation: service?.default_supplier_location || '',
        minSuppliers: (eventServiceData.min_suppliers !== undefined && eventServiceData.min_suppliers !== null)
          ? eventServiceData.min_suppliers
          : (service?.default_min_suppliers || 0)
      });
    }
  }, [isOpen, eventServiceData, eventName, serviceName, allServices]);

  const handleSaveService = useCallback(async () => {
    // A rapid second tap must not start a second assignment save / WhatsApp verification.
    if (!editingService || savingAssignmentRef.current) return;
    savingAssignmentRef.current = true;
    setIsSaving(true);
    try {
      const added=newAssignmentRecipients(eventServiceData.supplier_ids,editingService.supplierIds,
        eventServiceData.supplier_statuses,editingService.supplierStatuses);
      const arrival=changedArrivalFields(eventServiceData,editingService);
      await base44.entities.EventService.update(editingService.eventServiceId,
        withLegacySupplierReplyRevisions(eventServiceData,{
          ...arrival,
          supplier_ids: JSON.stringify(editingService.supplierIds),
          supplier_statuses: JSON.stringify(editingService.supplierStatuses),
          supplier_notes: JSON.stringify(editingService.supplierNotes),
          client_notes: editingService.serviceNotes,
          min_suppliers: parseInt(editingService.minSuppliers) || 0
        }));
      await verifyAndRefreshAssignment(editingService.eventServiceId,added,eventServiceData.event_id);
      queryClient.invalidateQueries({ queryKey: ['eventServices'] });
      
      const change=arrivalChangeForSuppliers(eventServiceData,{...arrival,supplier_ids:editingService.supplierIds},editingService.serviceName);
      if (change) { setArrivalChange(change); return; }
      if (onSaved) onSaved();
      onClose();
    } catch (error) {
      console.error('Failed to save service:', error);
      alert(uiTranslate("שגיאה בשמירת השירות"));
    } finally {
      savingAssignmentRef.current = false;
      setIsSaving(false);
    }
  }, [editingService, eventServiceData, queryClient, onSaved, onClose]);

  // Parse declined suppliers from eventServiceData
  const declinedSuppliers = React.useMemo(() => {
    try {
      return JSON.parse(eventServiceData?.declined_suppliers || '[]');
    } catch (e) { return []; }
  }, [eventServiceData]);

  const handleToggleSupplier = useCallback((supplierId) => {
    // Check if supplier previously declined - show warning
    const declineRecord = declinedSuppliers.find(d => d.supplier_id === supplierId);
    const isAdding = !editingService?.supplierIds?.includes(supplierId);
    
    if (isAdding && declineRecord) {
      const supplier = suppliers.find(s => s.id === supplierId);
      const dateStr = declineRecord.declined_date ? ' בתאריך ' + new Date(declineRecord.declined_date).toLocaleDateString('he-IL') : '';
      if (!window.confirm(`⚠️ שים לב: הספק "${supplier?.supplier_name || ''}" דחה שירות זה בעבר${dateStr}.\n\nלשבץ בכל זאת?`)) {
        return;
      }
    }

    setEditingService(prev => {
      if (!prev) return prev;

      const newSupplierIds = prev.supplierIds.includes(supplierId)
        ? prev.supplierIds.filter(id => id !== supplierId)
        : [...prev.supplierIds, supplierId];

      const newStatuses = { ...prev.supplierStatuses };
      const newNotes = { ...prev.supplierNotes };

      if (!prev.supplierIds.includes(supplierId)) {
        newStatuses[supplierId] = 'pending';
      } else {
        delete newStatuses[supplierId];
        delete newNotes[supplierId];
      }

      return {
        ...prev,
        supplierIds: newSupplierIds,
        supplierStatuses: newStatuses,
        supplierNotes: newNotes
      };
    });
    setSupplierSearchInDialog('');
  }, [declinedSuppliers, editingService, suppliers]);

  const handleCreateSupplier = useCallback(async () => {
    setIsSavingNewSupplier(true);
    try {
      const supplierData = {
        supplier_name: newSupplier.supplier_name,
        contact_person: newSupplier.contact_person,
        phone: newSupplier.phone,
        contact_emails: newSupplier.contact_emails.filter(email => email.trim() !== ''),
        is_active: true
      };

      const createdSupplier = await base44.entities.Supplier.create(supplierData);

      setNewSupplier({
        supplier_name: '',
        contact_person: '',
        phone: '',
        contact_emails: ['']
      });
      setShowNewSupplierDialog(false);
      queryClient.invalidateQueries({ queryKey: ['suppliers'] });

      if (editingService) {
        setEditingService(prev => ({
          ...prev,
          supplierIds: [...prev.supplierIds, createdSupplier.id],
          supplierStatuses: { ...prev.supplierStatuses, [createdSupplier.id]: 'pending' }
        }));
      }

      alert(uiTranslate("הספק נוצר בהצלחה"));
    } catch (error) {
      console.error("Failed to create supplier:", error);
      alert(uiTranslate("שגיאה ביצירת הספק"));
    } finally {
      setIsSavingNewSupplier(false);
    }
  }, [newSupplier, queryClient, editingService]);

  const filteredSuppliersInDialog = useMemo(() => {
    return prioritizeSuppliers(suppliers, {
      serviceCategory: editingService?.serviceCategory,
      searchTerm: supplierSearchInDialog
    });
  }, [suppliers, supplierSearchInDialog, editingService?.serviceCategory]);

  if (!editingService) return null;

  // The save already succeeded; only the message to the suppliers is open.
  if (arrivalChange) {
    const finish = () => { setArrivalChange(null); onSaved?.(); onClose(); };
    return <SupplierArrivalTimeChangeDialog open={true} {...arrivalChange} onOpenChange={open => { if (!open) finish(); }} onResolved={finish} />;
  }

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onClose}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{uiTranslate("ניהול שיבוץ ספקים")}</DialogTitle></DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-2 bg-gray-50 p-3 rounded-lg">
              <div className="text-sm text-gray-700"><span className="font-semibold">{uiTranslate("אירוע:")}</span> {editingService.eventName}</div>
              <div className="text-sm text-gray-700"><span className="font-semibold">{uiTranslate("שירות:")}</span> {editingService.serviceName}</div>
            </div>
            
            <AssignmentServiceFields value={editingService} onChange={patch => setEditingService(p => ({ ...p, ...patch }))} eventTime={eventTime} eventLocation={eventLocation} />
            
            <div className="border-t pt-4">
              <Label className="font-semibold mb-3 block">{uiTranslate("שיבוץ ספקים")}</Label>
              
              <div className="flex gap-2 mb-3">
                <div className="relative flex-1">
                  <Search className="absolute right-3 top-2.5 h-4 w-4 text-gray-400" />
                  <Input 
                    placeholder={uiTranslate("חיפוש ספקים...")} 
                    value={supplierSearchInDialog} 
                    onChange={(e) => setSupplierSearchInDialog(e.target.value)}
                    className="pr-9 h-9"
                  />
                </div>
                <Button size="icon" className="h-9 w-9" onClick={() => setShowNewSupplierDialog(true)} title={uiTranslate("צור ספק חדש")}>
                  <Plus className="h-4 w-4" />
                </Button>
              </div>

              <div className="space-y-4 max-h-[400px] overflow-y-auto pr-1">
                {/* Assigned Suppliers */}
                {suppliers.filter(s => editingService.supplierIds.includes(s.id)).length > 0 && (
                  <div className="space-y-2">
                    <Label className="text-xs text-gray-500 font-medium">{uiTranslate("ספקים משובצים")}</Label>
                    {suppliers.filter(s => editingService.supplierIds.includes(s.id)).map(s => {
                      const hasDeclined = declinedSuppliers.some(d => d.supplier_id === s.id);
                      return (
                      <div key={s.id} className="space-y-1">
                        <div className="p-2 rounded-lg border bg-green-50 border-green-200 flex items-center justify-between group">
                          <div className="text-sm font-medium text-green-900 flex items-center gap-1.5">
                            {s.supplier_name}
                            {hasDeclined && <span className="text-[10px] text-red-500 bg-white/70 px-1.5 py-0.5 rounded font-medium">{uiTranslate("דחה בעבר")}</span>}
                          </div>
                          <button onClick={() => handleToggleSupplier(s.id)} className="p-1 hover:bg-red-100 text-red-500 rounded-full transition-colors" title={uiTranslate("הסר שיבוץ")}>
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                        <Input
                          placeholder={uiTranslate("הערה לספק...")}
                          value={editingService.supplierNotes[s.id] || ''}
                          onChange={(e) => setEditingService(p => ({ ...p, supplierNotes: { ...p.supplierNotes, [s.id]: e.target.value } }))}
                          className="text-xs h-7"
                        />
                      </div>
                    );})}
                  </div>
                )}

                {/* Available Suppliers */}
                <div className="space-y-2">
                  <Label className="text-xs text-gray-500 font-medium">{uiTranslate("ספקים זמינים")}</Label>
                  {filteredSuppliersInDialog.filter(s => !editingService.supplierIds.includes(s.id)).length === 0 ? (
                    <div className="text-sm text-gray-400 italic text-center py-4 border border-dashed rounded-lg">{uiTranslate("לא נמצאו ספקים")}</div>
                  ) : (
                    filteredSuppliersInDialog.filter(s => !editingService.supplierIds.includes(s.id)).map(s => {
                      const hasDeclined = declinedSuppliers.some(d => d.supplier_id === s.id);
                      return (
                        <div key={s.id} className={`p-2 rounded-lg border flex items-center gap-3 hover:bg-gray-50 transition-colors ${hasDeclined ? 'bg-red-50/50 border-red-200' : 'bg-white'}`}>
                          <Checkbox id={`sup-${s.id}`} checked={false} onCheckedChange={() => handleToggleSupplier(s.id)} />
                          <Label htmlFor={`sup-${s.id}`} className="text-sm cursor-pointer flex-1 py-1 flex items-center gap-1.5">
                            {s.supplier_name}
                            {hasDeclined && (
                              <span className="text-[10px] text-red-500 bg-red-50 px-1.5 py-0.5 rounded font-medium">{uiTranslate("דחה בעבר")}</span>
                            )}
                          </Label>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={onClose}>{uiTranslate("ביטול")}</Button>
            <Button onClick={handleSaveService} disabled={isSaving} className="bg-red-800 hover:bg-red-700">
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4 ml-2" />}
              {uiTranslate("שמור שינויים")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* New Supplier Dialog */}
      <Dialog open={showNewSupplierDialog} onOpenChange={setShowNewSupplierDialog}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>{uiTranslate("יצירת ספק חדש")}</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <Label>{uiTranslate("שם הספק")}</Label>
                <Input value={newSupplier.supplier_name} onChange={(e) => setNewSupplier(prev => ({ ...prev, supplier_name: e.target.value }))} placeholder={uiTranslate("שם הספק")} />
              </div>
              <ContactPicker onContactSelect={(contactData) => { 
                setNewSupplier(prev => ({ 
                  ...prev, 
                  supplier_name: contactData.name || prev.supplier_name, 
                  contact_person: contactData.name || prev.contact_person, 
                  phone: contactData.phone || prev.phone, 
                  contact_emails: contactData.email ? [contactData.email] : prev.contact_emails 
                })); 
              }} className="mb-1" />
            </div>
            <div>
              <Label>{uiTranslate("איש קשר")}</Label>
              <Input value={newSupplier.contact_person} onChange={(e) => setNewSupplier(prev => ({ ...prev, contact_person: e.target.value }))} placeholder={uiTranslate("שם איש הקשר")} />
            </div>
            <div>
              <Label>{uiTranslate("טלפון")}</Label>
              <Input value={newSupplier.phone} onChange={(e) => setNewSupplier(prev => ({ ...prev, phone: e.target.value }))} placeholder={uiTranslate("מספר טלפון")} />
            </div>
            <div>
              <Label>{uiTranslate("אימייל")}</Label>
              <Input type="email" value={newSupplier.contact_emails[0]} onChange={(e) => setNewSupplier(prev => ({ ...prev, contact_emails: [e.target.value] }))} placeholder={uiTranslate("כתובת אימייל")} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowNewSupplierDialog(false)} disabled={isSavingNewSupplier}>{uiTranslate("ביטול")}</Button>
            <Button onClick={handleCreateSupplier} disabled={isSavingNewSupplier} className="bg-red-800 hover:bg-red-700">
              {isSavingNewSupplier ? (<><Loader2 className="h-4 w-4 ml-2 animate-spin" />{uiTranslate("שומר...")}</>) : (uiTranslate("צור ספק"))}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
