import React, { Suspense } from 'react'
import { Toaster } from "@/components/ui/toaster"
import { QueryClientProvider } from '@tanstack/react-query'
import { queryClientInstance } from '@/lib/query-client'
import NavigationTracker from '@/lib/NavigationTracker'
import { pagesConfig } from './pages.config'
import { BrowserRouter as Router, Route, Routes } from 'react-router-dom';
import PageNotFound from './lib/PageNotFound';
import { AuthProvider, useAuth } from '@/lib/AuthContext';
import UserNotRegisteredError from '@/components/UserNotRegisteredError';
import { LanguageProvider } from '@/i18n/LanguageProvider';

// Loading fallback for lazy-loaded pages
const PageLoadingFallback = () => (
  <div className="flex items-center justify-center min-h-[60vh]">
    <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-red-800"></div>
  </div>
);

const { Pages, Layout, mainPage } = pagesConfig;
const mainPageKey = mainPage ?? Object.keys(Pages)[0];
const MainPage = mainPageKey ? Pages[mainPageKey] : <></>;
const ContactDirectory = React.lazy(() => import('@/pages/ContactDirectory'));
const BarMitzvahCalculator = React.lazy(() => import('@/pages/BarMitzvahCalculator'));
const EventClosing = React.lazy(() => import("@/pages/EventClosing"));
const CopyCode = React.lazy(() => import("@/pages/CopyCode"));
const BillingDashboard = React.lazy(() => import('@/pages/BillingDashboard'));
const ModularQuoteView = React.lazy(() => import('@/pages/ModularQuoteView'));

const LayoutWrapper = ({ children, currentPageName }) => Layout ?
  <Layout currentPageName={currentPageName}>{children}</Layout>
  : <>{children}</>;

const AuthenticatedApp = () => {
  const { isLoadingAuth, isLoadingPublicSettings, authError, navigateToLogin } = useAuth();

  // Show loading spinner while checking app public settings or auth
  if (isLoadingPublicSettings || isLoadingAuth) {
    return (
      <div className="fixed inset-0 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-slate-200 border-t-slate-800 rounded-full animate-spin"></div>
      </div>
    );
  }

  // Handle authentication errors
  if (authError) {
    if (authError.type === 'user_not_registered') {
      return <UserNotRegisteredError />;
    } else if (authError.type === 'auth_required') {
      // Redirect to login automatically
      navigateToLogin();
      return null;
    }
  }

  // Render the main app
  return (
    <Routes>
      <Route path="/" element={
        <LayoutWrapper currentPageName={mainPageKey}>
          <Suspense fallback={<PageLoadingFallback />}>
            <MainPage />
          </Suspense>
        </LayoutWrapper>
      } />
      {Object.entries(Pages).map(([path, Page]) => (
        <Route
          key={path}
          path={`/${path}`}
          element={
            <LayoutWrapper currentPageName={path}>
              <Suspense fallback={<PageLoadingFallback />}>
                <Page />
              </Suspense>
            </LayoutWrapper>
          }
        />
      ))}
      <Route path="/ContactDirectory" element={
        <LayoutWrapper currentPageName="ContactDirectory">
          <Suspense fallback={<PageLoadingFallback />}>
            <ContactDirectory />
          </Suspense>
        </LayoutWrapper>
      } />
      <Route path="/BarMitzvahCalculator" element={
        <LayoutWrapper currentPageName="BarMitzvahCalculator">
          <Suspense fallback={<PageLoadingFallback />}>
            <BarMitzvahCalculator />
          </Suspense>
        </LayoutWrapper>
      } />
      <Route path="/BillingDashboard" element={
        <LayoutWrapper currentPageName="BillingDashboard">
          <Suspense fallback={<PageLoadingFallback />}>
            <BillingDashboard />
          </Suspense>
        </LayoutWrapper>
      } />
      <Route path="*" element={<PageNotFound />} />
    </Routes>
  );
};


const AccessibilityStatement=React.lazy(()=>import('@/components/legal/AccessibilityStatement'));
function App() {
  if(window.location.pathname.replace(/\/$/, '') === '/EventClosing') return <Suspense fallback={<PageLoadingFallback/>}><EventClosing/></Suspense>;
  if(window.location.pathname.replace(/\/$/, '') === '/CopyCode') return <Suspense fallback={<PageLoadingFallback/>}><CopyCode/></Suspense>;

  return (
    <LanguageProvider>
    <Router>
      <Routes>
        <Route path="/AccessibilityStatement" element={<Suspense fallback={<PageLoadingFallback />}><AccessibilityStatement /></Suspense>} />
        <Route path="/ModularQuoteView" element={<Suspense fallback={<PageLoadingFallback />}><ModularQuoteView /></Suspense>} />
        <Route path="/EventClosing" element={<Suspense fallback={<PageLoadingFallback />}><EventClosing /></Suspense>} />
        <Route path="*" element={
          <AuthProvider>
            <QueryClientProvider client={queryClientInstance}>
              <NavigationTracker />
              <AuthenticatedApp />
              <Toaster />
            </QueryClientProvider>
          </AuthProvider>
        } />
      </Routes>
    </Router>
    </LanguageProvider>
  )
}

export default App