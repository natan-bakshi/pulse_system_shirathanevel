import { subscribeToEventStatus } from '@/lib/eventStatus';
import {canMountPulsePage} from '@/lib/routeRoleAccess';
import React, { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { createPageUrl } from "@/utils";
import { base44 } from "@/api/base44Client";
import { useQuery } from '@tanstack/react-query';
import {
  Calendar,
  Users,
  Settings,
  LogOut,
  Menu,
  X,
  Star,
  Truck,
  Home,
  FileText,
  UserCheck,
  ArrowRight,
  User,
  ListChecks,
  PhoneCall,
  Calculator } from
"lucide-react";
import { Button } from "@/components/ui/button";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import PushNotificationManager from "@/components/notifications/PushNotificationManager";
import NotificationBell from "@/components/notifications/NotificationBell";
import OneSignalInitializer from "@/components/notifications/OneSignalInitializer";
import PushNotificationPrompt from "@/components/notifications/PushNotificationPrompt";
import { PAGES } from "@/pages.config";
import TermsPopup from "@/components/legal/TermsPopup";
import { Toaster as SonnerToaster } from "sonner";
import PWAInstallPrompt from "@/components/pwa/PWAInstallPrompt";
import UserOnboardingTour from "@/components/onboarding/UserOnboardingTour";
import CalendarSyncPrompt from "@/components/calendar/CalendarSyncPrompt";
import {useLanguage} from '@/i18n/LanguageProvider';



// System creator email - only this user can access settings
const SYSTEM_CREATOR_EMAIL = 'natib8000@gmail.com';


const getAdminNavItems = (userEmail, tasksEnabled = true, billingEnabled = false) => {
  const items = [
    { title: "דשבורד", url: createPageUrl("AdminDashboard"), icon: Home },
    { title: "לוח אירועים", url: createPageUrl("EventsBoardPage"), icon: Calendar, tourId: "nav-events-board" },
    { title: "אירועים", url: createPageUrl("EventManagement"), icon: Calendar, tourId: "nav-events" },
    { title: "לקוחות", url: createPageUrl("ClientManagement"), icon: Users, tourId: "nav-clients" },
    { title: "ספקים", url: createPageUrl("SupplierManagement"), icon: Truck, tourId: "nav-suppliers" },
    { title: "שירותים", url: createPageUrl("ServiceManagement"), icon: Star, tourId: "nav-services" },
    { title: "הצעות מחיר", url: createPageUrl("QuoteTemplateManagement"), icon: FileText, tourId: "nav-quotes" },
    { title: "ניהול משתמשים", url: createPageUrl("UserManagement"), icon: UserCheck, tourId: "nav-users" },
  ];
  
  // לשונית התשלומים ממוקמת מיד לאחר "הצעות מחיר"
  if (billingEnabled) {
    const quotesIndex = items.findIndex((item) => item.url === createPageUrl("QuoteTemplateManagement"));
    items.splice(quotesIndex + 1, 0, { title: "תשלומים וחשבוניות", url: createPageUrl("BillingDashboard"), icon: FileText });
  }
  if (tasksEnabled) {
    items.push({ title: "המשימות שלי", url: createPageUrl("MyTasks"), icon: ListChecks, tourId: "nav-my-tasks" });
  }

  items.push({ title: "מחשבון בר מצווה", url: createPageUrl("BarMitzvahCalculator"), icon: Calculator });
  
  items.push({ title: "אזור אישי", url: createPageUrl("UserSettings"), icon: User, tourId: "nav-user-settings" });
  
  // Only system creator can see settings
  if (userEmail === SYSTEM_CREATOR_EMAIL) {
    items.push({ title: "הגדרות", url: createPageUrl("SettingsPage"), icon: Settings });
  }
  
  return items;
};


const navigationItems = {


  client: [
  { title: "האירועים שלי", url: createPageUrl("ClientDashboard"), icon: Home, tourId: "nav-client-events" },
  { title: "צור קשר", url: createPageUrl("ContactDirectory"), icon: PhoneCall },
  { title: "מחשבון בר מצווה", url: createPageUrl("BarMitzvahCalculator"), icon: Calculator },
  { title: "אזור אישי", url: createPageUrl("UserSettings"), icon: User, tourId: "nav-user-settings" }],


  supplier: [
  { title: "דשבורד", url: createPageUrl("SupplierCalendarDashboard"), icon: Home, tourId: "nav-supplier-dashboard" },
  { title: "האירועים שלי", url: createPageUrl("SupplierDashboard"), icon: Calendar, tourId: "nav-supplier-events" },
  { title: "צור קשר", url: createPageUrl("ContactDirectory"), icon: PhoneCall },
  { title: "אזור אישי", url: createPageUrl("UserSettings"), icon: User, tourId: "nav-user-settings" }]


};


const commonNavItems = [];


export default function Layout({ children }) {
  const {t,locale,dir,setLocale}=useLanguage();
  const [user, setUser] = useState(null);
  const hydratedLanguageUserId=useRef(null);
  const [loading, setLoading] = useState(true);

  // Read the persisted status when another user confirms/removes an assignment; no polling.
  useEffect(() => {
    // Raw realtime Event/EventService payloads may contain unrelated
    // customer and supplier data. Do not subscribe non-admin accounts.
    if (!user?.id || user.role !== 'admin') return;
    return subscribeToEventStatus();
  }, [user?.id,user?.role]);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [themeMode, setThemeMode] = useState(() => {
    try { return localStorage.getItem('pulse_theme_mode') || 'auto'; } catch { return 'auto'; }
  });
  const location = useLocation();
  const navigate = useNavigate();


  // React Query for app settings - cached globally
  const { data: appSettings = [], isLoading: appSettingsLoading } = useQuery({
    queryKey: ['appSettings'],
    queryFn: async () => {
      try {
        return await base44.entities.AppSettings.list();
      } catch (error) {
        console.warn("Could not load app settings, using fallback", error);
        return [];
      }
    },
    staleTime: 10 * 60 * 1000, // 10 minutes
    cacheTime: 30 * 60 * 1000, // 30 minutes
    retry: 1
  });


  // React Query for suppliers - needed for user type assignment
  const { data: suppliers = [], isLoading: suppliersLoading } = useQuery({
    queryKey: ['suppliers'],
    queryFn: () => base44.entities.Supplier.list(),
    staleTime: 5 * 60 * 1000,
    cacheTime: 10 * 60 * 1000
  });


  // Memoize settings map
  const settingsMap = useMemo(() => {
    return appSettings.reduce((acc, item) => {
      acc[item.setting_key] = item.setting_value;
      return acc;
    }, {});
  }, [appSettings]);


  const billingEnabled = settingsMap.billing_enabled === "true";

  // Track active dark state for background selection
  const [isDarkActive, setIsDarkActive] = useState(() => {
    try {
      const mode = localStorage.getItem('pulse_theme_mode') || 'auto';
      if (mode === 'dark') return true;
      if (mode === 'light') return false;
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    } catch { return false; }
  });

  // Memoize visual settings
  const { backgroundUrl, companyName, companyLogo } = useMemo(() => {
    const lightBg = settingsMap.background_image_url || "https://i.postimg.cc/vHhVvsRQ/01.png";
    const darkBg = settingsMap.background_image_dark_url || lightBg;
    return {
      backgroundUrl: isDarkActive ? darkBg : lightBg,
      companyName: settingsMap.company_name || "Pulse - הלב הפועם של האירוע שלך",
      companyLogo: settingsMap.company_logo_url || "https://i.postimg.cc/KvxTLYHq/02.png"
    };
  }, [settingsMap, isDarkActive]);


  // Resolve dark mode from themeMode + system preference
  useEffect(() => {
    try { localStorage.setItem('pulse_theme_mode', themeMode); } catch {}


    const applyTheme = () => {
      let isDark = false;
      if (themeMode === 'dark') isDark = true;
      else if (themeMode === 'auto') isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      
      document.documentElement.classList.toggle('dark', isDark);
      setIsDarkActive(isDark);
    };
    applyTheme();


    // Listen for system changes when in auto mode
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => { if (themeMode === 'auto') { applyTheme(); } };
    mq.addEventListener('change', handler);

    // Listen for theme changes from UserSettings page (same-window custom event)
    const themeChangeHandler = (e) => {
      if (e.detail?.mode && e.detail.mode !== themeMode) {
        setThemeMode(e.detail.mode);
      }
    };
    window.addEventListener('pulse_theme_change', themeChangeHandler);

    return () => {
      mq.removeEventListener('change', handler);
      window.removeEventListener('pulse_theme_change', themeChangeHandler);
    };
  }, [themeMode]);


  // Update document title and favicon when settings change
  useEffect(() => {
    document.title = companyName;


    let link = document.querySelector("link[rel~='icon']");
    if (!link) {
      link = document.createElement('link');
      link.rel = 'icon';
      document.head.appendChild(link);
    }
    link.href = companyLogo;
  }, [companyName, companyLogo]);


  // Centralized Identity Sync
  // Optimized: skip if already synced for this user during this browser session
  const syncUserIdentity = useCallback(async (userToSync) => {
    try {
      // Skip sync if already done in this session for this user
      const sessionSyncKey = `pulse_user_synced_${userToSync.id}`;
      if (sessionStorage.getItem(sessionSyncKey) === '1') {
        return userToSync;
      }

      // בקשת self ריקה: הזהות נקבעת בשרת מ-auth.me() בלבד.
      const result = await base44.functions.invoke('syncUserIdentity', {});

      if (!result.data?.success) {
        return userToSync;
      }

      // מסמנים סנכרון מוצלח לשאר הסשן.
      sessionStorage.setItem(sessionSyncKey, '1');

      // If backend made updates, refresh the user object
      if (result.data?.updates) {
         return await base44.auth.me();
      }
      return userToSync;
    } catch (error) {
      console.error("Error in syncUserIdentity:", error);
      return userToSync;
    }
  }, []);


  // Listen for sidebar open event from onboarding tour
  useEffect(() => {
    const handler = () => setSidebarOpen(true);
    window.addEventListener('pulse_open_sidebar', handler);
    return () => window.removeEventListener('pulse_open_sidebar', handler);
  }, []);

  // Fetch user identity ONCE on mount — not on every navigation.
  // This eliminates the loading spinner that flashed on every page change,
  // which was the main perceived-slowness cause across the app.
  useEffect(() => {
    let cancelled = false;
    const fetchUser = async () => {
      setLoading(true);
      try {
        let currentUser = await base44.auth.me();
        if (cancelled) return;
        // Run sync once (in background after setting initial user) to handle
        // "New User" / "Missing Data" scenarios without blocking the UI.
        setUser(currentUser);
        setLoading(false);
        // Background sync — don't block the UI on it.
        syncUserIdentity(currentUser).then(updatedUser => {
          if (!cancelled && updatedUser !== currentUser) {
            setUser(updatedUser);
          }
        }).catch(() => {});
      } catch (error) {
        if (!cancelled) {
          setUser(null);
          setLoading(false);
        }
      }
    };
    fetchUser();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  // Apply each account's saved interface language once, without changing
  // quote/document language or reopening the user fetch on navigation.
  useEffect(() => {
    if (!user?.id || hydratedLanguageUserId.current===user.id) return;
    hydratedLanguageUserId.current=user.id;
    // A different user on the same device must not inherit the previous
    // account's language when no saved preference exists.
    setLocale(user.preferred_language==='en'?'en':'he');
  }, [user?.id,user?.preferred_language,setLocale]);

  useEffect(() => {
    if (loading) return;
    if (!user) return;


    // הרשאות מנהל נקבעות לפי role בלבד (user_type משמש לניווט לקוח/ספק).
    const isAdmin = user.role === 'admin';
    const userType = isAdmin ? 'admin' : user.user_type;
    const { pathname } = location;


    // Define home pages for each user type
    const homePages = {
      admin: createPageUrl("AdminDashboard"),
      client: createPageUrl("ClientDashboard"),
      supplier: createPageUrl("SupplierCalendarDashboard")
    };


    const homePage = homePages[userType] || createPageUrl("ClientDashboard");


    // If user is on root path or empty path, redirect to their dashboard
    if (pathname === "/" || pathname === createPageUrl("")) {
      navigate(homePage, { replace: true });
      return;
    }


    // Admin access control
    const adminOnlyPages = [
    "/AdminDashboard", "/EventManagement", "/EventsBoardPage", "/ClientManagement",
    "/SupplierManagement", "/ServiceManagement", "/QuoteTemplateManagement",
    "/UserManagement", "/ManualQuoteEditor", "/MyTasks"];
    
    // Settings page is only for system creator
    const isAccessingSettingsPage = pathname.includes('SettingsPage');
    if (isAccessingSettingsPage && user.email !== SYSTEM_CREATOR_EMAIL) {
      navigate(homePage, { replace: true });
      return;
    }


    // Allow all users to access MyNotificationSettings and UserSettings
    const isAccessingNotificationSettings = pathname.includes('MyNotificationSettings');
    const isAccessingUserSettings = pathname.includes('UserSettings');
    const isAccessingContactDirectory = pathname.includes('ContactDirectory');
    const isAccessingBarMitzvahCalculator = pathname.includes('BarMitzvahCalculator');


    // Allow system creator to access SettingsPage
    if (isAccessingSettingsPage && user.email === SYSTEM_CREATOR_EMAIL) {
      return; // Allow access, don't redirect
    }


    const isTryingToAccessAdminPage = adminOnlyPages.some((p) => pathname.startsWith(createPageUrl(p.substring(1))));
    const isAccessingBillingPage = pathname.startsWith(createPageUrl("BillingDashboard"));

    // A direct billing link must wait for settings before treating billing as disabled.
    if (isAccessingBillingPage && isAdmin && appSettingsLoading) return;

    if (isAccessingBillingPage && (!billingEnabled || !isAdmin)) {
      navigate(homePage, { replace: true });
      return;
    }

    if (!isAdmin && isTryingToAccessAdminPage) {
      navigate(homePage, { replace: true });
      return;
    }


    // If user is not on their correct dashboard and trying to access a non-specific page
    // redirect them to their appropriate dashboard
    const isOnCorrectDashboard = pathname.startsWith(homePage);
    const isAccessingSpecificEvent = pathname.includes('EventDetails');
    const isAccessingSupplierPage = pathname.includes('SupplierDashboard') || pathname.includes('SupplierCalendarDashboard') || pathname.includes('SupplierEventView');


    if (!isOnCorrectDashboard && !isAccessingSpecificEvent && !isTryingToAccessAdminPage && !isAccessingBillingPage && !isAccessingNotificationSettings && !isAccessingSettingsPage && !isAccessingUserSettings && !isAccessingContactDirectory && !isAccessingBarMitzvahCalculator && !isAccessingSupplierPage) {
      navigate(homePage, { replace: true });
    }


  }, [user, location, navigate, loading, billingEnabled, appSettingsLoading]);


  const handleLogout = useCallback(async () => {
    try {
      await base44.auth.logout();
      setUser(null);
      navigate(createPageUrl(""));
    } catch (error) {
      console.error("Logout failed:", error);
    }
  }, [navigate]);

  // Prefetch a page's JS bundle when user hovers/touches a sidebar link.
  // Makes navigation feel instant — the chunk is already loaded by click time.
  const handlePrefetchPage = useCallback((url) => {
    try {
      // url looks like "/EventManagement" or "/EventManagement?foo=bar"
      const path = (url || '').split('?')[0].replace(/^\//, '');
      const PageComponent = PAGES[path];
      if (PageComponent && typeof PageComponent.preload === 'function') {
        PageComponent.preload();
      }
    } catch {}
  }, []);


  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center" style={{
        backgroundImage: `url('${backgroundUrl}')`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundAttachment: "fixed"
      }}>
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-red-800"></div>
      </div>);


  }


  if (!user) {
    return (
      <div dir="rtl" className="min-h-screen flex items-center justify-center" style={{
        backgroundImage: `url('${backgroundUrl}')`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundAttachment: "fixed"
      }}>
        <div className="bg-card backdrop-blur-sm rounded-2xl p-8 shadow-2xl text-center border border-gray-200">
          <img
            src={companyLogo}
            alt={companyName}
            className="h-8 w-auto max-w-[150px] object-contain opacity-90 shrink-0" />


          <h1 className="text-2xl font-bold text-gray-900 mb-4">{t("ברוכים הבאים ל")}{companyName}</h1>
          <p className="text-gray-600 mb-6">{t("מערכת ניהול אירועים מתקדמת")}</p>
          {children}
        </div>
      </div>);


  }


  const tasksSystemEnabled = settingsMap.tasks_system_enabled !== "false"; // default true
  const currentNavItems = user.role === 'admin'
    ? getAdminNavItems(user.email, tasksSystemEnabled, billingEnabled) 
    : (navigationItems[user.user_type] || navigationItems.client);
  // Route authorization must happen BEFORE rendering page children: a
  // redirect effect alone runs after unauthorized queries can be mounted.
  const canMountContent=canMountPulsePage(user,location.pathname,SYSTEM_CREATOR_EMAIL);



  return (
    <>
    {/* הזרקת CSS לתיקון גלובלי במובייל - פתרון חכם לכפתורים חורגים */}
    <style>{`
      /* Sonner toast RTL fixes and swipe */
      [data-sonner-toast] {
        direction: rtl !important;
        text-align: right !important;
      }
      [data-sonner-toast] [data-close-button] {
        left: 0 !important;
        right: auto !important;
      }


      @media (max-width: 640px) {
        /* 1. כפתורים עם אייקון וטקסט: הקטנה חכמה שמשאירה את שניהם */
        main button.inline-flex.items-center,
        header button.inline-flex.items-center {
          font-size: 11px !important;
          padding: 4px 8px !important;
          min-height: 32px !important;
          height: auto !important;
          gap: 3px !important;
        }

        /* 2. אייקונים בכפתורים: קטנים יותר */
        main button.inline-flex.items-center svg,
        header button.inline-flex.items-center svg {
          width: 14px !important;
          height: 14px !important;
          flex-shrink: 0 !important;
        }

        /* 3. טיפול במיכלים: כפתורים ירדו שורה (Wrap) במקום לדחוף את המסך */
        .flex.gap-2, .flex.gap-3, .flex.space-x-2 {
          flex-wrap: wrap !important;
          gap: 4px !important;
        }

        /* 4. נעילת רוחב מסך למניעת הזחה שמאלה */
        html, body {
          max-width: 100vw !important;
          overflow-x: hidden !important;
          position: relative;
        }
      }


      /* ========== Dark Mode (via html.dark class) ========== */
      :root {
        --bg-primary: #ffffff;
        --bg-secondary: #f9fafb;
        --bg-card: rgba(255, 255, 255, 0.95);
        --bg-card-solid: #ffffff;
        --bg-overlay: rgba(0, 0, 0, 0.2);
        --bg-sidebar: rgba(255, 255, 255, 0.95);
        --bg-input: transparent;
        --bg-hover: #f3f4f6;
        --bg-elevated: #f9fafb;
        --text-primary: #111827;
        --text-secondary: #4b5563;
        --text-muted: #6b7280;
        --text-faint: #9ca3af;
        --border-color: #e5e7eb;
        --border-subtle: #f3f4f6;
      }


      html.dark {
        --bg-primary: #0f1117;
        --bg-secondary: #1a1d2e;
        --bg-card: rgba(26, 29, 46, 0.95);
        --bg-card-solid: #1a1d2e;
        --bg-overlay: rgba(0, 0, 0, 0.6);
        --bg-sidebar: rgba(18, 20, 32, 0.98);
        --bg-input: #1e2235;
        --bg-hover: #252a3e;
        --bg-elevated: #1e2235;
        --text-primary: #e8eaed;
        --text-secondary: #b0b8c8;
        --text-muted: #8892a8;
        --text-faint: #6a7490;
        --border-color: #2d3348;
        --border-subtle: #252a3e;
      }


      /* ---- Global dark overrides ---- */
      html.dark .bg-black\\/20 {
        background-color: var(--bg-overlay) !important;
      }


      /* Cards & content backgrounds (הרחבתי כדי שיתפוס כל קלף ורכיב לבן של Tailwind/Shadcn) */
      html.dark .bg-white\\/95,
      html.dark .bg-white\\/90,
      html.dark .bg-white,
      html.dark .bg-card,
      html.dark .bg-background,
      html.dark [class*="bg-white"] {
        background-color: var(--bg-card-solid) !important;
        color: var(--text-primary) !important;
        border-color: var(--border-color) !important;
      }


      html.dark .bg-white\\/80 {
        background-color: rgba(26, 29, 46, 0.85) !important;
        color: var(--text-primary) !important;
      }


      /* Text colors */
      html.dark .text-gray-900,
      html.dark .text-gray-800,
      html.dark .text-slate-900,
      html.dark .text-slate-800 {
        color: var(--text-primary) !important;
      }
      html.dark .text-gray-700,
      html.dark .text-gray-600,
      html.dark .text-slate-700,
      html.dark .text-slate-600 {
        color: var(--text-secondary) !important;
      }
      html.dark .text-gray-500,
      html.dark .text-gray-400,
      html.dark .text-slate-500,
      html.dark .text-slate-400 {
        color: var(--text-muted) !important;
      }
      html.dark .text-gray-300,
      html.dark .text-slate-300 {
        color: var(--text-faint) !important;
      }


      /* Inputs, selects, textareas */
      html.dark input,
      html.dark textarea,
      html.dark select,
      html.dark [role="combobox"] {
        background-color: var(--bg-input) !important;
        color: var(--text-primary) !important;
        border-color: var(--border-color) !important;
      }
      html.dark input::placeholder,
      html.dark textarea::placeholder {
        color: var(--text-faint) !important;
      }


      /* Borders */
      html.dark .border,
      html.dark .border-b,
      html.dark .border-t,
      html.dark .border-l,
      html.dark .border-r {
        border-color: var(--border-color) !important;
      }


      /* Dropdown menus & popovers */
      html.dark [data-radix-popper-content-wrapper] [role="menu"],
      html.dark [data-radix-popper-content-wrapper] [role="listbox"],
      html.dark [data-radix-popper-content-wrapper] > div {
        background-color: var(--bg-card-solid) !important;
        color: var(--text-primary) !important;
        border-color: var(--border-color) !important;
      }
      html.dark [role="menuitem"]:hover,
      html.dark [role="option"]:hover,
      html.dark [role="option"][data-highlighted] {
        background-color: var(--bg-hover) !important;
      }


      /* Dialogs */
      html.dark [role="dialog"],
      html.dark [data-state="open"][role="dialog"] {
        background-color: var(--bg-card-solid) !important;
        color: var(--text-primary) !important;
        border-color: var(--border-color) !important;
      }


      /* Tables */
      html.dark tr:hover {
        background-color: var(--bg-hover) !important;
      }
      html.dark th {
        color: var(--text-secondary) !important;
      }
      html.dark td {
        color: var(--text-primary) !important;
        border-color: var(--border-subtle) !important;
      }


      /* Sidebar */
      html.dark .bg-white\\/95.backdrop-blur-sm.shadow-2xl {
        background-color: var(--bg-sidebar) !important;
        color: var(--text-primary) !important;
      }
      html.dark nav a.text-gray-700 {
        color: var(--text-secondary) !important;
      }
      html.dark nav a.text-gray-700:hover {
        background-color: var(--bg-hover) !important;
      }


      /* Gray/neutral backgrounds */
      html.dark .bg-gray-50,
      html.dark .bg-gray-100,
      html.dark .bg-slate-50,
      html.dark .bg-slate-100 {
        background-color: var(--bg-elevated) !important;
        color: var(--text-primary) !important;
      }
      html.dark .bg-gray-200,
      html.dark .bg-slate-200 {
        background-color: var(--border-color) !important;
      }


      /* Subtle colored backgrounds */
      html.dark .bg-blue-50 { background-color: rgba(37, 99, 235, 0.12) !important; }
      html.dark .bg-blue-100 { background-color: rgba(37, 99, 235, 0.18) !important; }
      html.dark .bg-red-50 { background-color: rgba(220, 38, 38, 0.1) !important; }
      html.dark .bg-red-100 { background-color: rgba(220, 38, 38, 0.15) !important; }
      html.dark .bg-green-50 { background-color: rgba(22, 163, 74, 0.1) !important; }
      html.dark .bg-green-100 { background-color: rgba(22, 163, 74, 0.15) !important; }
      html.dark .bg-yellow-50 { background-color: rgba(202, 138, 4, 0.1) !important; }
      html.dark .bg-yellow-100 { background-color: rgba(202, 138, 4, 0.15) !important; }
      html.dark .bg-purple-50 { background-color: rgba(147, 51, 234, 0.1) !important; }
      html.dark .bg-purple-100 { background-color: rgba(147, 51, 234, 0.15) !important; }
      html.dark .bg-amber-50 { background-color: rgba(217, 119, 6, 0.1) !important; }


      /* White text stays white */
      html.dark .text-white { color: #ffffff !important; }


      /* Buttons - outline / ghost */
      html.dark .border-red-200 {
        border-color: rgba(185, 28, 28, 0.4) !important;
      }
      html.dark button.hover\\:bg-red-50:hover {
        background-color: rgba(185, 28, 28, 0.12) !important;
      }


      /* Footer */
      html.dark footer.text-center {
        color: var(--text-faint) !important;
      }


      /* Tabs */
      html.dark [role="tablist"] {
        background-color: var(--bg-elevated) !important;
      }
      html.dark [role="tab"] {
        color: var(--text-muted) !important;
      }
      html.dark [role="tab"][data-state="active"] {
        background-color: var(--bg-card-solid) !important;
        color: var(--text-primary) !important;
      }


      /* Badge text colors in dark */
      html.dark .text-red-800 { color: #fca5a5 !important; }
      html.dark .text-blue-800 { color: #93c5fd !important; }
      html.dark .text-green-800 { color: #86efac !important; }
      html.dark .text-yellow-800 { color: #fde68a !important; }
      html.dark .text-purple-800 { color: #d8b4fe !important; }
      html.dark .text-amber-800 { color: #fcd34d !important; }


      /* Link blue in dark */
      html.dark .text-blue-600 { color: #60a5fa !important; }
      html.dark .text-blue-600:hover { color: #93c5fd !important; }


      /* Scrollbar */
      html.dark ::-webkit-scrollbar { width: 6px; }
      html.dark ::-webkit-scrollbar-track { background: var(--bg-primary); }
      html.dark ::-webkit-scrollbar-thumb { background: var(--border-color); border-radius: 3px; }


      /* Sheet / overlay */
      html.dark [data-state="open"].bg-black\\/80 {
        background-color: rgba(0, 0, 0, 0.7) !important;
      }


      /* Progress bar track */
      html.dark .bg-gray-200.rounded-full {
        background-color: var(--border-color) !important;
      }


      /* Calendar day cells */
      html.dark .rdp-day:hover {
        background-color: var(--bg-hover) !important;
      }

      /* EventsBoard: table cells with inline background-color */
      html.dark td[style*="background-color: #ffffff"],
      html.dark td[style*="background-color: #f9fafb"] {
        background-color: var(--bg-card-solid) !important;
      }

      /* EventsBoard: sticky columns with inline bg */
      html.dark td[style*="#ffffff"][class*="sticky"],
      html.dark td[style*="#f9fafb"][class*="sticky"] {
        background-color: var(--bg-card-solid) !important;
      }

      /* EventsBoard: header/control containers */
      html.dark .bg-gradient-to-l.from-red-50.to-white {
        background: var(--bg-elevated) !important;
      }

      /* EventsBoard: service cards inside table */
      html.dark .bg-white.rounded-lg.border.border-gray-200 {
        background-color: var(--bg-elevated) !important;
        border-color: var(--border-color) !important;
      }

      /* EventsBoard: rounded-xl cards with shadows (month wrappers) */
      html.dark .bg-white.rounded-xl.shadow-lg {
        background-color: var(--bg-card-solid) !important;
        border-color: var(--border-color) !important;
      }

      /* EventsBoard: settings/search bar */
      html.dark .bg-white.rounded-xl.shadow-md {
        background-color: var(--bg-card-solid) !important;
        border-color: var(--border-color) !important;
      }

      /* ========== Comprehensive inline-style overrides for Dark Mode ========== */
      /* Override ANY element whose inline style sets a white/light background */
      html.dark [style*="background-color: #ffffff"],
      html.dark [style*="background-color:#ffffff"],
      html.dark [style*="background-color: #FFFFFF"],
      html.dark [style*="background-color:#FFFFFF"],
      html.dark [style*="background-color: rgb(255, 255, 255)"],
      html.dark [style*="background-color: white"] {
        background-color: var(--bg-card-solid) !important;
      }

      html.dark [style*="background-color: #f9fafb"],
      html.dark [style*="background-color:#f9fafb"],
      html.dark [style*="background-color: #F9FAFB"],
      html.dark [style*="background-color:#F9FAFB"],
      html.dark [style*="background-color: rgb(249, 250, 251)"] {
        background-color: var(--bg-elevated) !important;
      }

      /* Broad catch-all for remaining Tailwind bg classes missed above */
      html.dark .bg-white\\/70,
      html.dark .bg-white\\/60,
      html.dark .bg-white\\/50 {
        background-color: rgba(26, 29, 46, 0.7) !important;
        color: var(--text-primary) !important;
      }

      /* Gradient overrides for dark mode */
      html.dark [class*="bg-gradient-to"][class*="from-red-50"],
      html.dark [class*="bg-gradient-to"][class*="to-white"] {
        background: var(--bg-elevated) !important;
      }

      /* Ensure inner cards/containers within tables get dark bg */
      html.dark .bg-white.rounded-lg,
      html.dark .bg-white.rounded-md,
      html.dark .bg-white.rounded-xl,
      html.dark .bg-white.rounded-2xl {
        background-color: var(--bg-card-solid) !important;
        border-color: var(--border-color) !important;
      }

      /* Subtle colored bg overrides that were missed */
      html.dark .bg-indigo-50 { background-color: rgba(99, 102, 241, 0.12) !important; }
      html.dark .bg-orange-50 { background-color: rgba(249, 115, 22, 0.1) !important; }
      html.dark .bg-orange-100 { background-color: rgba(249, 115, 22, 0.15) !important; }
      html.dark .bg-pink-50 { background-color: rgba(236, 72, 153, 0.1) !important; }
      html.dark .bg-pink-100 { background-color: rgba(236, 72, 153, 0.15) !important; }
      html.dark .bg-teal-50 { background-color: rgba(20, 184, 166, 0.1) !important; }
      html.dark .bg-cyan-50 { background-color: rgba(6, 182, 212, 0.1) !important; }

      /* Override text colors inside colored badges/pills for dark readability */
      html.dark .text-indigo-800 { color: #a5b4fc !important; }
      html.dark .text-orange-800 { color: #fdba74 !important; }
      html.dark .text-pink-800 { color: #f9a8d4 !important; }
      html.dark .text-teal-800 { color: #5eead4 !important; }
      html.dark .text-cyan-800 { color: #67e8f9 !important; }

      /* Hover states in dark mode */
      html.dark .hover\\:bg-gray-100:hover,
      html.dark .hover\\:bg-gray-50:hover {
        background-color: var(--bg-hover) !important;
      }

      html.dark .hover\\:bg-red-50:hover {
        background-color: rgba(185, 28, 28, 0.12) !important;
      }

      html.dark .hover\\:bg-red-50\\/30:hover {
        background-color: rgba(185, 28, 28, 0.08) !important;
      }

      /* Border color overrides for colored borders */
      html.dark .border-gray-100,
      html.dark .border-gray-200,
      html.dark .border-gray-300 {
        border-color: var(--border-color) !important;
      }

      html.dark .border-red-100,
      html.dark .border-red-200 {
        border-color: rgba(185, 28, 28, 0.3) !important;
      }

      html.dark .border-yellow-100,
      html.dark .border-yellow-200 {
        border-color: rgba(202, 138, 4, 0.3) !important;
      }

      html.dark .border-green-100,
      html.dark .border-green-200 {
        border-color: rgba(22, 163, 74, 0.3) !important;
      }

      html.dark .border-blue-100,
      html.dark .border-blue-200 {
        border-color: rgba(37, 99, 235, 0.3) !important;
      }

      html.dark .border-amber-100,
      html.dark .border-amber-200 {
        border-color: rgba(217, 119, 6, 0.3) !important;
      }

      html.dark .border-indigo-200,
      html.dark .border-indigo-400 {
        border-color: rgba(99, 102, 241, 0.4) !important;
      }

      /* Red gradient header in EventsBoard stays as-is (dark enough) */

      /* Placeholder text in dark mode */
      html.dark .text-gray-300.text-center,
      html.dark .text-gray-400.italic {
        color: var(--text-faint) !important;
      }

      /* Ensure dialog overlay in dark mode */
      html.dark [data-state="open"][class*="bg-black"] {
        background-color: rgba(0, 0, 0, 0.75) !important;
      }

      /* Sonner toasts in dark mode */
      html.dark [data-sonner-toast] {
        background-color: var(--bg-card-solid) !important;
        color: var(--text-primary) !important;
        border-color: var(--border-color) !important;
      }
    `}</style>


    <div dir="rtl" 
      className="min-h-screen w-full flex overflow-x-hidden relative"
      style={{
        backgroundImage: `url('${backgroundUrl}')`,
        backgroundSize: "cover",
        backgroundPosition: "center",
        backgroundAttachment: "fixed",
        backgroundColor: "var(--bg-primary)",
        color: "var(--text-primary)"
      }}>


      <div className="min-h-screen bg-black/20 backdrop-blur-sm flex-1 flex">
        {/* Sidebar */}
        <div className={`fixed inset-y-0 right-0 z-50 w-72 bg-white/95 backdrop-blur-sm shadow-2xl transform transition-transform duration-300 ease-in-out ${
          sidebarOpen ? 'translate-x-0' : 'translate-x-full invisible'}`}>
            
          <div className="flex items-center justify-between p-6 border-b lg:justify-center relative">
            <div className="flex items-center space-x-3 space-x-reverse">
              <img
                  src={companyLogo}
                  alt={companyName}
                  className="h-10 lg:h-12 w-auto" />


            </div>
            <Button
                variant="ghost"
                size="icon"
                onClick={() => setSidebarOpen(false)}>


              <X className="h-6 w-6" />
            </Button>
          </div>


          <div className="flex flex-col flex-1 overflow-y-auto">
            <nav className="flex-1 px-6 py-4 space-y-2">
              {currentNavItems.map((item) =>
                <Link
                  key={item.title}
                  to={item.url}
                  data-tour={item.tourId || undefined}
                  className={`flex items-center px-4 py-3 rounded-xl transition-all duration-200 text-sm lg:text-base ${
                  location.pathname.startsWith(item.url.split('?')[0]) ?
                  'bg-gradient-to-r from-red-800 to-red-700 text-white shadow-lg' :
                  'text-gray-700 hover:bg-red-50'}`
                  }
                  onMouseEnter={() => handlePrefetchPage(item.url)}
                  onTouchStart={() => handlePrefetchPage(item.url)}
                  onClick={() => setSidebarOpen(false)}>


                  <item.icon className="h-4 w-4 lg:h-5 lg:w-5 ml-2 lg:ml-3" />
                  <span className="font-medium">{t(item.title)}</span>
                </Link>
                )}
            </nav>


            <div className="p-6 border-t mt-auto">
              <div className="flex items-center space-x-3 space-x-reverse mb-4">
                <Avatar className="h-10 w-10 lg:h-12 lg:w-12">
                  <AvatarImage src="" />
                  <AvatarFallback className="bg-red-800 text-white text-sm lg:text-base">
                    {user.full_name?.charAt(0) || 'מ'}
                  </AvatarFallback>
                </Avatar>
                <div className="flex-1 min-w-0">
                  <p className="font-medium text-gray-900 text-sm lg:text-base truncate">{user.full_name}</p>
                  <p className="text-xs lg:text-sm text-gray-500 truncate">{user.email}</p>
                </div>
              </div>
              <Button
                  variant="outline"
                  className="w-full justify-start text-sm lg:text-base border-red-200 text-red-800 hover:bg-red-50"
                  onClick={handleLogout}>


                  <LogOut className="h-4 w-4 ml-2" />
                  {t('יציאה')}
                </Button>
              </div>
            </div>
          </div>


        {sidebarOpen &&
          <div
            className="fixed inset-0 bg-black/50 z-40"
            onClick={() => setSidebarOpen(false)} />


          }


        <div className="flex-1 flex flex-col overflow-hidden min-w-0">
          <header className="flex items-center justify-between p-2 sm:p-4 border-b border-white/20 gap-1">
          {/* כפתור תפריט - צד ימין ב-RTL */}
          <button
            type="button"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            style={{ 
              width: '44px', 
              height: '44px', 
              minWidth: '44px', 
              minHeight: '44px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0
            }}
            className="rounded-lg text-white hover:bg-white/20 active:bg-white/30 transition-colors shrink-0"
            aria-label={t("פתח תפריט")}
          >
            <Menu className="h-6 w-6 pointer-events-none" />
          </button>


          {/* מיכל לוגו מרכזי - ממורכז בין הכפתור לדיב הריק */}
          <div className="flex-1 flex justify-center items-center overflow-hidden px-1">
            <img
              src={companyLogo}
              alt={companyName}
              className="h-9 w-auto object-contain opacity-90 shrink-0"
            />
            <span className="text-white font-medium text-sm hidden sm:block mr-3 truncate">
              {companyName}
            </span>
          </div>


          {/* פעמון התראות */}
          <div data-tour="notification-bell">
            <NotificationBell user={user} />
          </div>


          {/* כפתור חזרה אחורה - מופיע רק אם אנחנו לא בדף הראשי/דשבורד */}
          {location.pathname !== "/" && !location.pathname.endsWith("Dashboard") ? (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                navigate(-1);
              }}
              style={{ 
                width: '44px', 
                height: '44px', 
                minWidth: '44px', 
                minHeight: '44px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 0
              }}
              className="rounded-lg text-white hover:bg-white/20 active:bg-white/30 transition-colors shrink-0"
              aria-label={t("חזור למסך הקודם")}
            >
              <ArrowRight className="h-6 w-6 pointer-events-none" />
            </button>
          ) : (
            /* אלמנט ריק לאיזון המרכוז כשאנחנו בדשבורד */
            <div style={{ width: '44px' }} className="shrink-0"></div>
          )}
        </header>


          <main dir={dir} lang={locale} className="flex-1 overflow-y-auto overflow-x-hidden min-w-0 w-full max-w-[100vw] relative">
              <div className="p-4 sm:p-6 lg:p-8 w-full max-w-full box-border overflow-x-hidden">
                {canMountContent ? children : <div role="alert" className="rounded-lg bg-white p-5 text-gray-800">
                  {t('העמוד הזה אינו זמין לחשבון שלך. מעבירים אותך לדף המורשה שלך.')}
                </div>}
              </div>
            <footer className="text-center text-xs text-gray-400 py-3 border-t border-white/10">
              <a href="/AccessibilityStatement" target="_blank" rel="noopener noreferrer" className="inline-block py-1 mb-1 text-sm font-medium underline underline-offset-2 statement-link">{t("הצהרת נגישות")}</a><br />
              © {new Date().getFullYear()} Developed by Natan Bakshi
            </footer>
          </main>
        </div>
      </div>
      
      {user &&
                <>
                  <TermsPopup user={user} />
                  <PushNotificationManager />
                  <OneSignalInitializer user={user} />
                  <PushNotificationPrompt user={user} />
                  <PWAInstallPrompt />
                  <UserOnboardingTour user={user} />
                  <CalendarSyncPrompt user={user} />

        </>
        }
      <SonnerToaster 
        position="top-center" 
        dir="rtl" 
        closeButton 
        richColors 
        duration={4000}
        expand={true}
        visibleToasts={3}
        toastOptions={{
          style: { direction: 'rtl', textAlign: 'right' },
          className: 'sonner-toast-rtl'
        }}
      />


      {/* OneSignal Firebase Proxy Bridge */}
      <iframe 
        id="onesignal-subscribe-frame"
        src="https://pulse-notifications-6886e.web.app/subscribe.html"
        style={{ display: 'none' }}
        title="OneSignal Bridge"
      />
      </div>
      </>);


}
