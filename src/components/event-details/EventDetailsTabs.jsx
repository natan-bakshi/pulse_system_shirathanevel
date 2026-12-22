import {LeadDetailsCard} from "@/components/lead-management/LeadManagement";
import React, { lazy, Suspense, useState, useEffect } from 'react';
import {useLocation} from 'react-router-dom';
const EventClosingPanel = lazy(() => import("@/components/billing/EventClosingPanel"));
const StoredCardPanel = lazy(() => import('@/components/billing/StoredCards'));
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Users, ListChecks, Wallet, ClipboardList } from 'lucide-react';
import EventOverviewCard from './EventOverviewCard';
import FamilyContactCard from './FamilyContactCard';
import ScheduleCard from './ScheduleCard';
import ServicesCard from './ServicesCard';
import PaymentsCard from './PaymentsCard';
import EventDocumentsCard from './EventDocumentsCard';
import FinancialSummaryCard from './FinancialSummaryCard';
import EventTasksTab from '../tasks/EventTasksTab';
import {useLanguage} from '@/i18n/LanguageProvider';

/**
 * עוטף את כל קלפי הפרטים של האירוע בלשוניות:
 *  1. פרטי אירוע ומשפחה (כולל לוז)
 *  2. שירותים וחבילות
 *  3. כספי (תשלומים, סיכום, מסמכים, סגירה וכרטיס שמור)
 *  4. משימות לביצוע (למנהלים בלבד)
 * שמירה מלאה על כל הפונקציונליות הקיימת.
 */
export default function EventDetailsTabs(props) {
  const {t: uiTranslate}=useLanguage();
  const {t,dir}=useLanguage();
  const {
    // משותפים
    event, isAdmin, isClient, isSupplier, currentUser,
    tasksSystemEnabled = true,
    editingSection, setEditingSection,
    // Overview
    eventDetailsData, setEventDetailsData,
    handleSaveEventDetails, isSavingEventDetails,
    handleStatusChange, handleDeleteEvent,
    // Family
    editableParents, setEditableParents,
    editableFamilyName, setEditableFamilyName,
    editableChildName, setEditableChildName,
    handleSaveFamilyDetails, isSavingFamilyDetails,
    // Schedule
    editableSchedule, setEditableSchedule,
    handleSaveSchedule, isSavingSchedule,
    // Services
    eventServices, allServices, allSuppliers, groupedServices,
    currentSupplierId,
    editableServices, setEditableServices,
    allInclusiveData, setAllInclusiveData,
    handleSaveServices, isSavingServices,
    selectedServicesForAction, setSelectedServicesForAction,
    handleDeleteSelectedServices,
    setSelectedServicesForPackage,
    setShowAddToPackageDialog, setShowAddServiceDialog,
    setShowAddExistingPackageDialog, setShowPackageDialog,
    handleDragEnd,
    handleOpenEditPackage, handleOpenAddServiceToPackage, handleDeletePackage,
    updateSupplierStatus, handleRemoveSupplier, handleUpdateSupplierNote,
    loadEventData,
    savingServiceField, setSavingServiceField, handleUpdateServiceField,
    setSelectedServiceForSupplier, setSupplierFormData, setShowSupplierDialog,
    handleRemoveFromPackage, handleDeleteService,
    handleToggleServiceExternal,
    groupedExternalServices,
    handleSaveServicesSectionTitle,
    handleSaveStandaloneServicesTitle,
    handleSaveExternalServicesTitle,
    exchangeRate, onPrimaryCurrencyChange,
    // Payments
    payments,
    setShowPaymentDialog, handleDeletePayment,
    setCurrentReceiptUrl, setCurrentReceiptPaymentId, setShowReceiptDialog,
    billingEnabled, clientClearingAllowed, onStartClearing,
    manualInvoiceEnabled, onCreateManualDocument, creatingDocumentPaymentId,
    // Financial
    financials, financialEditData, setFinancialEditData,
    handleSaveFinancial, isSavingFinancial,
  } = props;

  const showTasksTab = isAdmin && tasksSystemEnabled;
  const location=useLocation();
  const tabFromLink=()=>{
    const params=new URLSearchParams(location.search);
    const requested=params.get('tab');
    if(params.has('card'))return 'financial';
    if(['financial','payments'].includes(requested))return 'financial';
    if(['services','suppliers'].includes(requested))return 'services';
    if(requested==='tasks'&&isAdmin)return 'tasks';
    return 'details';
  };
  const [tab,setTab]=useState(tabFromLink);
  // Also handle a smart-link navigation while EventDetails is already mounted.
  useEffect(()=>{setTab(tabFromLink());},[location.search,isAdmin]);
  useEffect(()=>{const open=e=>{if(e.detail===event.id)setTab("financial");};window.addEventListener("open-event-closing",open);return()=>window.removeEventListener("open-event-closing",open);},[event.id]);

  return (
    <Tabs value={tab} onValueChange={setTab} dir={dir} className="w-full">
      <TabsList className="flex w-full justify-start overflow-x-auto bg-white/80 backdrop-blur-sm">
        <TabsTrigger value="details" className="text-xs sm:text-sm gap-1">
          <Users className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          <span className="hidden sm:inline">{t('פרטי אירוע ומשפחה')}</span>
          <span className="sm:hidden">{t('פרטים')}</span>
        </TabsTrigger>
        <TabsTrigger value="services" className="text-xs sm:text-sm gap-1">
          <ClipboardList className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          <span className="hidden sm:inline">{t('שירותים וחבילות')}</span>
          <span className="sm:hidden">{t('שירותים')}</span>
        </TabsTrigger>
        <TabsTrigger value="financial" className="text-xs sm:text-sm gap-1">
          <Wallet className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
          <span className="hidden sm:inline">{t('סיכום כספי')}</span>
          <span className="sm:hidden">{t('כספי')}</span>
        </TabsTrigger>
        {showTasksTab && (
          <TabsTrigger value="tasks" className="text-xs sm:text-sm gap-1">
            <ListChecks className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            <span className="hidden sm:inline">{t('משימות לביצוע')}</span>
            <span className="sm:hidden">{t('משימות')}</span>
          </TabsTrigger>
        )}
      </TabsList>

      {/* לשונית 1: פרטי אירוע ומשפחה (כולל לוז) */}
      <TabsContent value="details" className="space-y-4 sm:space-y-6 mt-4">
        <EventOverviewCard
          event={event}
          isAdmin={isAdmin}
          editingSection={editingSection}
          setEditingSection={setEditingSection}
          eventDetailsData={eventDetailsData}
          setEventDetailsData={setEventDetailsData}
          handleSaveEventDetails={handleSaveEventDetails}
          isSavingEventDetails={isSavingEventDetails}
          handleStatusChange={handleStatusChange}
          handleDeleteEvent={handleDeleteEvent}
        />



        {isAdmin&&<LeadDetailsCard event={event} allowed={isAdmin}/>}

        <FamilyContactCard
          event={event}
          isAdmin={isAdmin}
          isClient={isClient}
          editingSection={editingSection}
          setEditingSection={setEditingSection}
          editableParents={editableParents}
          setEditableParents={setEditableParents}
          editableFamilyName={editableFamilyName}
          setEditableFamilyName={setEditableFamilyName}
          editableChildName={editableChildName}
          setEditableChildName={setEditableChildName}
          handleSaveFamilyDetails={handleSaveFamilyDetails}
          isSavingFamilyDetails={isSavingFamilyDetails}
        />

        <ScheduleCard
          event={event}
          isAdmin={isAdmin}
          editingSection={editingSection}
          setEditingSection={setEditingSection}
          editableSchedule={editableSchedule}
          setEditableSchedule={setEditableSchedule}
          handleSaveSchedule={handleSaveSchedule}
          isSavingSchedule={isSavingSchedule}
        />
      </TabsContent>

      {/* לשונית 2: שירותים וחבילות */}
      <TabsContent value="services" className="space-y-4 sm:space-y-6 mt-4">
        <ServicesCard
          event={event}
          eventServices={eventServices}
          allServices={allServices}
          allSuppliers={allSuppliers}
          groupedServices={groupedServices}
          isAdmin={isAdmin}
          isClient={isClient}
          isSupplier={isSupplier}
          currentSupplierId={currentSupplierId}
          editingSection={editingSection}
          setEditingSection={setEditingSection}
          editableServices={editableServices}
          setEditableServices={setEditableServices}
          allInclusiveData={allInclusiveData}
          setAllInclusiveData={setAllInclusiveData}
          handleSaveServices={handleSaveServices}
          isSavingServices={isSavingServices}
          selectedServicesForAction={selectedServicesForAction}
          setSelectedServicesForAction={setSelectedServicesForAction}
          handleDeleteSelectedServices={handleDeleteSelectedServices}
          setSelectedServicesForPackage={setSelectedServicesForPackage}
          setShowAddToPackageDialog={setShowAddToPackageDialog}
          setShowAddServiceDialog={setShowAddServiceDialog}
          setShowAddExistingPackageDialog={setShowAddExistingPackageDialog}
          setShowPackageDialog={setShowPackageDialog}
          handleDragEnd={handleDragEnd}
          handleOpenEditPackage={handleOpenEditPackage}
          handleOpenAddServiceToPackage={handleOpenAddServiceToPackage}
          handleDeletePackage={handleDeletePackage}
          updateSupplierStatus={updateSupplierStatus}
          handleRemoveSupplier={handleRemoveSupplier}
          handleUpdateSupplierNote={handleUpdateSupplierNote}
          loadEventData={loadEventData}
          savingServiceField={savingServiceField}
          setSavingServiceField={setSavingServiceField}
          handleUpdateServiceField={handleUpdateServiceField}
          setSelectedServiceForSupplier={setSelectedServiceForSupplier}
          setSupplierFormData={setSupplierFormData}
          setShowSupplierDialog={setShowSupplierDialog}
          handleRemoveFromPackage={handleRemoveFromPackage}
          handleDeleteService={handleDeleteService}
          handleToggleServiceExternal={handleToggleServiceExternal}
          groupedExternalServices={groupedExternalServices}
          handleSaveServicesSectionTitle={handleSaveServicesSectionTitle}
          handleSaveStandaloneServicesTitle={handleSaveStandaloneServicesTitle}
          handleSaveExternalServicesTitle={handleSaveExternalServicesTitle}
          exchangeRate={exchangeRate}
          onPrimaryCurrencyChange={onPrimaryCurrencyChange}
        />
      </TabsContent>

      {/* לשונית 3: כספי - תשלומים, סיכום, מסמכים, סגירה וכרטיס */}
      <TabsContent value="financial" forceMount className="space-y-4 sm:space-y-6 mt-4 data-[state=inactive]:hidden">

        {(isAdmin || isClient) && (
          <PaymentsCard
            event={event}
            payments={payments}
            isAdmin={isAdmin}
            setShowPaymentDialog={setShowPaymentDialog}
            handleDeletePayment={handleDeletePayment}
            setCurrentReceiptUrl={setCurrentReceiptUrl}
            setCurrentReceiptPaymentId={setCurrentReceiptPaymentId}
            setShowReceiptDialog={setShowReceiptDialog}
            exchangeRate={exchangeRate}
            billingEnabled={billingEnabled}
            clientClearingAllowed={clientClearingAllowed}
            onStartClearing={onStartClearing}
            manualInvoiceEnabled={manualInvoiceEnabled}
            onCreateManualDocument={onCreateManualDocument}
            creatingDocumentPaymentId={creatingDocumentPaymentId}
          />
        )}

        {(isAdmin || isClient) && (
          <FinancialSummaryCard
            event={event}
            financials={financials}
            isAdmin={isAdmin}
            editingSection={editingSection}
            setEditingSection={setEditingSection}
            financialEditData={financialEditData}
            setFinancialEditData={setFinancialEditData}
            handleSaveFinancial={handleSaveFinancial}
            isSavingFinancial={isSavingFinancial}
          />
        )}
        {(isAdmin || isClient) && billingEnabled && (
          <EventDocumentsCard eventId={event?.id} isAdmin={isAdmin} event={event} />
        )}
        {isAdmin && <Suspense fallback={<p>{uiTranslate("טוען סגירת אירוע…")}</p>}><EventClosingPanel event={event} onChanged={loadEventData}/></Suspense>}
        {isAdmin && billingEnabled && <Suspense fallback={null}><StoredCardPanel event={event} onChanged={loadEventData}/></Suspense>}
      </TabsContent>

      {/* לשונית 4: משימות לביצוע (מנהלים בלבד + מערכת המשימות פעילה) */}
      {showTasksTab && (
        <TabsContent value="tasks" className="mt-4">
          <EventTasksTab eventId={event?.id} currentUser={currentUser} />
        </TabsContent>
      )}
    </Tabs>
  );
}