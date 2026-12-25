import { refreshEventStatus } from '@/lib/eventStatus';
import {withLegacySupplierReplyRevisions} from '../../../base44/shared/legacySupplierReplyRevisions.ts';
import { newAssignmentRecipients, verifyAssignmentWhatsApp, showAssignmentWhatsAppWarning, verifyAndRefreshAssignment } from '@/lib/assignmentWhatsAppGuarantee';
import React, { useState } from 'react';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Edit, Plus, Trash2, Save, Loader2, GripVertical, X, ChevronDown, ChevronUp, Search, Package as PackageIcon, LogOut, ArrowLeftRight } from 'lucide-react';
import { DragDropContext, Droppable, Draggable } from "@hello-pangea/dnd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import ServiceFormDialog from '@/components/services/ServiceFormDialog';
import SupplierFormDialog from '@/components/suppliers/SupplierFormDialog';
import SupplierContactCard from '@/components/suppliers/SupplierContactCard';
import { base44 } from '@/api/base44Client';
import { useQueryClient } from '@tanstack/react-query';
import EventServiceEditor, { ServiceEditMenu, ServiceFacts } from '@/components/services/EventServiceEditor';
import { defaultServiceLocation } from '@/lib/serviceArrival';
import { format } from 'date-fns';
import { getCurrencySymbol, getEffectiveCurrency, convertCurrency } from '../utils/currencyUtils';
import { prioritizeSuppliers } from '@/lib/supplierPrioritization';
import { useOrganizerConfig } from '@/hooks/useOrganizerConfig';
import { getField } from '@/lib/eventFields';
import SectionTitleEditor from '@/components/events/SectionTitleEditor';
import {useLanguage} from '@/i18n/LanguageProvider';

function SupplierNoteInput({ serviceId, supplierId, initialNote, handleUpdateSupplierNote }) {
  const {t}=useLanguage();
  const [localNote, setLocalNote] = React.useState(initialNote || '');
  return (
    <Input
      placeholder={t('הערה לספק...')}
      value={localNote}
      onChange={(e) => setLocalNote(e.target.value)}
      onBlur={() => {
        if (localNote !== initialNote) {
          handleUpdateSupplierNote(serviceId, supplierId, localNote);
        }
      }}
      className="text-xs h-7"
    />
  );
}

function getSupplierAssignmentStatusColor(status) {
  return { pending: "bg-yellow-100 text-yellow-800", confirmed: "bg-green-100 text-green-800", rejected: "bg-red-100 text-red-800" }[status] || "bg-gray-100 text-gray-800";
}

function getSupplierAssignmentStatusText(status) {
  return { pending: "בהמתנה", confirmed: "אושר", rejected: "נדחה" }[status] || status;
}

export default function ServicesCard({
  event,
  eventServices,
  allServices,
  allSuppliers,
  groupedServices,
  isAdmin,
  isClient,
  isSupplier,
  currentSupplierId,
  editingSection,
  setEditingSection,
  editableServices,
  setEditableServices,
  allInclusiveData,
  setAllInclusiveData,
  handleSaveServices,
  isSavingServices,
  selectedServicesForAction,
  setSelectedServicesForAction,
  handleDeleteSelectedServices,
  setSelectedServicesForPackage,
  setShowAddToPackageDialog,
  setShowAddServiceDialog,
  setShowAddExistingPackageDialog,
  setShowPackageDialog,
  handleDragEnd,
  handleOpenEditPackage,
  handleOpenAddServiceToPackage,
  handleDeletePackage,
  updateSupplierStatus,
  handleRemoveSupplier,
  handleUpdateSupplierNote,
  loadEventData,
  savingServiceField,
  setSavingServiceField,
  handleUpdateServiceField,
  setSelectedServiceForSupplier,
  setSupplierFormData,
  setShowSupplierDialog,
  handleRemoveFromPackage,
  handleDeleteService,
  handleToggleServiceExternal,
  groupedExternalServices = { packages: [], standalone: [] },
  handleSaveServicesSectionTitle,
  handleSaveStandaloneServicesTitle,
  handleSaveExternalServicesTitle,
  exchangeRate = 3.6,
  onPrimaryCurrencyChange
}) {
  const {t: uiTranslate}=useLanguage();
  const {t,locale}=useLanguage();
  const [expandedServices, setExpandedServices] = useState({});
  const [openSections, setOpenSections] = useState({});
  const [showNewServiceDialog, setShowNewServiceDialog] = useState(false);
  const [serviceTabs, setServiceTabs] = useState({}); // לניהול לשוניות עריכה לכל שירות
  const [copiedId, setCopiedId] = useState(null); // לניהול אייקון ה-V
  const { fields: organizerFields } = useOrganizerConfig(event?.organizer_type);
  const field = key => getField(organizerFields, key);
  const [servicesTitleInput, setServicesTitleInput] = useState(event?.services_section_title || '');
  const [standaloneTitleInput, setStandaloneTitleInput] = useState(event?.standalone_services_title || '');
  const [externalTitleInput, setExternalTitleInput] = useState(event?.external_services_title || '');
  const [showNewSupplierDialog, setShowNewSupplierDialog] = useState(null);
  const [contactSupplier, setContactSupplier] = useState(null);
  const queryClient = useQueryClient();
  const [showLocalSupplierDialog, setShowLocalSupplierDialog] = useState(false);
  const localAssignmentSavingRef = React.useRef(false);
  const [localAssignmentSaving, setLocalAssignmentSaving] = useState(false);
  const [localSelectedService, setLocalSelectedService] = useState(null);
  const [localSupplierFormData, setLocalSupplierFormData] = useState({ supplierIds: [], notes: {} });
  const [localSupplierSearchTerm, setLocalSupplierSearchTerm] = useState("");

  React.useEffect(() => {
    setServicesTitleInput(event?.services_section_title || '');
    setStandaloneTitleInput(event?.standalone_services_title || '');
    setExternalTitleInput(event?.external_services_title || '');
  }, [event?.services_section_title, event?.standalone_services_title, event?.external_services_title]);
  
  const [saveGlobalPackage, setSaveGlobalPackage] = useState(false);

  const toggleServiceExpanded = (serviceId) => {
    setExpandedServices(prev => ({ ...prev, [serviceId]: !prev[serviceId] }));
  };

  const handleServiceCreated = async newServiceRecord => {
      // Auto-add to current event
      await base44.entities.EventService.create({
        event_id: event.id,
        service_id: newServiceRecord.id,
        service_name: newServiceRecord.service_name,
        custom_price: newServiceRecord.base_price || 0,
        quantity: 1,
        includes_vat: newServiceRecord.default_includes_vat || false,
        service_description: newServiceRecord.service_description || '',
        ...defaultServiceLocation(newServiceRecord),
        min_suppliers: newServiceRecord.default_min_suppliers || 0,
        order_index: (eventServices.length + 1) * 10
      });

      await refreshEventStatus(event.id);
      await loadEventData();
      
  };

  const handleSupplierCreated = async (newSupplierRecord) => {
      // Auto-assign to event service if opened from specific service context
      if (showNewSupplierDialog && typeof showNewSupplierDialog === 'string') {
        const eventServiceId = showNewSupplierDialog;
        const eventService = eventServices.find(es => es.id === eventServiceId);
        if (eventService) {
            let currentSupplierIds = [];
            let currentSupplierStatuses = {};
            try { currentSupplierIds = JSON.parse(eventService.supplier_ids || '[]'); } catch(e) {}
            try { currentSupplierStatuses = JSON.parse(eventService.supplier_statuses || '{}'); } catch(e) {}
            const updatedSupplierIds = [...currentSupplierIds, newSupplierRecord.id];
            currentSupplierStatuses[newSupplierRecord.id] = 'pending';
            
            await base44.entities.EventService.update(eventServiceId,
              withLegacySupplierReplyRevisions(eventService,{
                supplier_ids: JSON.stringify(updatedSupplierIds),
                supplier_statuses: JSON.stringify(currentSupplierStatuses)
              }));
            const delivery=await verifyAssignmentWhatsApp(eventServiceId,[newSupplierRecord.id]);
            showAssignmentWhatsAppWarning(delivery);
        }
      }

    await loadEventData();
    await refreshEventStatus(event.id);
  };

  const handleOpenLocalSupplierDialog = (service) => {
    if (service.is_external) return;
    let currentNotes = {};
    let supplierIds = [];
    try {
      currentNotes = JSON.parse(service.supplier_notes || '{}');
      supplierIds = JSON.parse(service.supplier_ids || '[]');
    } catch (e) {}
    
    setLocalSelectedService(service);
    setLocalSupplierFormData({ supplierIds, notes: currentNotes });
    setLocalSupplierSearchTerm("");
    setShowLocalSupplierDialog(true);
  };

  const handleAssignLocalSuppliers = async () => {
    if (!localSelectedService || localSelectedService.is_external || localAssignmentSavingRef.current) return;
    localAssignmentSavingRef.current = true;
    setLocalAssignmentSaving(true);
    try {
      let existingStatuses = {};
      try { existingStatuses = JSON.parse(localSelectedService.supplier_statuses || '{}'); } catch(e) {}
      const nextStatuses = { ...existingStatuses };
      localSupplierFormData.supplierIds.forEach(id => {
        if (!nextStatuses[id]) nextStatuses[id] = 'pending';
      });
      Object.keys(nextStatuses).forEach(id => {
        if (!localSupplierFormData.supplierIds.includes(id)) delete nextStatuses[id];
      });

      const added=newAssignmentRecipients(localSelectedService.supplier_ids,localSupplierFormData.supplierIds,
        localSelectedService.supplier_statuses,nextStatuses);
      await base44.entities.EventService.update(localSelectedService.id,
        withLegacySupplierReplyRevisions(localSelectedService,{
          supplier_ids: JSON.stringify(localSupplierFormData.supplierIds),
          supplier_statuses: JSON.stringify(nextStatuses),
          supplier_notes: JSON.stringify(localSupplierFormData.notes)
        }));
      await verifyAndRefreshAssignment(localSelectedService.id,added,event.id);

      setShowLocalSupplierDialog(false);
      setLocalSelectedService(null);
      setLocalSupplierFormData({ supplierIds: [], notes: {} });
      setLocalSupplierSearchTerm("");
      await loadEventData();
    } catch (error) {
      console.error("Failed to assign suppliers:", error);
      alert(uiTranslate("שגיאה בשיבוץ הספקים"));
    } finally {
      localAssignmentSavingRef.current = false;
      setLocalAssignmentSaving(false);
    }
  };

  const handleSaveGlobalServiceDescription = async (serviceId, description) => {
    if (!window.confirm(uiTranslate("האם אתה בטוח שברצונך לעדכן את התיאור הגלובלי של השירות? שינוי זה ישפיע על כל האירועים העתידיים."))) return;
    
    try {
      await base44.entities.Service.update(serviceId, { service_description: description });
      alert(uiTranslate("תיאור השירות עודכן בהצלחה באופן גלובלי"));
      queryClient.invalidateQueries({ queryKey: ['services'] });
    } catch (error) {
      console.error("Failed to update global service description:", error);
      alert(uiTranslate("שגיאה בעדכון תיאור השירות"));
    }
  };

const handleCopyTransport = (service, serviceDetails) => {
  const dateStr = event.event_date ? format(new Date(event.event_date), 'dd/MM/yyyy') : '';
  const eventLoc = event.location || '';
  const sName = service.service_name || serviceDetails?.service_name || 'שירות';

    let units = [];
    try {
      units = JSON.parse(service.pickup_point);
      if (!Array.isArray(units)) throw new Error();
    } catch {
      units = [{
        pickupPoints: [{
          time: service.standing_time || '',
          location: service.pickup_point || '',
          contact: service.on_site_contact_details || { name: '', phone: '' }
        }]
      }];
    }

    let fullText = "";
    units.forEach((unit, uIdx) => {
      if (fullText) fullText += "\n\n";
      if (units.length > 1) fullText += `--- רכב ${uIdx + 1} ---\n`;
      unit.pickupPoints.forEach((point, pIdx) => {
        const time = point.time || '';
        const loc = point.location || '';
        const cName = point.contact?.name || '';
        const cPhone = point.contact?.phone || '';
        if (pIdx === 0) {
          fullText += `${dateStr}`;
          if (time) fullText += ` בשעה ${time}`;
          fullText += ` ${sName} מרחבת ${loc} ל${eventLoc}. איש קשר: ${cName}${cPhone ? ' ' + cPhone : ''}`;
        } else {
          fullText += `\nנקודת איסוף נוספת: בשעה ${time} במקום ${loc}, איש קשר במקום: ${cName}${cPhone ? ' ' + cPhone : ''}`;
        }
      });
    });

    navigator.clipboard.writeText(fullText).then(() => {
      setCopiedId(service.id);
      setTimeout(() => setCopiedId(null), 2000);
    });
  };
  
  const renderServiceCard = (service, serviceDetails, assignedSuppliers, supplierIds, supplierNotes, currentSupplierNote, isSaving, isInPackage = false) => {
    const isExpanded = expandedServices[service.id];
    const isTransportService = serviceDetails?.category === 'נסיעות';
    
    // Find the editable service from state so the card reflects local edits immediately
    const editableService = editableServices.find(es => es.id === service.id) || service;
    const effectiveServiceName = editableService.service_name || service.service_name || serviceDetails?.service_name || 'שירות';
    
    return (
      <div className="mb-2">
        <div className="flex flex-col lg:flex-row lg:justify-between lg:items-start gap-2 min-w-0">
        <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1 min-w-0">
              {isAdmin && <GripVertical className="h-4 w-4 text-gray-400 shrink-0" />}
              <div className="font-medium break-words min-w-0 flex-1">{effectiveServiceName}</div>
              {isAdmin && (
                <ServiceEditMenu service={editableService} definition={serviceDetails} allInclusive={!!event.all_inclusive} primaryCurrency={event?.primary_currency}
                  onPick={section => {
                    setExpandedServices(prev => ({ ...prev, [service.id]: true }));
                    setOpenSections(prev => ({ ...prev, [service.id]: section }));
                  }} />
              )}
              {isAdmin && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => toggleServiceExpanded(service.id)}
                  aria-expanded={!!isExpanded}
                  aria-label={t('עריכת השירות')}
                  className="h-8 px-2 shrink-0"
                >
                  {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                </Button>
              )}
            </div>
            
            {/* תצוגה מכווצת */}
            {!isExpanded && (
              <div className="sm:mr-6 space-y-1 min-w-0">
                {(service.service_description || serviceDetails?.service_description) && (
                  <div className="text-xs text-gray-500 break-words" dangerouslySetInnerHTML={{ __html: service.service_description || serviceDetails.service_description }} />
                )}
                {service.client_notes && (
                  <div className="text-xs text-gray-500 italic mt-1 break-words">{uiTranslate("הערה:")} {service.client_notes}</div>
                )}
                {isAdmin && <ServiceFacts service={service} />}
                {!isSupplier && service.quantity > 1 && (
                  <div className="text-sm text-gray-600">
                    {uiTranslate("כמות:")} {service.quantity}
                  </div>
                )}
                {/* תצוגת פרטי נסיעות - לקריאה בלבד */}
                                {/* תצוגת פרטי נסיעות - מתוקנת ומפורמטת */}
                {isTransportService && (
                  <div className="text-xs text-blue-700 bg-blue-50 p-2 rounded mt-1 space-y-2">
                    {(() => {
                      let units = [];
                      try {
                        const parsed = JSON.parse(service.pickup_point || '[]');
                        units = Array.isArray(parsed) ? parsed : [];
                      } catch (e) {
                        // תמיכה לאחור בפורמט ישן
                        if (service.pickup_point || service.standing_time) {
                           units = [{
                             pickupPoints: [{
                               time: service.standing_time,
                               location: service.pickup_point,
                               contact: service.on_site_contact_details
                             }]
                           }];
                        }
                      }

                      if (units.length === 0) return null;

                      return units.map((unit, uIdx) => (
                        <div key={uIdx} className={uIdx > 0 ? "border-t border-blue-200 pt-2 mt-2" : ""}>
                          {units.length > 1 && (
                            <div className="font-bold underline mb-1">{uiTranslate("נסיעה")} {uIdx + 1}</div>
                          )}
                          {unit.pickupPoints.map((point, pIdx) => (
                            <div key={pIdx} className="mb-1 last:mb-0">
                              {unit.pickupPoints.length > 1 && (
                                <span className="font-semibold ml-1">{uiTranslate("נקודה")} {pIdx + 1}:</span>
                              )}
                              {point.time && <span className="ml-2"><strong>{uiTranslate("שעה:")}</strong> {point.time}</span>}
                              {point.location && <span className="ml-2"><strong>{uiTranslate("מיקום:")}</strong> {point.location}</span>}
                              {point.contact?.name && (
                                <span className="block mt-0.5 text-[11px] text-blue-800">
                                  <strong>{uiTranslate("איש קשר:")}</strong> {point.contact.name} {point.contact.phone ? `(${point.contact.phone})` : ''}
                                </span>
                              )}
                            </div>
                          ))}
                        </div>
                      ));
                    })()}
                  </div>
                )}
              </div>
            )}
            
            {isExpanded && isAdmin && !isSupplier && !isClient && (
              // On a phone the fields also use the space under the selection checkbox.
              <div className={isInPackage || service.is_external ? '' : '-ms-7 sm:ms-0'}>
                <EventServiceEditor
                  service={editableService}
                  saved={service}
                  definition={serviceDetails}
                  allInclusive={!!event.all_inclusive}
                  primaryCurrency={event?.primary_currency}
                  exchangeRate={exchangeRate}
                  eventTime={event?.event_time}
                  eventLocation={event?.location}
                  section={openSections[service.id] || null}
                  onSectionChange={section => setOpenSections(prev => ({ ...prev, [service.id]: section }))}
                  onChange={patch => setEditableServices(prev => prev.map(s => s.id === service.id ? { ...s, ...patch } : s))}
                  onCommit={(field, value) => handleUpdateServiceField(service.id, field, value)}
                  savingField={isSaving ? savingServiceField?.field : null}
                  onSaveGlobalDescription={() => handleSaveGlobalServiceDescription(service.service_id, editableService.service_description)}
                />
              </div>
            )}

            {currentSupplierNote && (
              <div className="text-sm text-blue-600 font-medium sm:mr-6 mt-2">
                {uiTranslate("הערה עבורך:")} {currentSupplierNote}
              </div>
            )}
            
            {/* שיבוץ ספקים - תמיד גלוי (אבל לא ללקוחות) */}
            {!isClient && assignedSuppliers.length > 0 && (
              <div className="mt-2 sm:mr-6 space-y-2">
                {assignedSuppliers.map(sup => {
                  let supplierStatuses = {};
                  try {
                    supplierStatuses = JSON.parse(service.supplier_statuses || '{}');
                  } catch (e) {}
                  const status = supplierStatuses[sup.id] || 'pending';
                  const note = supplierNotes[sup.id] || '';

                  return (
                    <div key={sup.id} className="flex items-start gap-2 p-2 bg-white rounded border">
                      <div className="flex-1">
                        <div className="flex items-center gap-2 mb-1">
                          {isAdmin ? <button type="button" className="text-sm font-medium text-start hover:underline" title={uiTranslate("פתח פרטי ספק")} onClick={() => setContactSupplier(sup)}>{sup.supplier_name}</button> : <span className="text-sm font-medium">{sup.supplier_name}</span>}
                          {isAdmin ? (
                            <DropdownMenu>
                              <DropdownMenuTrigger asChild>
                                <Button size="sm" variant="outline" className="h-6 text-xs">
                                  <Badge className={getSupplierAssignmentStatusColor(status)}>
                                    {t(getSupplierAssignmentStatusText(status))}
                                  </Badge>
                                </Button>
                              </DropdownMenuTrigger>
                              <DropdownMenuContent>
                                <DropdownMenuItem onClick={() => updateSupplierStatus(service.id, sup.id, 'pending')}>{uiTranslate("בהמתנה")}</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => updateSupplierStatus(service.id, sup.id, 'confirmed')}>{uiTranslate("אושר")}</DropdownMenuItem>
                                <DropdownMenuItem onClick={() => updateSupplierStatus(service.id, sup.id, 'rejected')}>{uiTranslate("נדחה")}</DropdownMenuItem>
                              </DropdownMenuContent>
                            </DropdownMenu>
                          ) : (
                            <Badge className={getSupplierAssignmentStatusColor(status)}>
                              {t(getSupplierAssignmentStatusText(status))}
                            </Badge>
                          )}
                          {isAdmin && (
                            <Button 
                              variant="ghost" 
                              size="sm" 
                              className="h-6 w-6 p-0"
                              onClick={() => handleRemoveSupplier(service.id, sup.id)}
                            >
                              <X className="h-3 w-3 text-red-500" />
                            </Button>
                          )}
                        </div>
                        {isAdmin && (
                          <SupplierNoteInput
                            serviceId={service.id}
                            supplierId={sup.id}
                            initialNote={note}
                            handleUpdateSupplierNote={handleUpdateSupplierNote}
                          />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
        </div>
          
          {/* מחיר וכפתורי פעולה - שורה נפרדת במובייל, צד שמאל בדסקטופ */}
          <div className={`flex flex-row lg:flex-col items-center lg:items-end justify-between lg:justify-start gap-2 sm:gap-3 mt-2 sm:mt-3 lg:mt-0 lg:w-auto border-t lg:border-0 pt-2 lg:pt-0 ${isAdmin && !isInPackage && !service.is_external ? '-ms-7 sm:ms-0' : ''}`}>
            {/* מחיר */}
            {!isInPackage && !isSupplier && !event.all_inclusive && (
              <div className="text-right lg:text-left lg:ml-4">
                <div className="text-lg font-bold text-red-800 whitespace-nowrap">
                  {getCurrencySymbol(getEffectiveCurrency(service.currency, event?.primary_currency))}{((parseFloat(service.custom_price) || 0) * (parseFloat(service.quantity) || 1)).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                </div>
                {(parseFloat(service.quantity) || 1) > 1 && (
                  <div className="text-xs text-gray-500 whitespace-nowrap">
                    {service.quantity} × {getCurrencySymbol(getEffectiveCurrency(service.currency, event?.primary_currency))}{(parseFloat(service.custom_price) || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  </div>
                )}
                <div className="text-xs text-gray-500 whitespace-nowrap">
                  {service.includes_vat ? uiTranslate("כולל מע\"מ") : uiTranslate('לא כולל מע"מ')}
                </div>
              </div>
            )}
            
            {/* כפתורי פעולה */}
            {isAdmin && (
              <div className="flex flex-wrap gap-0.5 sm:gap-2 justify-end">
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="outline" size="sm" className="text-xs">
                            {uiTranslate("שבץ ספק")}
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent>
                          <DropdownMenuItem onClick={() => setShowNewSupplierDialog(service.id)}>
                            <Plus className="h-3 w-3 ml-2" />
                            {uiTranslate("צור ספק חדש")}
                          </DropdownMenuItem>
                          <div className="border-t my-1"></div>
                          <DropdownMenuItem onClick={() => handleOpenLocalSupplierDialog(service)}>
                            {uiTranslate("בחר מרשימת ספקים")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>{uiTranslate("שבץ ספק לשירות זה")}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>

                {isInPackage && (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button variant="ghost" size="sm" onClick={() => handleRemoveFromPackage(service.id)}>
                          <LogOut className="h-4 w-4 text-orange-500" />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>
                        <p>{uiTranslate("הוצא שירות זה מהחבילה והפוך אותו לשירות עצמאי")}</p>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}
                
                {handleToggleServiceExternal && (
                  <TooltipProvider>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button variant="ghost" size="sm" onClick={() => handleToggleServiceExternal(service.id, !service.is_external)}>
                          <ArrowLeftRight className={`h-4 w-4 ${service.is_external ? 'text-green-600' : 'text-orange-500'}`} />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>
                        <p>{service.is_external ? uiTranslate("העבר להצעה (כלול במחיר)") : uiTranslate("העבר לשירותים חיצוניים (לא כלול במחיר)")}</p>
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                )}

                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="sm" onClick={() => handleDeleteService(service.id)}>
                        <Trash2 className="h-4 w-4 text-red-500" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>{t('מחק שירות זה מהאירוע')}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  const filteredLocalSuppliers = React.useMemo(() => {
    const serviceDetails = allServices.find(service => service.id === localSelectedService?.service_id);
    return prioritizeSuppliers(allSuppliers, {
      serviceCategory: serviceDetails?.category,
      eventServices,
      searchTerm: localSupplierSearchTerm
    });
  }, [allSuppliers, allServices, localSelectedService?.service_id, eventServices, localSupplierSearchTerm]);

  return (
    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
      <CardHeader>
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
          <div className="flex-1 min-w-0 space-y-2">
            <h3 className="text-lg font-semibold">{t('שירותים')}</h3>

          </div>
          {isAdmin && !editingSection && (
          <div className="flex flex-wrap gap-2 w-full sm:w-auto">
            {selectedServicesForAction.length > 0 && (
              <>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button 
                        size="sm" 
                        variant="destructive"
                        onClick={handleDeleteSelectedServices}
                      >
                        <Trash2 className="h-4 w-4 ml-2" />
                        {t('מחק')} {selectedServicesForAction.length} {t('שירותים')}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>{t('מחק את השירותים המסומנים מהאירוע')}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>

                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button 
                        size="sm" 
                        onClick={() => {
                          setSelectedServicesForPackage(selectedServicesForAction);
                          setShowAddToPackageDialog(true);
                        }} 
                        className="bg-amber-600 hover:bg-amber-700"
                      >
                        <PackageIcon className="h-4 w-4 ml-2" />
                        {t('הוסף')} {selectedServicesForAction.length} {t('שירותים לחבילה')}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>{t('הוסף שירותים מסומנים לחבילה חדשה או קיימת')}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </>
            )}
              <DropdownMenu>
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" className="bg-green-600 hover:bg-green-700">
                          <Plus className="h-4 w-4 ml-2" />
                          {t('הוסף שירות')}
                        </Button>
                      </DropdownMenuTrigger>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>{t('הוסף שירות חדש או קיים לאירוע')}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
                <DropdownMenuContent>
                  <DropdownMenuItem onClick={() => setShowNewServiceDialog(true)}>
                    <Plus className="h-4 w-4 ml-2" />
                    {t('צור שירות חדש')}
                  </DropdownMenuItem>
                  <div className="border-t my-1"></div>
                  <DropdownMenuItem onClick={() => setShowAddServiceDialog(true)}>
                    {t('הוסף שירות קיים')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button size="sm" onClick={() => setShowAddExistingPackageDialog(true)} className="bg-purple-600 hover:bg-purple-700">
                      <Plus className="h-4 w-4 ml-2" />{t('הוסף חבילה קיימת')}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>{t('הוסף חבילת שירותים מוכנה מראש')}</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>

              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button size="sm" onClick={() => setShowPackageDialog(true)} className="bg-red-800 hover:bg-red-700">{t('צור חבילה')}</Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>{t('צור חבילה חדשה ריקה')}</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>

              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="outline" size="sm" onClick={() => {
                      setEditingSection('services');
                      setAllInclusiveData({
                        all_inclusive: event.all_inclusive || false,
                        all_inclusive_price: event.all_inclusive_price || '',
                        all_inclusive_includes_vat: event.all_inclusive_includes_vat
                      });
                    }}>
                      <Edit className="h-4 w-4 ml-2" />{t('הכל כלול')}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    <p>{t('הגדר מחיר גלובלי לכל האירוע (דריסת מחירי שירותים)')}</p>
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>

              {onPrimaryCurrencyChange && field('primary_currency') && (
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        onClick={async () => {
                          const oldCurrency = event?.primary_currency || 'ILS';
                          const newCurrency = oldCurrency === 'ILS' ? 'USD' : 'ILS';
                          // Convert all EventService prices
                          for (const es of eventServices) {
                            const price = parseFloat(es.custom_price) || 0;
                            if (price === 0 && !es.package_price) continue;
                            const serviceCurrency = getEffectiveCurrency(es.currency, oldCurrency);
                            const updateData = {};
                            if (price > 0) {
                              updateData.custom_price = Math.round(convertCurrency(price, serviceCurrency, newCurrency, exchangeRate) * 100) / 100;
                            }
                            if (es.is_package_main_item && es.custom_price > 0) {
                              // main package item - custom_price is the package price
                            }
                            if (es.package_price) {
                              updateData.package_price = Math.round(convertCurrency(parseFloat(es.package_price) || 0, serviceCurrency, newCurrency, exchangeRate) * 100) / 100;
                            }
                            // Clear per-service currency since everything moves to new primary
                            updateData.currency = null;
                            updateData.converted_price = null;
                            if (Object.keys(updateData).length > 0) {
                              await base44.entities.EventService.update(es.id, updateData);
                            }
                          }
                          // Also convert all_inclusive_price if set
                          const aiPrice = parseFloat(event?.all_inclusive_price) || 0;
                          const updateEvent = { primary_currency: newCurrency };
                          if (aiPrice > 0) {
                            updateEvent.all_inclusive_price = Math.round(convertCurrency(aiPrice, oldCurrency, newCurrency, exchangeRate) * 100) / 100;
                          }
                          const overridePrice = parseFloat(event?.total_override) || 0;
                          if (overridePrice > 0) {
                            updateEvent.total_override = Math.round(convertCurrency(overridePrice, oldCurrency, newCurrency, exchangeRate) * 100) / 100;
                          }
                          await onPrimaryCurrencyChange(newCurrency, updateEvent);
                        }}
                        className="text-xs font-medium px-2 py-1.5 rounded border border-gray-300 hover:bg-white transition-colors"
                        aria-label={field('primary_currency')?.name}
                        title={t('לחץ להחלפת מטבע (ימיר את כל המחירים)')}
                      >
                        {getCurrencySymbol(event?.primary_currency || 'ILS')} {t((event?.primary_currency || 'ILS') === 'ILS' ? 'שקל' : 'דולר')}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p>{t('החלף מטבע ראשי וימיר את כל המחירים')}</p>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              )}
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="px-3 sm:px-6">
        {editingSection === 'services' ? (
          <div className="space-y-4">
            <div className="p-4 bg-blue-50 rounded space-y-3">
              <div className="flex items-center gap-2">
                <Switch checked={allInclusiveData.all_inclusive} onCheckedChange={(checked) => setAllInclusiveData({ ...allInclusiveData, all_inclusive: checked })} />
                <Label>{t('חבילת הכל כלול')}</Label>
              </div>
              {allInclusiveData.all_inclusive && (
                <div className="grid grid-cols-2 gap-2">
                  <Input type="number" placeholder={t('מחיר החבילה')} value={allInclusiveData.all_inclusive_price} onChange={(e) => setAllInclusiveData({ ...allInclusiveData, all_inclusive_price: e.target.value })} />
                  <div className="flex items-center gap-2">
                    <Checkbox checked={allInclusiveData.all_inclusive_includes_vat} onCheckedChange={(checked) => setAllInclusiveData({ ...allInclusiveData, all_inclusive_includes_vat: checked })} />
                    <Label>{t('כולל מע"מ')}</Label>
                  </div>
                </div>
              )}
            </div>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" onClick={() => setEditingSection(null)} disabled={isSavingServices}>{t('ביטול')}</Button>
              <Button onClick={handleSaveServices} disabled={isSavingServices}>
                {isSavingServices && <Loader2 className="h-4 w-4 ml-2 animate-spin" />}
                <Save className="h-4 w-4 ml-2" />
                {t('שמור')}
              </Button>
            </div>
          </div>
        ) : (
          <DragDropContext onDragEnd={handleDragEnd}>
            <div className="space-y-4">
              {event.all_inclusive && event.all_inclusive_price && !isSupplier && (
                <div className="p-4 bg-blue-50 rounded">
                  <strong>{t('חבילת הכל כלול')}:</strong> {getCurrencySymbol(event?.primary_currency || 'ILS')}{event.all_inclusive_price.toLocaleString(undefined, { minimumFractionDigits: 2 })}
                  {event.all_inclusive_includes_vat && <span className="text-sm text-gray-600"> ({t('כולל מע"מ')})</span>}
                </div>
              )}

              {(isAdmin || event.services_section_title) && (
                <SectionTitleEditor
                  value={servicesTitleInput}
                  fallback="חבילת ההפקה כוללת"
                  placeholder={uiTranslate("ברירת מחדל: חבילת ההפקה כוללת")}
                  label={field('services_section_title')?.name}
                  onChange={isAdmin && field('services_section_title') ? setServicesTitleInput : undefined}
                  onBlur={isAdmin ? () => handleSaveServicesSectionTitle && handleSaveServicesSectionTitle(servicesTitleInput) : undefined}
                  color="red"
                />
              )}

              <Droppable droppableId="packages" type="package" isDropDisabled={!isAdmin}>
                {(provided) => (
                  <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-4">
                    {groupedServices.packages.map((pkg, index) => {
                      return (
                        <Draggable key={pkg.package_id} draggableId={pkg.package_id} index={index} isDragDisabled={!isAdmin}>
                          {(provided) => (
                            <div ref={provided.innerRef} {...provided.draggableProps} className="border border-purple-200 rounded-lg overflow-hidden">
                              <div {...provided.dragHandleProps} className="bg-purple-50 p-2 sm:p-3 flex items-center gap-2">
                                {isAdmin && <GripVertical className="h-5 w-5 shrink-0 text-gray-400" />}
                                <div className="min-w-0 flex-1 break-words">
                                  <strong className="text-purple-800">{pkg.package_name}</strong>
                                  {pkg.package_description && (
                                    <div className="text-sm text-gray-600 mt-1" dangerouslySetInnerHTML={{ __html: pkg.package_description }} />
                                  )}
                                  {!isSupplier && !event.all_inclusive && <div className="text-sm text-purple-600">{getCurrencySymbol((() => {
                                    if (pkg.is_new_structure) {
                                      const mainItem = eventServices.find(s => s.id === pkg.package_id);
                                      return getEffectiveCurrency(mainItem?.currency, event?.primary_currency);
                                    }
                                    return event?.primary_currency || 'ILS';
                                  })())}{(pkg.package_price || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })} {pkg.package_includes_vat && '(כולל מע"מ)'}</div>}
                                </div>
                                {isAdmin && (
                                 <div className="flex gap-1 sm:gap-2">
                                  <Button 
                                    size="sm" 
                                    variant="outline" 
                                    className="px-2 sm:px-3" 
                                    onClick={() => handleOpenEditPackage(pkg)}
                                  >
                                    <Edit className="h-4 w-4 sm:ml-1" />
                                    <span className="hidden sm:inline">{t('ערוך חבילה')}</span>
                                  </Button>

                                  <Button 
                                    size="sm" 
                                    variant="outline" 
                                    className="px-2 sm:px-3" 
                                    onClick={() => handleOpenAddServiceToPackage(pkg.package_id)}
                                  >
                                    <Plus className="h-4 w-4 sm:ml-1" />
                                    <span className="hidden sm:inline">{t('הוסף שירות')}</span>
                                  </Button>

                                  <Button 
                                    size="sm" 
                                    variant="ghost" 
                                    className="px-2 sm:px-3" 
                                    onClick={() => handleDeletePackage(pkg.package_id)}
                                  >
                                    <Trash2 className="h-4 w-4 text-red-500" />
                                  </Button>
                                </div>                                                       
                                )}
                              </div>
                              <Droppable droppableId={pkg.package_id} type="service-in-package" isDropDisabled={!isAdmin}>
                                {(provided) => (
                                  <div {...provided.droppableProps} ref={provided.innerRef} className="p-3 space-y-2">
                                    {pkg.services.map((service, sIndex) => {
                                      const serviceDetails = allServices.find(s => s.id === service.service_id);
                                      let supplierIds = [];
                                      let supplierNotes = {};
                                      try {
                                        supplierIds = JSON.parse(service.supplier_ids || '[]');
                                        supplierNotes = JSON.parse(service.supplier_notes || '{}');
                                      } catch (e) {}
                                      
                                      let assignedSuppliers = [];
                                      if (!isClient) {
                                        assignedSuppliers = allSuppliers.filter(sup => supplierIds.includes(sup.id));
                                        if (isSupplier && currentSupplierId) {
                                          assignedSuppliers = assignedSuppliers.filter(sup => sup.id === currentSupplierId);
                                        }
                                      }

                                      let currentSupplierNote = '';
                                      if (isSupplier && currentSupplierId && supplierNotes[currentSupplierId]) {
                                        currentSupplierNote = supplierNotes[currentSupplierId];
                                      }

                                      const isSaving = savingServiceField?.serviceId === service.id;

                                      return (
                                        <Draggable key={service.id} draggableId={service.id} index={sIndex} isDragDisabled={!isAdmin}>
                                          {(provided) => (
                                            <div ref={provided.innerRef} {...provided.draggableProps} {...provided.dragHandleProps} className="p-2 sm:p-3 bg-gray-50 rounded">
                                              {renderServiceCard(service, serviceDetails, assignedSuppliers, supplierIds, supplierNotes, currentSupplierNote, isSaving, true)}
                                            </div>
                                          )}
                                        </Draggable>
                                      );
                                    })}
                                    {provided.placeholder}
                                  </div>
                                )}
                              </Droppable>
                            </div>
                          )}
                        </Draggable>
                      );
                    })}
                    {provided.placeholder}
                  </div>
                )}
              </Droppable>

              {groupedServices.standalone.length > 0 && (
                <Droppable droppableId="standalone" type="standalone" isDropDisabled={!isAdmin}>
                  {(provided) => (
                    <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-2">
                      {(isAdmin || event.standalone_services_title) && (
                        <SectionTitleEditor
                          value={standaloneTitleInput}
                          fallback="שירותים בודדים"
                          placeholder={uiTranslate("אופציונלי — כותרת לפני שירותים בודדים")}
                          label={field('standalone_services_title')?.name}
                  onChange={isAdmin && field('standalone_services_title') ? setStandaloneTitleInput : undefined}
                          onBlur={isAdmin ? () => handleSaveStandaloneServicesTitle && handleSaveStandaloneServicesTitle(standaloneTitleInput) : undefined}
                          color="purple"
                        />
                      )}
                      {groupedServices.standalone.map((service, index) => {
                        const serviceDetails = allServices.find(s => s.id === service.service_id);
                        let supplierIds = [];
                        let supplierNotes = {};
                        try {
                          supplierIds = JSON.parse(service.supplier_ids || '[]');
                          supplierNotes = JSON.parse(service.supplier_notes || '{}');
                        } catch (e) {}
                        
                        let assignedSuppliers = [];
                        if (!isClient) {
                          assignedSuppliers = allSuppliers.filter(sup => supplierIds.includes(sup.id));
                          if (isSupplier && currentSupplierId) {
                            assignedSuppliers = assignedSuppliers.filter(sup => sup.id === currentSupplierId);
                          }
                        }
                        
                        const isSelected = selectedServicesForAction.includes(service.id);

                        let currentSupplierNote = '';
                        if (isSupplier && currentSupplierId && supplierNotes[currentSupplierId]) {
                          currentSupplierNote = supplierNotes[currentSupplierId];
                        }

                        const isSaving = savingServiceField?.serviceId === service.id;

                        return (
                          <Draggable key={service.id} draggableId={service.id} index={index} isDragDisabled={!isAdmin}>
                            {(provided) => (
                              <div ref={provided.innerRef} {...provided.draggableProps} className="border rounded p-2 sm:p-3 bg-white">
                                <div className="flex justify-between items-start">
                                  <div className="flex gap-3 flex-1 min-w-0">
                                    {isAdmin && (
                                      <TooltipProvider>
                                        <Tooltip>
                                          <TooltipTrigger asChild>
                                            <Checkbox
                                              checked={isSelected}
                                              onCheckedChange={(checked) => {
                                                if (checked) {
                                                  setSelectedServicesForAction([...selectedServicesForAction, service.id]);
                                                } else {
                                                  setSelectedServicesForAction(selectedServicesForAction.filter(id => id !== service.id));
                                                }
                                              }}
                                              className="mt-1"
                                            />
                                          </TooltipTrigger>
                                          <TooltipContent>
                                            <p>{uiTranslate("סמן שירות לפעולות מרובות (כמו הוספה לחבילה)")}</p>
                                          </TooltipContent>
                                        </Tooltip>
                                      </TooltipProvider>
                                    )}
                                    <div {...provided.dragHandleProps} className="flex-1 min-w-0">
                                      {renderServiceCard(service, serviceDetails, assignedSuppliers, supplierIds, supplierNotes, currentSupplierNote, isSaving, false)}
                                    </div>
                                  </div>
                                </div>
                              </div>
                            )}
                          </Draggable>
                        );
                      })}
                      {provided.placeholder}
                    </div>
                  )}
                </Droppable>
              )}
            </div>
          </DragDropContext>
        )}

        {/* External Services Section */}
        {isAdmin && (groupedExternalServices.packages.length > 0 || groupedExternalServices.standalone.length > 0) && (
          <div className="mt-8 border-t-2 border-orange-200 pt-4">
            <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 mb-4">
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <h4 className="text-base font-semibold text-orange-800 shrink-0">
                  {event.external_services_title || 'שירותים נוספים'}
                </h4>
                {handleSaveExternalServicesTitle && field('external_services_title') && (
                  <Input 
                    value={externalTitleInput}
                    onChange={(e) => setExternalTitleInput(e.target.value)}
                    onBlur={() => handleSaveExternalServicesTitle(externalTitleInput)}
                    aria-label={field('external_services_title')?.name}
                    placeholder={field('external_services_title')?.name}
                    className="text-sm h-7 max-w-[250px]"
                  />
                )}
              </div>
              <Badge className="bg-orange-100 text-orange-700 text-xs shrink-0">{uiTranslate("לא כלול בסיכום הכספי")}</Badge>
            </div>

            <DragDropContext onDragEnd={handleDragEnd}>
            {/* External packages */}
            <Droppable droppableId="external-packages" type="external-package" isDropDisabled={!isAdmin}>
              {(provided) => (
                <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-3 mb-3">
                  {groupedExternalServices.packages.map((pkg, index) => (
                    <Draggable key={pkg.package_id} draggableId={`ext-pkg-${pkg.package_id}`} index={index} isDragDisabled={!isAdmin}>
                      {(provided) => (
                        <div ref={provided.innerRef} {...provided.draggableProps} className="border border-orange-200 rounded-lg overflow-hidden bg-orange-50/30">
                          <div {...provided.dragHandleProps} className="bg-orange-50 p-2 sm:p-3 flex items-center gap-2">
                            {isAdmin && <GripVertical className="h-5 w-5 shrink-0 text-gray-400" />}
                            <div className="min-w-0 flex-1 break-words">
                              <strong className="text-orange-800">{pkg.package_name}</strong>
                              {pkg.package_description && (
                                <div className="text-sm text-gray-600 mt-1" dangerouslySetInnerHTML={{ __html: pkg.package_description }} />
                              )}
                              {!event.all_inclusive && <div className="text-sm text-orange-600">{getCurrencySymbol(event?.primary_currency || 'ILS')}{(pkg.package_price || 0).toLocaleString(undefined, { minimumFractionDigits: 2 })} {pkg.package_includes_vat && '(כולל מע"מ)'}</div>}
                            </div>
                          </div>
                          <Droppable droppableId={`ext-pkg-inner-${pkg.package_id}`} type="external-service-in-package" isDropDisabled={!isAdmin}>
                            {(provided) => (
                              <div {...provided.droppableProps} ref={provided.innerRef} className="p-3 space-y-2">
                                {pkg.services.map((service, sIndex) => {
                                  const serviceDetails = allServices.find(s => s.id === service.service_id);
                                  let supplierIds = [];
                                  let supplierNotes = {};
                                  try {
                                    supplierIds = JSON.parse(service.supplier_ids || '[]');
                                    supplierNotes = JSON.parse(service.supplier_notes || '{}');
                                  } catch (e) {}
                                  const assignedSuppliers = allSuppliers.filter(sup => supplierIds.includes(sup.id));
                                  const isSaving = savingServiceField?.serviceId === service.id;
                                  return (
                                    <Draggable key={service.id} draggableId={service.id} index={sIndex} isDragDisabled={!isAdmin}>
                                      {(provided) => (
                                        <div ref={provided.innerRef} {...provided.draggableProps} {...provided.dragHandleProps} className="p-3 bg-white/80 rounded">
                                          {renderServiceCard(service, serviceDetails, assignedSuppliers, supplierIds, supplierNotes, '', isSaving, true)}
                                        </div>
                                      )}
                                    </Draggable>
                                  );
                                })}
                                {provided.placeholder}
                              </div>
                            )}
                          </Droppable>
                        </div>
                      )}
                    </Draggable>
                  ))}
                  {provided.placeholder}
                </div>
              )}
            </Droppable>

            {/* External standalone services */}
            {groupedExternalServices.standalone.length > 0 && (
              <Droppable droppableId="external-standalone" type="external-standalone" isDropDisabled={!isAdmin}>
                {(provided) => (
                  <div {...provided.droppableProps} ref={provided.innerRef} className="space-y-2">
                    {groupedExternalServices.standalone.map((service, index) => {
                      const serviceDetails = allServices.find(s => s.id === service.service_id);
                      let supplierIds = [];
                      let supplierNotes = {};
                      try {
                        supplierIds = JSON.parse(service.supplier_ids || '[]');
                        supplierNotes = JSON.parse(service.supplier_notes || '{}');
                      } catch (e) {}
                      const assignedSuppliers = allSuppliers.filter(sup => supplierIds.includes(sup.id));
                      const isSaving = savingServiceField?.serviceId === service.id;
                      return (
                        <Draggable key={service.id} draggableId={service.id} index={index} isDragDisabled={!isAdmin}>
                          {(provided) => (
                            <div ref={provided.innerRef} {...provided.draggableProps} className="border border-orange-100 rounded p-2 sm:p-3 bg-orange-50/20">
                              <div className="flex gap-3 flex-1 min-w-0">
                                <div {...provided.dragHandleProps} className="flex-1 min-w-0">
                                  {renderServiceCard(service, serviceDetails, assignedSuppliers, supplierIds, supplierNotes, '', isSaving, false)}
                                </div>
                              </div>
                            </div>
                          )}
                        </Draggable>
                      );
                    })}
                    {provided.placeholder}
                  </div>
                )}
              </Droppable>
            )}
            </DragDropContext>
          </div>
        )}
      </CardContent>
      
      <Dialog open={showLocalSupplierDialog} onOpenChange={setShowLocalSupplierDialog}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{uiTranslate("שיבוץ ספקים")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="relative">
              <Search className="absolute right-3 top-3 h-4 w-4 text-gray-400" />
              <Input
                placeholder={uiTranslate("חיפוש ספקים...")}
                value={localSupplierSearchTerm}
                onChange={(e) => setLocalSupplierSearchTerm(e.target.value)}
                className="pr-10"
              />
            </div>
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {filteredLocalSuppliers.map(supplier => {
                // Check if this supplier previously declined this service
                let declinedSuppliers = [];
                try { declinedSuppliers = JSON.parse(localSelectedService?.declined_suppliers || '[]'); } catch(e) {}
                const declineRecord = declinedSuppliers.find(d => d.supplier_id === supplier.id);
                const hasDeclined = !!declineRecord;

                return (
                <div key={supplier.id} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={localSupplierFormData.supplierIds.includes(supplier.id)}
                      onCheckedChange={(checked) => {
                        if (checked && hasDeclined) {
                          if (!window.confirm(`⚠️ שים לב: הספק "${supplier.supplier_name}" דחה שירות זה בעבר${declineRecord.declined_date ? ' בתאריך ' + new Date(declineRecord.declined_date).toLocaleDateString('he-IL') : ''}.\n\nלשבץ בכל זאת?`)) {
                            return;
                          }
                        }
                        if (checked) {
                          setLocalSupplierFormData({ ...localSupplierFormData, supplierIds: [...localSupplierFormData.supplierIds, supplier.id] });
                        } else {
                          const newNotes = { ...localSupplierFormData.notes };
                          delete newNotes[supplier.id];
                          setLocalSupplierFormData({ 
                            ...localSupplierFormData, 
                            supplierIds: localSupplierFormData.supplierIds.filter(id => id !== supplier.id),
                            notes: newNotes
                          });
                        }
                        setLocalSupplierSearchTerm("");
                      }}
                    />
                    <Label className={hasDeclined ? 'flex items-center gap-1.5' : ''}>
                      {supplier.supplier_name}
                      {hasDeclined && (
                        <span className="text-[10px] text-red-500 bg-red-50 px-1.5 py-0.5 rounded font-medium">{uiTranslate("דחה בעבר")}</span>
                      )}
                    </Label>
                  </div>
                  {localSupplierFormData.supplierIds.includes(supplier.id) && (
                    <div className="mr-6">
                      <Label className="text-xs">{t('הערה לספק')}</Label>
                      <Input
                        placeholder={uiTranslate("הערה ספציפית לספק זה...")}
                        value={localSupplierFormData.notes[supplier.id] || ''}
                        onChange={(e) => {
                          setLocalSupplierFormData({
                            ...localSupplierFormData,
                            notes: {
                              ...localSupplierFormData.notes,
                              [supplier.id]: e.target.value
                            }
                          });
                        }}
                        className="text-sm"
                      />
                    </div>
                  )}
                </div>
              );})}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setShowLocalSupplierDialog(false); setLocalSupplierSearchTerm(""); }}>{t('ביטול')}</Button>
            <Button onClick={handleAssignLocalSuppliers} disabled={localAssignmentSaving}>{t('שמור')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      
      <ServiceFormDialog open={isAdmin && showNewServiceDialog} onOpenChange={setShowNewServiceDialog}
        services={allServices} onSaved={handleServiceCreated}/>
      
      <SupplierFormDialog open={isAdmin && !!showNewSupplierDialog}
        onOpenChange={open => { if (!open) setShowNewSupplierDialog(null); }}
        suppliers={allSuppliers} onSaved={handleSupplierCreated}/>
      <SupplierContactCard supplier={isAdmin ? contactSupplier : null} suppliers={allSuppliers} onClose={() => setContactSupplier(null)}/>
    </Card>
  );
}
