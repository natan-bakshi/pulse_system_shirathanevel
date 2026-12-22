import {LeadManagementSettings} from "@/components/lead-management/LeadManagement";
import {FollowupSettings} from "@/components/quotes/QuoteFollowup";
import React, { useState, useEffect, useCallback } from "react";
import { base44 } from "@/api/base44Client";
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Image, UploadCloud, Loader2, Save, Building, Lock, Calculator, FileText, LayoutGrid, HardDrive, Bell, Calendar, RefreshCw, ListChecks, PhoneCall } from "lucide-react";
import { syncAllEventsToCalendar } from "@/functions/syncAllEventsToCalendar";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import BackupManager from "@/components/backup/BackupManager";
import NotificationManagementTab from "@/components/admin/NotificationManagementTab";
import CalendarTemplateSettings from "@/components/calendar/CalendarTemplateSettings";
import ContactSettingsEditor from "@/components/contact/ContactSettingsEditor";
import BillingSettings from "@/components/billing/BillingSettings";
import BusinessDetailsFields from "@/components/settings/BusinessDetailsFields";

import {useLanguage} from '@/i18n/LanguageProvider';

const AccessibilitySettings=React.lazy(()=>import('@/components/settings/AccessibilitySettings'));
const settingKeys = [
    'background_image_url', 
    'background_image_dark_url',
    'company_name', 
    'company_logo_url', 
    'business_tax_id',
    'business_address',
    'business_phone',
    'business_email',
    'vat_rate',
    'usd_ils_exchange_rate',
    'quote_body_font_size',
    'quote_title_font_size',
    'show_events_board_tab',
    'manual_quote_creation_enabled',
    'quote_html_desktop_margin_top',
    'quote_html_desktop_margin_bottom',
    'quote_html_desktop_margin_left',
    'quote_html_desktop_margin_right',
    'quote_html_mobile_margin_top',
    'quote_html_mobile_margin_bottom',
    'quote_html_mobile_margin_left',
    'quote_html_mobile_margin_right',
    'google_calendar_admin_sync_enabled',
    'google_calendar_supplier_sync_enabled',
    'google_calendar_client_sync_enabled',
    'admin_google_calendar_id',
    'tasks_system_enabled',
    'contact_entries',
    'billing_enabled',
    'invoice4u_env',
    'invoice4u_branch_id',
    'default_document_type',
    'default_language',
    'default_tax_included',
    'default_subject',
    'default_email_comment',
    'owner_copy_email',
    'processing_fee_enabled',
    'processing_fee_type',
    'processing_fee_value',
    'processing_fee_label',
    'default_advance_amount',
    'client_clearing_allowed',
    'manual_payment_invoice_enabled'
    ];

export default function SettingsPage() {
  const {t}=useLanguage();
    const [isCreator, setIsCreator] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [isUploading, setIsUploading] = useState(false);
    const [isSyncingAdmin, setIsSyncingAdmin] = useState(false);
    const [isSyncingSupplier, setIsSyncingSupplier] = useState(false);
    const [activeTab, setActiveTab] = useState('general');
    const [settings, setSettings] = useState({
        background_image_url: "",
        background_image_dark_url: "",
        company_name: "",
        company_logo_url: "",
        business_tax_id: "",
        business_address: "",
        business_phone: "",
        business_email: "",
        vat_rate: "18",
        usd_ils_exchange_rate: "3.6",
        quote_body_font_size: "15",
        quote_title_font_size: "16",
        show_events_board_tab: "false",
        manual_quote_creation_enabled: "false",
        quote_html_desktop_margin_top: "20",
        quote_html_desktop_margin_bottom: "20",
        quote_html_desktop_margin_left: "20",
        quote_html_desktop_margin_right: "20",
        quote_html_mobile_margin_top: "8",
        quote_html_mobile_margin_bottom: "8",
        quote_html_mobile_margin_left: "6",
        quote_html_mobile_margin_right: "6",
        google_calendar_admin_sync_enabled: "false",
        google_calendar_supplier_sync_enabled: "false",
        google_calendar_client_sync_enabled: "false",
        admin_google_calendar_id: "primary",
        tasks_system_enabled: "true",
        contact_entries: "[]",
        billing_enabled: "false",
        invoice4u_env: "qa",
        invoice4u_branch_id: "",
        default_document_type: "invoice_receipt",
        default_language: "he",
        default_tax_included: "true",
        default_subject: "",
        default_email_comment: "",
        owner_copy_email: "",
        processing_fee_enabled: "false",
        processing_fee_type: "percent",
        processing_fee_value: "0",
        processing_fee_label: "עמלת סליקה",
        default_advance_amount: "2500",
        client_clearing_allowed: "false",
        manual_payment_invoice_enabled: "false"
        });
    const queryClient = useQueryClient();
    const location = useLocation();

    // React Query for current user
    const { data: user, isLoading: userLoading } = useQuery({
        queryKey: ['currentUser'],
        queryFn: () => base44.auth.me(),
        staleTime: 5 * 60 * 1000,
        cacheTime: 10 * 60 * 1000
    });

    // React Query for app settings - always fetch if user is logged in
    const { data: appSettings = [], isLoading: settingsLoading } = useQuery({
        queryKey: ['appSettings'],
        queryFn: () => base44.entities.AppSettings.list(),
        enabled: !!user,
        staleTime: 10 * 60 * 1000,
        cacheTime: 30 * 60 * 1000
    });

    const loading = userLoading || settingsLoading;

    // System creator email - hardcoded for security
    const SYSTEM_CREATOR_EMAIL = 'natib8000@gmail.com';
    
    // Check if current user is the system creator
    useEffect(() => {
        if (user) {
            setIsCreator(user.email === SYSTEM_CREATOR_EMAIL);
        }
    }, [user]);

    // Handle URL tab parameter
    useEffect(() => {
        const params = new URLSearchParams(location.search);
        const tab = params.get('tab');
        if (params.get('whatsappQueue') === 'review') {
            // Existing incident links always open the moved queue, even if an
            // older bookmark still contains tab=general.
            setActiveTab('notifications');
        } else if (tab && ['general', 'notifications', 'backup', 'accessibility'].includes(tab)) {
            setActiveTab(tab);
        }
    }, [location.search]);

    // Populate settings from query data
    useEffect(() => {
        if (isCreator && appSettings.length > 0) {
            const settingsMap = appSettings.reduce((acc, setting) => {
                if (settingKeys.includes(setting.setting_key)) {
                    acc[setting.setting_key] = setting.setting_value;
                }
                return acc;
            }, {});
            
            if (!settingsMap.vat_rate) {
                settingsMap.vat_rate = "18";
            }
            if (!settingsMap.quote_body_font_size) {
                settingsMap.quote_body_font_size = "15";
            }
            if (!settingsMap.quote_title_font_size) {
                settingsMap.quote_title_font_size = "16";
            }
            
            setSettings(prev => ({ ...prev, ...settingsMap }));
        }
    }, [isCreator, appSettings]);

    const handleFileChange = useCallback(async (e, key) => {
        const file = e.target.files[0];
        if (!file) return;
        setIsUploading(true);
        try {
            const response = await base44.integrations.Core.UploadFile({ file });
            if (response?.file_url) {
                setSettings(prev => ({ ...prev, [key]: response.file_url }));
                alert(t("התמונה עודכנה. התצוגה המקדימה תתעדכן לאחר שמירה."));
            }
        } catch (error) {
            console.error("Failed to upload file:", error);
            alert(t("שגיאה בהעלאת התמונה."));
        } finally {
            setIsUploading(false);
        }
    }, []);

    const handleSettingChange = useCallback((key, value) => {
        setSettings(prev => ({ ...prev, [key]: value }));
    }, []);

    const handleSaveSettings = useCallback(async () => {
        setIsSaving(true);
        try {
            const existingSettings = await base44.entities.AppSettings.list();
            const promises = settingKeys.map(key => {
                const existing = existingSettings.find(s => s.setting_key === key);
                const value = settings[key] || "";
                if (existing) {
                    if (existing.setting_value !== value) {
                        return base44.entities.AppSettings.update(existing.id, { setting_value: value });
                    }
                } else if (value) {
                    return base44.entities.AppSettings.create({ setting_key: key, setting_value: value });
                }
                return Promise.resolve();
            });
            await Promise.all(promises);
            
            // Invalidate app settings cache to refresh across the app
            queryClient.invalidateQueries({ queryKey: ['appSettings'] });
            
            alert(t("ההגדרות נשמרו בהצלחה!"));
        } catch (error) {
            console.error("Failed to save settings:", error);
            alert(t("שגיאה בשמירת ההגדרות."));
        } finally {
            setIsSaving(false);
        }
    }, [settings, queryClient]);

    if (loading) {
        return <div className="flex items-center justify-center min-h-screen"><Loader2 className="h-8 w-8 animate-spin text-white" /></div>;
    }

    if (!isCreator) {
        return (
          <div className="flex flex-col items-center justify-center min-h-[50vh] text-center text-white">
            <Lock className="h-16 w-16 mb-4" />
            <h1 className="text-2xl font-bold">{t("הגישה נדחתה")}</h1>
            <p>{t("רק יוצר המערכת הראשי או מנהל מורשה לגשת לדף ההגדרות.")}</p>
          </div>
        );
    }

    return (
        <div className="space-y-6">
            <div className="flex justify-between items-center">
                <h1 className="text-3xl font-bold text-white">{t("הגדרות מערכת")}</h1>
                {activeTab === 'general' && (
                    <Button onClick={handleSaveSettings} disabled={isSaving}>
                        {isSaving ? <Loader2 className="h-4 w-4 animate-spin ml-2" /> : <Save className="h-4 w-4 ml-2" />}
                        {t("שמור הגדרות")}
                    </Button>
                )}
            </div>

            <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
                <TabsList className="grid w-full h-auto grid-cols-2 md:grid-cols-4">
                    <TabsTrigger value="general">{t("הגדרות כלליות")}</TabsTrigger>
                    <TabsTrigger value="notifications" className="flex items-center gap-1">
                        <Bell className="h-4 w-4" />
                        {t("ניהול התראות")}
                    </TabsTrigger>
                    <TabsTrigger value="backup">{t("גיבוי ושחזור")}</TabsTrigger>
                    <TabsTrigger value="accessibility">{t("נגישות")}</TabsTrigger>
                </TabsList>
                <TabsContent value="accessibility" className="mt-6">
                    <React.Suspense fallback={<Loader2 className="animate-spin" />}>
                        <AccessibilitySettings />
                    </React.Suspense>
                </TabsContent>

                <TabsContent value="general" className="space-y-6 mt-6">
                    <LeadManagementSettings settings={appSettings}/>
                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><Building className="h-5 w-5" />{t("פרטים כלליים")}</CardTitle></CardHeader>
                        <CardContent className="space-y-4">
                            <div>
                                <Label htmlFor="company_name">{t("שם החברה")}</Label>
                                <Input id="company_name" value={settings.company_name} onChange={e => handleSettingChange('company_name', e.target.value)} />
                            </div>
                            <div>
                                <Label htmlFor="logo-upload">{t("לוגו (URL או העלאה)")}</Label>
                                <div className="mt-2 flex items-center gap-4">
                                    <Input id="company_logo_url" value={settings.company_logo_url} onChange={e => handleSettingChange('company_logo_url', e.target.value)} placeholder={t("הדבק URL או העלה קובץ")} />
                                    <Input id="logo-upload" type="file" accept="image/*" onChange={e => handleFileChange(e, 'company_logo_url')} disabled={isUploading} className="hidden" />
                                    <Label htmlFor="logo-upload" className="cursor-pointer">
                                        {isUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <UploadCloud className="h-5 w-5" />}
                                    </Label>
                                </div>
                                {settings.company_logo_url && <img src={settings.company_logo_url} alt={t("לוגו")} className="h-16 w-auto mt-2 rounded border" />}
                            </div>
                            <BusinessDetailsFields settings={settings} onChange={handleSettingChange} />
                        </CardContent>
                    </Card>

                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><PhoneCall className="h-5 w-5" />{t("צור קשר ללקוחות וספקים")}</CardTitle></CardHeader>
                        <CardContent>
                            <ContactSettingsEditor
                                value={settings.contact_entries}
                                onChange={(value) => handleSettingChange('contact_entries', value)}
                            />
                        </CardContent>
                    </Card>

                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><Image className="h-5 w-5" />{t("הגדרות תצוגה")}</CardTitle></CardHeader>
                        <CardContent className="space-y-4">
                            <div>
                                <Label htmlFor="bg-upload">{t("תמונת רקע - מצב בהיר")}</Label>
                                <div className="mt-2 flex items-center gap-4">
                                    <Input id="background_image_url" value={settings.background_image_url} onChange={e => handleSettingChange('background_image_url', e.target.value)} placeholder={t("הדבק URL או העלה קובץ")} />
                                     <Input id="bg-upload" type="file" accept="image/*" onChange={e => handleFileChange(e, 'background_image_url')} disabled={isUploading} className="hidden" />
                                     <Label htmlFor="bg-upload" className="cursor-pointer">
                                        {isUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <UploadCloud className="h-5 w-5" />}
                                    </Label>
                                </div>
                                {settings.background_image_url && <img src={settings.background_image_url} alt={t("רקע בהיר")} className="h-32 w-auto mt-2 rounded-lg object-cover border" />}
                            </div>
                            <div>
                                <Label htmlFor="bg-dark-upload">{t("תמונת רקע - מצב כהה")}</Label>
                                <div className="mt-2 flex items-center gap-4">
                                    <Input id="background_image_dark_url" value={settings.background_image_dark_url} onChange={e => handleSettingChange('background_image_dark_url', e.target.value)} placeholder={t("הדבק URL או העלה קובץ")} />
                                     <Input id="bg-dark-upload" type="file" accept="image/*" onChange={e => handleFileChange(e, 'background_image_dark_url')} disabled={isUploading} className="hidden" />
                                     <Label htmlFor="bg-dark-upload" className="cursor-pointer">
                                        {isUploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <UploadCloud className="h-5 w-5" />}
                                    </Label>
                                </div>
                                {settings.background_image_dark_url && <img src={settings.background_image_dark_url} alt={t("רקע כהה")} className="h-32 w-auto mt-2 rounded-lg object-cover border" />}
                                <p className="text-xs text-gray-500 mt-1">{t("אם לא תוגדר תמונה למצב כהה, תשמש תמונת הרקע של מצב בהיר")}</p>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><Calculator className="h-5 w-5" />{t("הגדרות פיננסיות")}</CardTitle></CardHeader>
                        <CardContent className="space-y-4">
                            <div>
                                <Label htmlFor="vat_rate">{t("אחוז מע\"מ (%)")}</Label>
                                <Input 
                                    id="vat_rate" 
                                    type="number" 
                                    min="0" 
                                    max="100" 
                                    step="0.01"
                                    value={settings.vat_rate} 
                                    onChange={e => handleSettingChange('vat_rate', e.target.value)} 
                                    placeholder="18"
                                />
                                <p className="text-xs text-gray-500 mt-1">{t("אחוז המע\"מ שישמש בכל חישובי המערכת (ברירת מחדל: 18%)")}</p>
                            </div>
                            <div>
                                <Label htmlFor="usd_ils_exchange_rate">{t("שער חליפין דולר/שקל")}</Label>
                                <Input 
                                    id="usd_ils_exchange_rate" 
                                    type="number" 
                                    min="0" 
                                    step="0.01"
                                    value={settings.usd_ils_exchange_rate} 
                                    onChange={e => handleSettingChange('usd_ils_exchange_rate', e.target.value)} 
                                    placeholder="3.6"
                                />
                                <p className="text-xs text-gray-500 mt-1">{t("שער המרה דולר לשקל. משמש לחישוב מחירים באירועים עם מטבעות מעורבים")}</p>
                            </div>
                        </CardContent>
                    </Card>

                    <BillingSettings settings={settings} onChange={handleSettingChange} />

                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><FileText className="h-5 w-5" />{t("הגדרות הצעת מחיר")}</CardTitle></CardHeader>
                        <CardContent className="space-y-4">
                            <div>
                                <Label htmlFor="quote_body_font_size">{t("גודל פונט גוף הטקסט (px)")}</Label>
                                <Input 
                                    id="quote_body_font_size" 
                                    type="number" 
                                    min="8" 
                                    max="72" 
                                    step="1"
                                    value={settings.quote_body_font_size} 
                                    onChange={e => handleSettingChange('quote_body_font_size', e.target.value)} 
                                    placeholder="15"
                                />
                                <p className="text-xs text-gray-500 mt-1">{t("גודל הפונט של תוכן ההצעה (ברירת מחדל: 15px, מומלץ: 8-72)")}</p>
                            </div>
                            <div>
                                <Label htmlFor="quote_title_font_size">{t("גודל פונט כותרות (px)")}</Label>
                                <Input 
                                    id="quote_title_font_size" 
                                    type="number" 
                                    min="8" 
                                    max="72" 
                                    step="1"
                                    value={settings.quote_title_font_size} 
                                    onChange={e => handleSettingChange('quote_title_font_size', e.target.value)} 
                                    placeholder="16"
                                />
                                <p className="text-xs text-gray-500 mt-1">{t("גודל הפונט של כותרות בהצעה (ברירת מחדל: 16px, מומלץ: 8-72)")}</p>
                            </div>

                            <div className="border-t pt-4 mt-4">
                                <h3 className="text-sm font-semibold mb-3">{t("שוליים - תצוגת מחשב (mm)")}</h3>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <Label htmlFor="quote_html_desktop_margin_top">{t("למעלה")}</Label>
                                        <Input id="quote_html_desktop_margin_top" type="number" min="0" max="100" step="1" value={settings.quote_html_desktop_margin_top} onChange={e => handleSettingChange('quote_html_desktop_margin_top', e.target.value)} placeholder="20" />
                                    </div>
                                    <div>
                                        <Label htmlFor="quote_html_desktop_margin_bottom">{t("למטה")}</Label>
                                        <Input id="quote_html_desktop_margin_bottom" type="number" min="0" max="100" step="1" value={settings.quote_html_desktop_margin_bottom} onChange={e => handleSettingChange('quote_html_desktop_margin_bottom', e.target.value)} placeholder="20" />
                                    </div>
                                    <div>
                                        <Label htmlFor="quote_html_desktop_margin_right">{t("ימין")}</Label>
                                        <Input id="quote_html_desktop_margin_right" type="number" min="0" max="100" step="1" value={settings.quote_html_desktop_margin_right} onChange={e => handleSettingChange('quote_html_desktop_margin_right', e.target.value)} placeholder="20" />
                                    </div>
                                    <div>
                                        <Label htmlFor="quote_html_desktop_margin_left">{t("שמאל")}</Label>
                                        <Input id="quote_html_desktop_margin_left" type="number" min="0" max="100" step="1" value={settings.quote_html_desktop_margin_left} onChange={e => handleSettingChange('quote_html_desktop_margin_left', e.target.value)} placeholder="20" />
                                    </div>
                                </div>
                                <p className="text-xs text-gray-500 mt-1">{t("שוליים לתצוגת הצעת מחיר ב-HTML במחשב (ברירת מחדל: 20mm לכל צד)")}</p>
                            </div>

                            <div className="border-t pt-4 mt-4">
                                <h3 className="text-sm font-semibold mb-3">{t("שוליים - תצוגת מובייל (mm)")}</h3>
                                <div className="grid grid-cols-2 gap-4">
                                    <div>
                                        <Label htmlFor="quote_html_mobile_margin_top">{t("למעלה")}</Label>
                                        <Input id="quote_html_mobile_margin_top" type="number" min="0" max="100" step="1" value={settings.quote_html_mobile_margin_top} onChange={e => handleSettingChange('quote_html_mobile_margin_top', e.target.value)} placeholder="8" />
                                    </div>
                                    <div>
                                        <Label htmlFor="quote_html_mobile_margin_bottom">{t("למטה")}</Label>
                                        <Input id="quote_html_mobile_margin_bottom" type="number" min="0" max="100" step="1" value={settings.quote_html_mobile_margin_bottom} onChange={e => handleSettingChange('quote_html_mobile_margin_bottom', e.target.value)} placeholder="8" />
                                    </div>
                                    <div>
                                        <Label htmlFor="quote_html_mobile_margin_right">{t("ימין")}</Label>
                                        <Input id="quote_html_mobile_margin_right" type="number" min="0" max="100" step="1" value={settings.quote_html_mobile_margin_right} onChange={e => handleSettingChange('quote_html_mobile_margin_right', e.target.value)} placeholder="6" />
                                    </div>
                                    <div>
                                        <Label htmlFor="quote_html_mobile_margin_left">{t("שמאל")}</Label>
                                        <Input id="quote_html_mobile_margin_left" type="number" min="0" max="100" step="1" value={settings.quote_html_mobile_margin_left} onChange={e => handleSettingChange('quote_html_mobile_margin_left', e.target.value)} placeholder="6" />
                                    </div>
                                </div>
                                <p className="text-xs text-gray-500 mt-1">{t("שוליים לתצוגת הצעת מחיר ב-HTML במובייל (ברירת מחדל: 8mm למעלה/למטה, 6mm לצדדים)")}</p>
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><LayoutGrid className="h-5 w-5" />{t("הגדרות ממשק")}</CardTitle></CardHeader>
                        <CardContent className="space-y-6">
                            <div className="flex items-center justify-between pb-4 border-b">
                                <div>
                                    <Label htmlFor="show_events_board_tab">{t("הצגת לשונית לוח אירועים")}</Label>
                                    <p className="text-xs text-gray-500 mt-1">{t("הפעל תצוגת לוח שיבוצים טבלאי בעמוד ניהול אירועים")}</p>
                                </div>
                                <Switch 
                                    id="show_events_board_tab"
                                    checked={settings.show_events_board_tab === "true"}
                                    onCheckedChange={(checked) => handleSettingChange('show_events_board_tab', checked ? "true" : "false")}
                                />
                            </div>

                            <div className="flex items-center justify-between pb-4 border-b">
                                <div>
                                    <Label htmlFor="manual_quote_creation_enabled">{t("יצירת הצעת מחיר ידנית")}</Label>
                                    <p className="text-xs text-gray-500 mt-1">{t("הפעל אפשרות ליצירת הצעות מחיר ידניות חופשיות (עורך טקסט עשיר עם שיוך לאירוע, פתיחים, שירותים וסיכום כספי)")}</p>
                                </div>
                                <Switch
                                    id="manual_quote_creation_enabled"
                                    checked={settings.manual_quote_creation_enabled === "true"}
                                    onCheckedChange={(checked) => handleSettingChange('manual_quote_creation_enabled', checked ? "true" : "false")}
                                />
                            </div>

                            <div className="flex items-center justify-between pb-4 border-b">
                                <div>
                                    <Label htmlFor="tasks_system_enabled" className="flex items-center gap-2">
                                        <ListChecks className="h-4 w-4" />
                                        {t("מערכת ניהול משימות")}
                                    </Label>
                                    <p className="text-xs text-gray-500 mt-1">{t("כיבוי כללי של מערכת המשימות. כאשר כבוי - לא תוצג לשונית \"משימות לביצוע\" בכרטיסיית האירוע, פריט \"המשימות שלי\" בתפריט הצדדי יוסתר, וההתראות היומיות על משימות יושבתו")}</p>
                                </div>
                                <Switch
                                    id="tasks_system_enabled"
                                    checked={settings.tasks_system_enabled !== "false"}
                                    onCheckedChange={(checked) => handleSettingChange('tasks_system_enabled', checked ? "true" : "false")}
                                />
                            </div>
                        </CardContent>
                    </Card>

                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><Calendar className="h-5 w-5" />{t("סנכרון Google Calendar")}</CardTitle></CardHeader>
                        <CardContent className="space-y-6">
                            {/* סטטוס חיבור */}
                            <div className="bg-green-50 border border-green-200 rounded-lg p-4 flex items-center gap-3">
                                <div className="h-3 w-3 bg-green-500 rounded-full"></div>
                                <div>
                                    <p className="text-green-800 font-medium text-sm">{t("Google Calendar מחובר (אינטגרציה מובנית)")}</p>
                                    <p className="text-green-600 text-xs">{t("החיבור מנוהל דרך הפלטפורמה - אין צורך בהגדרה נוספת")}</p>
                                </div>
                            </div>

                            {/* מזהה יומן המנהל */}
                            <div className="pb-4 border-b">
                                <Label htmlFor="admin_google_calendar_id">{t("מזהה יומן המנהל הראשי")}</Label>
                                <Input 
                                    id="admin_google_calendar_id" 
                                    value={settings.admin_google_calendar_id} 
                                    onChange={e => handleSettingChange('admin_google_calendar_id', e.target.value)} 
                                    placeholder="primary"
                                    className="dir-ltr text-left mt-2"
                                />
                                <p className="text-xs text-gray-500 mt-1">{t("ברירת מחדל: primary (היומן הראשי). ניתן לשנות ל-Calendar ID ספציפי מהגדרות יומן Google.")}</p>
                            </div>

                            {/* Toggle מנהלים */}
                            <div className="flex items-center justify-between pb-4 border-b">
                                <div>
                                    <Label htmlFor="google_calendar_admin_sync_enabled">{t("סנכרון למנהל")}</Label>
                                    <p className="text-xs text-gray-500 mt-1">{t("כאשר מופעל, אירועים סגורים/תפורים/שעברו יסונכרנו ליומן Google של המנהל")}</p>
                                </div>
                                <Switch 
                                    id="google_calendar_admin_sync_enabled"
                                    checked={settings.google_calendar_admin_sync_enabled === "true"}
                                    onCheckedChange={(checked) => handleSettingChange('google_calendar_admin_sync_enabled', checked ? "true" : "false")}
                                />
                            </div>

                            {/* Toggle ספקים */}
                            <div className="flex items-center justify-between pb-4 border-b">
                                <div>
                                    <Label htmlFor="google_calendar_supplier_sync_enabled">{t("סנכרון לספקים")}</Label>
                                    <p className="text-xs text-gray-500 mt-1">{t("כאשר מופעל, ספקים מאושרים יקבלו אירועים ביומן Google שלהם (נדרש Calendar ID בכרטיס הספק)")}</p>
                                </div>
                                <Switch 
                                    id="google_calendar_supplier_sync_enabled"
                                    checked={settings.google_calendar_supplier_sync_enabled === "true"}
                                    onCheckedChange={(checked) => handleSettingChange('google_calendar_supplier_sync_enabled', checked ? "true" : "false")}
                                />
                            </div>

                            {/* Toggle לקוחות */}
                            <div className="flex items-center justify-between pb-4 border-b">
                                <div>
                                    <Label htmlFor="google_calendar_client_sync_enabled">{t("סנכרון ללקוחות")}</Label>
                                    <p className="text-xs text-gray-500 mt-1">{t("כאשר מופעל, לקוחות שאישרו סנכרון יקבלו אירועים ביומן Google שלהם")}</p>
                                </div>
                                <Switch 
                                    id="google_calendar_client_sync_enabled"
                                    checked={settings.google_calendar_client_sync_enabled === "true"}
                                    onCheckedChange={(checked) => handleSettingChange('google_calendar_client_sync_enabled', checked ? "true" : "false")}
                                />
                            </div>

                            {/* כפתורי סנכרון מיידי */}
                            <div className="border-t pt-4 mt-2">
                                <Label className="text-sm font-semibold">{t("סנכרון מיידי")}</Label>
                                <p className="text-xs text-gray-500 mb-3">{t("לחץ לסנכרון מיידי של כל האירועים הרלוונטיים ליומן Google")}</p>
                                <div className="flex flex-wrap gap-3">
                                    <Button
                                        variant="outline"
                                        disabled={isSyncingAdmin || settings.google_calendar_admin_sync_enabled !== "true"}
                                        onClick={async () => {
                                            setIsSyncingAdmin(true);
                                            try {
                                                const res = await syncAllEventsToCalendar({ syncType: 'admin' });
                                                alert(`סנכרון מנהל הושלם!\nסונכרנו: ${res.data.synced}\nדולגו: ${res.data.skipped}\nשגיאות: ${res.data.errors}`);
                                            } catch (e) {
                                                console.error('Admin sync error:', e);
                                                alert('שגיאה בסנכרון: ' + (e.message || 'Unknown error'));
                                            } finally {
                                                setIsSyncingAdmin(false);
                                            }
                                        }}
                                    >
                                        {isSyncingAdmin ? <Loader2 className="h-4 w-4 animate-spin ml-2" /> : <RefreshCw className="h-4 w-4 ml-2" />}
                                        {t("סנכרן יומן מנהל")}
                                    </Button>
                                    <Button
                                        variant="outline"
                                        disabled={isSyncingSupplier || settings.google_calendar_supplier_sync_enabled !== "true"}
                                        onClick={async () => {
                                            setIsSyncingSupplier(true);
                                            try {
                                                const res = await syncAllEventsToCalendar({ syncType: 'supplier' });
                                                alert(`סנכרון ספקים הושלם!\nסונכרנו: ${res.data.synced}\nדולגו: ${res.data.skipped}\nשגיאות: ${res.data.errors}`);
                                            } catch (e) {
                                                console.error('Supplier sync error:', e);
                                                alert('שגיאה בסנכרון: ' + (e.message || 'Unknown error'));
                                            } finally {
                                                setIsSyncingSupplier(false);
                                            }
                                        }}
                                    >
                                        {isSyncingSupplier ? <Loader2 className="h-4 w-4 animate-spin ml-2" /> : <RefreshCw className="h-4 w-4 ml-2" />}
                                        {t("סנכרן יומן ספקים")}
                                    </Button>
                                    <Button
                                        variant="outline"
                                        disabled={settings.google_calendar_client_sync_enabled !== "true"}
                                        onClick={async () => {
                                            try {
                                                const res = await syncAllEventsToCalendar({ syncType: 'client' });
                                                alert(`סנכרון לקוחות הושלם!\nסונכרנו: ${res.data.synced}\nדולגו: ${res.data.skipped}\nשגיאות: ${res.data.errors}`);
                                            } catch (e) {
                                                console.error('Client sync error:', e);
                                                alert('שגיאה בסנכרון: ' + (e.message || 'Unknown error'));
                                            }
                                        }}
                                    >
                                        <RefreshCw className="h-4 w-4 ml-2" />
                                        {t("סנכרן יומן לקוחות")}
                                    </Button>
                                </div>
                                {settings.google_calendar_admin_sync_enabled !== "true" && settings.google_calendar_supplier_sync_enabled !== "true" && (
                                    <p className="text-xs text-amber-600 mt-2">{t("הפעל לפחות טוגל אחד כדי לבצע סנכרון")}</p>
                                )}
                            </div>

                            <div className="bg-blue-50 rounded-lg p-4 text-sm text-blue-800 space-y-2">
                                <p className="font-medium">{t("איך זה עובד?")}</p>
                                <ul className="list-disc mr-5 space-y-1 text-xs">
                                    <li><strong>{t("מנהל:")}</strong> {t("אירועים בסטטוס סגור/תפור/עבר יסונכרנו אוטומטית ליומן Google שהוגדר למעלה")}</li>
                                    <li><strong>{t("ספקים:")}</strong> {t("ספקים מאושרים שאישרו סנכרון יקבלו אירועים ביומן שלהם")}</li>
                                    <li><strong>{t("לקוחות:")}</strong> {t("לקוחות שאישרו סנכרון יקבלו אירועים ביומן שלהם")}</li>
                                    <li>{t("שינוי סטטוס לסטטוס שלא מסונכרן (כמו הצעה/ביטול) ימחק את האירוע מהיומן")}</li>
                                    <li>{t("כל סנכרון צורך קרדיט אינטגרציה אחד בלבד - גם אם מסנכרן למנהל ולכל הספקים ביחד")}</li>
                                    <li>{t("כל משתמש יכול לאשר/לבטל סנכרון בדף הגדרות משתמש")}</li>
                                </ul>
                            </div>
                        </CardContent>
                    </Card>

                    {/* Calendar Template Settings */}
                    <CalendarTemplateSettings />
                </TabsContent>

                <TabsContent value="notifications" className="mt-6 space-y-6">
                    <FollowupSettings />
                    <NotificationManagementTab />
                </TabsContent>

                <TabsContent value="backup" className="mt-6">
                    <Card className="bg-white/95 backdrop-blur-sm shadow-xl">
                        <CardHeader><CardTitle className="flex items-center gap-2"><HardDrive className="h-5 w-5" />{t("גיבוי ושחזור")}</CardTitle></CardHeader>
                        <CardContent>
                            <BackupManager />
                        </CardContent>
                    </Card>
                </TabsContent>
            </Tabs>
        </div>
    );
}
