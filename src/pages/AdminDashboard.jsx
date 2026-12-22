import {useLeadManagement,LeadSummary} from "@/components/lead-management/LeadManagement";
import { refreshEventStatus } from '@/lib/eventStatus';
import {withLegacySupplierReplyRevisions} from '../../base44/shared/legacySupplierReplyRevisions.ts';
import React, { useState, useEffect, useCallback, useMemo } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Calendar, Clock, Plus, ListChecks, Settings, Home, AlertTriangle, Search, Filter, Edit, Calculator } from "lucide-react";
import { format } from "date-fns";
import { he } from "date-fns/locale";
import { Link, useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { updateExpiredEvents } from '@/functions/updateExpiredEvents';

import StatCard from "../components/admin/StatCard";
import EventsCalendar from "../components/admin/EventsCalendar";
import CalendarSettings from "../components/admin/CalendarSettings";
import EventForm from "../components/events/EventForm";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import SupplierAssignmentDialog from "../components/assignments/SupplierAssignmentDialog";
import { getEventDisplayName } from '@/lib/eventDisplayName';
import {useLanguage} from '@/i18n/LanguageProvider';

const DEFAULT_VISIBLE_STATUSES = ["confirmed", "in_progress"];

export default function AdminDashboard() {
  const {t: uiTranslate}=useLanguage();
  const {t,locale}=useLanguage();
  const [showDashboardSettings, setShowDashboardSettings] = useState(false);
  const [showEventForm, setShowEventForm] = useState(false);
  const [formInitialDate, setFormInitialDate] = useState('');
  const [editingEvent, setEditingEvent] = useState(null);
  const [assignmentSearchTerm, setAssignmentSearchTerm] = useState('');
  const [debouncedAssignmentSearch, setDebouncedAssignmentSearch] = useState('');
  const [assignmentSortBy, setAssignmentSortBy] = useState('event');
  const [editingAssignmentDialog, setEditingAssignmentDialog] = useState(null);

  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const leadManagement=useLeadManagement();
  const calendarMonth = new URLSearchParams(window.location.search).get('month');
  const calendarInitialDate = calendarMonth ? new Date(`${calendarMonth}-01T12:00:00`) : null;

  // Debouncing effect for assignment search
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedAssignmentSearch(assignmentSearchTerm), 300);
    return () => clearTimeout(timer);
  }, [assignmentSearchTerm]);

  // React Query for calendar settings
  const { data: calendarSettings } = useQuery({
    queryKey: ['calendarSettings'],
    queryFn: async () => {
      const settings = await base44.entities.AppSettings.filter({ setting_key: 'calendar_visible_statuses' });
      if (settings && settings.length > 0) {
        const savedStatuses = JSON.parse(settings[0].setting_value || "[]");
        return savedStatuses.length > 0 ? savedStatuses : DEFAULT_VISIBLE_STATUSES;
      }
      return DEFAULT_VISIBLE_STATUSES;
    },
    staleTime: 10 * 60 * 1000,
    cacheTime: 30 * 60 * 1000,
    onError: () => DEFAULT_VISIBLE_STATUSES
  });

  const visibleStatuses = calendarSettings || DEFAULT_VISIBLE_STATUSES;

  // React Query for events
  // Note: updateExpiredEvents runs in background (fire-and-forget) — no blocking on initial load.
  const { data: events = [], isLoading: eventsLoading } = useQuery({
    queryKey: ['events', '-event_date'],
    queryFn: () => base44.entities.Event.list('-event_date'),
    staleTime: 2 * 60 * 1000,
    cacheTime: 5 * 60 * 1000,
    select: (data) => Array.isArray(data) ? data : []
  });

  // Fire-and-forget: refresh expired events in the background after first paint
  useEffect(() => {
    let cancelled = false;
    const id = setTimeout(() => {
      if (cancelled) return;
      updateExpiredEvents()
        .then(() => queryClient.invalidateQueries({ queryKey: ['events'] }))
        .catch(error => console.warn("Failed to update expired events:", error));
    }, 1500);
    return () => { cancelled = true; clearTimeout(id); };
  }, [queryClient]);

  // React Query for event services
  const { data: eventServices = [] } = useQuery({
    queryKey: ['eventServices'],
    queryFn: () => base44.entities.EventService.list(),
    staleTime: 2 * 60 * 1000,
    cacheTime: 5 * 60 * 1000,
    select: (data) => Array.isArray(data) ? data : []
  });

  // React Query for suppliers
  const { data: suppliers = [] } = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => base44.entities.Supplier.list(),
    staleTime: 5 * 60 * 1000,
    cacheTime: 10 * 60 * 1000,
    select: (data) => Array.isArray(data) ? data : []
  });

  // React Query for services
  const { data: services = [] } = useQuery({
    queryKey: ['services'],
    queryFn: () => base44.entities.Service.list(),
    staleTime: 5 * 60 * 1000,
    cacheTime: 10 * 60 * 1000,
    select: (data) => Array.isArray(data) ? data : []
  });

  const loading = eventsLoading;

  // Memoize filtered visible events
  const visibleEvents = useMemo(() => {
    return events.filter((event) =>
    visibleStatuses && Array.isArray(visibleStatuses) && visibleStatuses.includes(event.status)
    );
  }, [events, visibleStatuses]);

  // Memoize stats calculation — O(n) instead of O(n²) by using Maps for lookups.
  const { stats, pendingAssignments, rejectedAssignments } = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const futureVisibleEvents = visibleEvents.filter((event) => {
      const eventDate = new Date(event.event_date);
      eventDate.setHours(0, 0, 0, 0);
      return eventDate >= today;
    });

    const thisMonthVisibleEvents = futureVisibleEvents.filter((event) => {
      const eventDate = new Date(event.event_date);
      return eventDate.getMonth() === today.getMonth() &&
      eventDate.getFullYear() === today.getFullYear();
    });

    // Build lookup Maps once: O(n) instead of O(n²) for each find.
    const eventsMap = new Map(events.map(e => [e.id, e]));
    const suppliersMap = new Map(suppliers.map(s => [s.id, s]));
    const servicesMap = new Map(services.map(s => [s.id, s]));

    const allPending = [];
    const allRejected = [];

    eventServices.forEach((es) => {
      if (es.is_external) return;

      let supplierIds = [];
      let supplierStatuses = {};

      try {
        if (es.supplier_ids) {
          const parsedIds = JSON.parse(es.supplier_ids);
          if (Array.isArray(parsedIds)) {
            supplierIds = parsedIds;
          }
        }
      } catch (e) {
        supplierIds = [];
      }

      try {
        if (es.supplier_statuses) {
          const parsedStatuses = JSON.parse(es.supplier_statuses);
          if (typeof parsedStatuses === 'object' && parsedStatuses !== null) {
            supplierStatuses = parsedStatuses;
          }
        }
      } catch (e) {
        supplierStatuses = {};
      }

      const event = eventsMap.get(es.event_id);
      if (!event) return;

      // Pre-compute event-level checks once per eventService (was done per supplierId before).
      const eventDate = new Date(event.event_date);
      eventDate.setHours(0, 0, 0, 0);
      const isFutureEvent = eventDate >= today && event.status !== 'completed' && event.status !== 'cancelled';
      if (!isFutureEvent) return;

      const service = servicesMap.get(es.service_id);
      if (!service) return;

      supplierIds.forEach((supplierId) => {
        const status = supplierStatuses[supplierId] || 'pending';
        if (status !== 'pending' && status !== 'rejected') return;

        const supplier = suppliersMap.get(supplierId);
        if (!supplier) return;

        const assignmentData = {
          event,
          supplier,
          eventServiceId: es.id,
          serviceName: es.service_name || service.service_name,
          supplierId: supplierId
        };

        if (status === 'pending') {
          allPending.push(assignmentData);
        } else if (status === 'rejected') {
          allRejected.push(assignmentData);
        }
      });
    });

    return {
      stats: {
        futureEvents: futureVisibleEvents.length,
        thisMonthEvents: thisMonthVisibleEvents.length,
        pendingAssignments: allPending.length,
        rejectedAssignments: allRejected.length
      },
      pendingAssignments: allPending,
      rejectedAssignments: allRejected
    };
  }, [visibleEvents, events, eventServices, suppliers, services]);

  // Memoize upcoming events
  const upcomingEvents = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const allowedStatuses = ["confirmed", "in_progress"];

    return events.
    filter((event) => {
      const eventDate = new Date(event.event_date);
      eventDate.setHours(0, 0, 0, 0);
      return eventDate >= today && allowedStatuses.includes(event.status);
    }).
    sort((a, b) => new Date(a.event_date) - new Date(b.event_date)).
    slice(0, 5);
  }, [events]);

  // Lookup map for eventServices by id (used in render to avoid O(n) find per row)
  const eventServicesById = useMemo(() => new Map(eventServices.map(es => [es.id, es])), [eventServices]);

  // Pre-filtered events for the calendar (avoid recomputing on every render)
  const calendarEvents = useMemo(() => 
    events.filter((event) => visibleStatuses.includes(event.status)),
    [events, visibleStatuses]
  );

  const handleCreateEvent = useCallback((initialDate) => {
    setFormInitialDate(initialDate || '');
    setEditingEvent(null);
    setShowEventForm(true);
  }, []);

  const handleDateClick = useCallback((dateStr) => {
    handleCreateEvent(dateStr);
  }, [handleCreateEvent]);

  const handleEventClick = useCallback((event) => {
    navigate(createPageUrl(`EventDetails?id=${event.id}`));
  }, [navigate]);

  const handleSaveEvent = useCallback(async () => {
    setShowEventForm(false);
    setEditingEvent(null);
    setFormInitialDate('');

    // Invalidate relevant queries
    queryClient.invalidateQueries({ queryKey: ['events'] });
    queryClient.invalidateQueries({ queryKey: ['eventServices'] });
  }, [queryClient]);

  const handleUpdateAssignmentStatus = useCallback(async (eventServiceId, supplierId, newStatus) => {
    try {
      const eventService = eventServices.find((es) => es.id === eventServiceId);
      if (!eventService) return;

      let supplierStatuses = {};
      try {
        supplierStatuses = JSON.parse(eventService.supplier_statuses || '{}');
      } catch (e) {
        supplierStatuses = {};
      }

      supplierStatuses[supplierId] = newStatus;

      await base44.entities.EventService.update(eventServiceId,
        withLegacySupplierReplyRevisions(eventService,{
          supplier_statuses: JSON.stringify(supplierStatuses)
        }));

      await refreshEventStatus(eventService.event_id);

      // Invalidate queries to refresh data
      queryClient.invalidateQueries({ queryKey: ['eventServices'] });
    } catch (error) {
      console.error("Failed to update assignment status:", error);
      alert(uiTranslate("שגיאה בעדכון סטטוס השיבוץ"));
    }
  }, [eventServices, queryClient]);

  const getFilteredAndSortedAssignments = useCallback((assignments) => {
    // Filter by search term
    let filtered = assignments.filter((a) => {
      const searchLower = debouncedAssignmentSearch.toLowerCase();

      const familyName = getEventDisplayName(a.event).toLowerCase();
      const supplierName = a.supplier?.supplier_name?.toLowerCase() || '';
      const serviceName = a.serviceName?.toLowerCase() || '';
      const eventDateFormatted = a.event?.event_date ? format(new Date(a.event.event_date), "dd/MM/yyyy") : '';

      return (
        familyName.includes(searchLower) ||
        supplierName.includes(searchLower) ||
        serviceName.includes(searchLower) ||
        eventDateFormatted.includes(searchLower));

    });

    // Sort by selected criteria
    if (assignmentSortBy === 'event') {
      filtered.sort((a, b) => getEventDisplayName(a.event).localeCompare(getEventDisplayName(b.event), 'he'));
    } else if (assignmentSortBy === 'supplier') {
      filtered.sort((a, b) => (a.supplier?.supplier_name || '').localeCompare(b.supplier?.supplier_name || '', 'he'));
    } else if (assignmentSortBy === 'service') {
      filtered.sort((a, b) => (a.serviceName || '').localeCompare(b.serviceName || '', 'he'));
    }

    return filtered;
  }, [debouncedAssignmentSearch, assignmentSortBy]);

  const filteredPendingAssignments = useMemo(() =>
  getFilteredAndSortedAssignments(pendingAssignments),
  [pendingAssignments, getFilteredAndSortedAssignments]
  );

  const filteredRejectedAssignments = useMemo(() =>
  getFilteredAndSortedAssignments(rejectedAssignments),
  [rejectedAssignments, getFilteredAndSortedAssignments]
  );

  const getStatusText = useCallback((status) => {
    const statusTexts = {
      quote: "הצעת מחיר",
      confirmed: "אירוע סגור",
      in_progress: "אירוע תפור",
      completed: "אירוע עבר",
      cancelled: "אירוע בוטל"
    };
    return statusTexts[status] || status;
  }, []);

  const getStatusColor = useCallback((status) => ({
    quote: "bg-yellow-100 text-yellow-800",
    confirmed: "bg-blue-100 text-blue-800",
    in_progress: "bg-green-100 text-green-800",
    completed: "bg-gray-100 text-gray-800",
    cancelled: "bg-red-100 text-red-800"
  })[status] || "bg-gray-100", []);

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-96">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600"></div>
      </div>);

  }

  return (
    <div className="space-y-4 sm:space-y-8">

      <div className="flex flex-col gap-3 sm:gap-4">
        <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-3 sm:gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-white">{t("דשבורד ניהול")}</h1>
            <p className="text-white/80 mt-0.5 sm:mt-1 text-sm sm:text-base">{t('מבט כללי על האירועים והביצועים')}</p>
          </div>
          
          {/* Desktop/Tablet Action Buttons */}
          <div className="hidden sm:flex gap-2">
            <Button
              onClick={() => setShowDashboardSettings(!showDashboardSettings)}
              variant="ghost" className="text-red-700 px-3 py-2 text-sm font-medium rounded-md inline-flex items-center justify-center gap-1 whitespace-nowrap ring-offset-background transition-colors hover:text-accent-foreground h-9 hover:bg-white/20">
              <Settings className="h-4 w-4 ml-2" />
              {t('הגדרות דשבורד')}
            </Button>
            <Link to={createPageUrl("EventsBoardPage")}>
              <Button
                variant="ghost" className="text-red-700 px-3 py-2 text-sm font-medium rounded-md inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors hover:text-accent-foreground h-9 hover:bg-white/20">
                <Calendar className="h-4 w-4 ml-2" />
                {t('לוח אירועים')}
              </Button>
            </Link>
            <Button
              data-tour="admin-create-event-btn"
              onClick={() => handleCreateEvent('')}
              className="bg-red-800 hover:bg-red-700 text-white shadow-lg">
              <Plus className="h-4 w-4 ml-2" />
              {t('אירוע חדש')}
            </Button>

          </div>
        </div>

        {/* Mobile Navigation (Stories Style) */}
        <div className="sm:hidden -mx-2 px-2 pb-4 pt-2">
          <div className="flex items-start justify-between w-full">
            {/* New Event - Red fill, white icon (Primary action) */}
            <button 
              onClick={() => handleCreateEvent('')}
              className="flex flex-col items-center gap-1 group flex-1 max-w-[72px]"
            >
              <div className="h-14 w-14 rounded-full bg-gradient-to-tr from-red-600 to-red-800 p-[2px] shadow-md group-hover:scale-105 transition-transform mx-auto">
                <div className="h-full w-full rounded-full border-2 border-transparent flex items-center justify-center bg-red-700">
                  <Plus className="h-6 w-6 text-white" />
                </div>
              </div>
              <span className="text-[11px] font-medium text-white/90 leading-tight text-center w-full">{locale==='en'?'New Event':<>{uiTranslate("אירוע")}<br/>{uiTranslate("חדש")}</>}</span>
            </button>

            {/* Events Board */}
            <button 
              onClick={() => navigate(createPageUrl("EventsBoardPage"))}
              className="flex flex-col items-center gap-1 group flex-1 max-w-[72px]"
            >
              <div className="h-14 w-14 rounded-full bg-white shadow-lg group-hover:shadow-xl group-hover:scale-105 transition-all border border-white/30 mx-auto">
                <div className="h-full w-full rounded-full flex items-center justify-center">
                  <Calendar className="h-6 w-6 text-gray-700" />
                </div>
              </div>
              <span className="text-[11px] font-medium text-white/90 leading-tight text-center w-full">{locale==='en'?'Events Board':<>{uiTranslate("לוח")}<br/>{uiTranslate("אירועים")}</>}</span>
            </button>

            {/* My Tasks */}
            <button 
              onClick={() => navigate(createPageUrl("MyTasks"))}
              className="flex flex-col items-center gap-1 group flex-1 max-w-[72px]"
            >
              <div className="h-14 w-14 rounded-full bg-white shadow-lg group-hover:shadow-xl group-hover:scale-105 transition-all border border-white/30 mx-auto">
                <div className="h-full w-full rounded-full flex items-center justify-center">
                  <ListChecks className="h-6 w-6 text-gray-700" />
                </div>
              </div>
              <span className="text-[11px] font-medium text-white/90 leading-tight text-center w-full">{locale==='en'?'My Tasks':<>{uiTranslate("המשימות")}<br/>{uiTranslate("שלי")}</>}</span>
            </button>
            
            {/* Bar Mitzvah Calculator */}
            <button 
              onClick={() => navigate(createPageUrl("BarMitzvahCalculator"))}
              className="flex flex-col items-center gap-1 group flex-1 max-w-[72px]"
            >
              <div className="h-14 w-14 rounded-full bg-white shadow-lg group-hover:shadow-xl group-hover:scale-105 transition-all border border-white/30 mx-auto">
                <div className="h-full w-full rounded-full flex items-center justify-center">
                  <Calculator className="h-6 w-6 text-gray-700" />
                </div>
              </div>
              <span className="text-[11px] font-medium text-white/90 leading-tight text-center w-full">{locale==='en'?'Bar Mitzvah Calculator':<>{uiTranslate("מחשבון")}<br/>{uiTranslate("בר מצווה")}</>}</span>
            </button>

            {/* Dashboard Settings */}
            <button 
              onClick={() => setShowDashboardSettings(!showDashboardSettings)}
              className="flex flex-col items-center gap-1 group flex-1 max-w-[72px]"
            >
              <div className="h-14 w-14 rounded-full bg-white shadow-lg group-hover:shadow-xl group-hover:scale-105 transition-all border border-white/30 mx-auto">
                <div className="h-full w-full rounded-full flex items-center justify-center">
                  <Settings className="h-6 w-6 text-gray-700" />
                </div>
              </div>
              <span className="text-[11px] font-medium text-white/90 leading-tight text-center w-full">{locale==='en'?'Dashboard Settings':<>{uiTranslate("הגדרות")}<br/>{uiTranslate("דשבורד")}</>}</span>
            </button>

          </div>
        </div>
        
        {showDashboardSettings &&
        <CalendarSettings
          onSettingsChange={(newStatuses) => {
            queryClient.invalidateQueries({ queryKey: ['calendarSettings'] });
          }}
          onClose={() => setShowDashboardSettings(false)} />

        }
      </div>

      <div data-tour="admin-stats-cards" className="grid grid-cols-4 gap-1.5 sm:gap-3 md:gap-6">
        <StatCard title={uiTranslate("אירועים עתידיים")} value={stats.futureEvents} icon={Calendar} color="wine" />
        <StatCard title={uiTranslate("אירועים החודש")} value={stats.thisMonthEvents} icon={Clock} color="gold" />
        <StatCard title={uiTranslate("שיבוצים ממתינים")} value={stats.pendingAssignments} icon={Clock} color="wine" />
        <StatCard title={uiTranslate("שיבוצים שנדחו")} value={stats.rejectedAssignments} icon={AlertTriangle} color="gold" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-8">
        <div className="lg:col-span-2" data-tour="admin-calendar">
          <EventsCalendar
            events={calendarEvents}
            initialDate={calendarInitialDate}
            onEventClick={handleEventClick}
            onDateClick={handleDateClick} />

        </div>
        <div>
          <Card data-tour="admin-upcoming-events" className="bg-white/95 backdrop-blur-sm shadow-xl max-h-[calc(100vh-12rem)] flex flex-col">
            <CardHeader className="p-4 sm:p-6">
              <CardTitle className="text-lg sm:text-xl font-bold flex items-center gap-2">
                <ListChecks className="h-4 w-4 sm:h-5 sm:w-5" />
                {t('אירועים קרובים')}
              </CardTitle>
            </CardHeader>
            <CardContent className="overflow-y-auto flex-grow p-3 sm:p-6 pt-0">
              <div className="space-y-2 sm:space-y-3">
                {upcomingEvents.length > 0 ? upcomingEvents.map((event) => {
                  return (
                    <button
                      key={event.id}
                      onClick={() => handleEventClick(event)}
                      className="block w-full p-3 sm:p-4 bg-gray-50 rounded-lg hover:bg-gray-100 transition-colors cursor-pointer text-start">

                            <div className="flex justify-between items-start gap-2">
                              <div className="min-w-0 flex-1">
                                <h4 className="font-medium text-gray-900 break-words">{event.event_name}</h4>
                                <p className="text-sm text-gray-600 break-words">{getEventDisplayName(event)}</p>
                                <LeadSummary event={event} management={leadManagement} compact/>
                                <div className="flex items-center gap-2 mt-1">
                                  <Calendar className="h-3 w-3 text-gray-400" />
                                  <span className="text-xs text-gray-500">
                                    {event.event_date ? format(new Date(event.event_date), "dd/MM/yyyy", { locale: he }) : 'N/A'}
                                  </span>
                                </div>
                                 <div className="flex items-center gap-2 mt-1">
                                  <Home className="h-3 w-3 text-gray-400" />
                                  <span className="text-xs text-gray-500">
                                    {event.city || t('לא צוין')}
                                  </span>
                                </div>
                              </div>
                              <Badge className={getStatusColor(event.status)}>
                                {t(getStatusText(event.status))}
                              </Badge>
                            </div>
                        </button>);

                }) :
                <p className="text-center text-gray-500 py-4">{t('אין אירועים קרובים להצגה.')}</p>
                }
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {(rejectedAssignments.length > 0 || pendingAssignments.length > 0) &&
      <Card data-tour="admin-assignments-section" className="bg-white/95 backdrop-blur-sm shadow-xl">
          <CardHeader className="p-3 sm:p-6">
            <div className="flex flex-col gap-3 sm:gap-4">
              <CardTitle className="text-lg sm:text-xl font-bold flex items-center gap-2">
                <Clock className="h-4 w-4 sm:h-5 sm:w-5 text-amber-500" />
                {t('ניהול שיבוצים')}
              </CardTitle>
              <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
                <div className="relative flex-1">
                  <Search className="absolute right-3 top-2.5 h-4 w-4 text-gray-400" />
                  <Input
                  placeholder={t("חיפוש...")}
                  value={assignmentSearchTerm}
                  onChange={(e) => setAssignmentSearchTerm(e.target.value)}
                  className="pr-10" />

                </div>
                <div className="flex gap-1 sm:gap-2 items-center overflow-x-auto">
                  <Filter className="h-4 w-4 text-gray-500 shrink-0 hidden sm:block" />
                  <Button
                  variant={assignmentSortBy === 'event' ? 'default' : 'outline'}
                  size="sm"
                  className="text-xs sm:text-sm h-8 px-2 sm:px-3 shrink-0"
                  onClick={() => setAssignmentSortBy('event')}>

                    {t('אירוע')}
                  </Button>
                  <Button
                  variant={assignmentSortBy === 'supplier' ? 'default' : 'outline'}
                  size="sm"
                  className="text-xs sm:text-sm h-8 px-2 sm:px-3 shrink-0"
                  onClick={() => setAssignmentSortBy('supplier')}>

                    {t('ספק')}
                  </Button>
                  <Button
                  variant={assignmentSortBy === 'service' ? 'default' : 'outline'}
                  size="sm"
                  className="text-xs sm:text-sm h-8 px-2 sm:px-3 shrink-0"
                  onClick={() => setAssignmentSortBy('service')}>

                    {t('שירות')}
                  </Button>
                </div>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-6">
              {filteredRejectedAssignments.length > 0 &&
            <div>
                  <h3 className="font-semibold text-lg mb-3 text-red-800 flex items-center gap-2">
                    <AlertTriangle className="h-5 w-5" />
                    {t('שיבוצים שנדחו')} ({filteredRejectedAssignments.length})
                  </h3>
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {filteredRejectedAssignments.map(({ event, supplier, eventServiceId, serviceName, supplierId }) => {
                  const eventServiceData = eventServicesById.get(eventServiceId);
                  return (
                    <div key={`rejected-${eventServiceId}-${supplierId}`} className="flex flex-col sm:flex-row justify-between items-start sm:items-center p-3 bg-red-50 rounded-lg border border-red-200 gap-2">
                        <div className="flex-1 min-w-0 w-full">
                          <Link to={createPageUrl(`EventDetails?id=${event.id}`)} className="font-semibold text-blue-600 hover:underline break-words block">
                            {getEventDisplayName(event)} - {format(new Date(event.event_date), "dd/MM/yy", { locale: he })}
                          </Link>
                          <p className="text-sm text-gray-600 break-words">{t('ספק')}: {supplier.supplier_name}</p>
                          <p className="text-sm text-gray-500 break-words">{t('שירות')}: {serviceName}</p>
                        </div>
                        <div className="flex gap-2 items-center mt-2 sm:mt-0">
                          <Button
                          size="sm"
                          variant="outline"
                          className="h-7"
                          onClick={() => setEditingAssignmentDialog({
                            eventServiceData,
                            eventName: event.event_name,
                            serviceName
                          })}
                          title={t("ניהול שיבוץ ספקים")}>

                            <Edit className="h-3 w-3" />
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button size="sm" variant="outline" className="h-7">
                                <Badge className="bg-red-100 text-red-800">{t('נדחה')}</Badge>
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent>
                              <DropdownMenuItem onClick={() => handleUpdateAssignmentStatus(eventServiceId, supplierId, 'pending')}>
                                {t('שנה ל-בהמתנה')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleUpdateAssignmentStatus(eventServiceId, supplierId, 'confirmed')}>
                                {t('שנה ל-אושר')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>);

                })}
                  </div>
                </div>
            }

              {filteredPendingAssignments.length === 0 && filteredRejectedAssignments.length === 0 && debouncedAssignmentSearch &&
            <div className="text-center text-gray-500 py-8">
                  {t('לא נמצאו שיבוצים התואמים את החיפוש')} "{assignmentSearchTerm}"
                </div>
            }

              {filteredPendingAssignments.length > 0 &&
            <div>
                  <h3 className="font-semibold text-lg mb-3 text-yellow-800 flex items-center gap-2">
                    <Clock className="h-5 w-5" />
                    {t('שיבוצים ממתינים')} ({filteredPendingAssignments.length})
                  </h3>
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {filteredPendingAssignments.map(({ event, supplier, eventServiceId, serviceName, supplierId }) =>
                <div key={`pending-${eventServiceId}-${supplierId}`} className="flex flex-col sm:flex-row justify-between items-start sm:items-center p-3 bg-yellow-50 rounded-lg border border-yellow-200 gap-2">
                        <div className="flex-1 min-w-0 w-full">
                          <Link to={createPageUrl(`EventDetails?id=${event.id}`)} className="font-semibold text-blue-600 hover:underline break-words block">
                            {getEventDisplayName(event)} - {format(new Date(event.event_date), "dd/MM/yy", { locale: he })}
                          </Link>
                          <p className="text-sm text-gray-600 break-words">{t('ספק')}: {supplier.supplier_name}</p>
                          <p className="text-sm text-gray-500 break-words">{t('שירות')}: {serviceName}</p>
                        </div>
                        <div className="flex gap-2 items-center mt-2 sm:mt-0">
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button size="sm" variant="outline" className="h-7">
                                <Badge className="bg-yellow-100 text-yellow-800">{t('בהמתנה')}</Badge>
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent>
                              <DropdownMenuItem onClick={() => handleUpdateAssignmentStatus(eventServiceId, supplierId, 'confirmed')}>
                                {t('שנה ל-אושר')}
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleUpdateAssignmentStatus(eventServiceId, supplierId, 'rejected')}>
                                {t('שנה ל-נדחה')}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </div>
                )}
                  </div>
                </div>
            }
            </div>
          </CardContent>
        </Card>
      }

      {showEventForm &&
      <EventForm
        isOpen={showEventForm}
        onClose={() => {
          setShowEventForm(false);
          setFormInitialDate('');
          setEditingEvent(null);
        }}
        onSave={handleSaveEvent}
        event={editingEvent}
        initialDate={formInitialDate} />

      }

      {editingAssignmentDialog &&
      <SupplierAssignmentDialog
        isOpen={!!editingAssignmentDialog}
        onClose={() => setEditingAssignmentDialog(null)}
        eventServiceData={editingAssignmentDialog.eventServiceData}
        eventName={editingAssignmentDialog.eventName}
        serviceName={editingAssignmentDialog.serviceName}
        allServices={services}
        suppliers={suppliers}
        onSaved={() => {
          queryClient.invalidateQueries({ queryKey: ['eventServices'] });
        }} />

      }
    </div>);

}
