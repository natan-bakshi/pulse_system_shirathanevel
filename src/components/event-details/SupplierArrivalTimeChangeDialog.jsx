import React, { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Loader2, Clock, MapPin, UserCheck, UserX, MinusCircle } from 'lucide-react';
import { handleSupplierArrivalTimeChange } from '@/functions/handleSupplierArrivalTimeChange';
import { toast } from 'sonner';
import {useLanguage} from '@/i18n/LanguageProvider';

/**
 * Dialog shown to admin when supplier_arrival_time or supplier_location on a specific EventService was changed
 * AND there are suppliers assigned to that service.
 *
 * Three options (mirrors DateChangeDecisionDialog):
 *  - notify  -> send an update notification to suppliers of THIS service (status reset to 'pending')
 *  - cancel  -> cancel the assignment of all suppliers on THIS service and notify them
 *  - nothing -> only update the time in the system (no notifications, no status changes)
 */
export default function SupplierArrivalTimeChangeDialog({
  open,
  onOpenChange,
  eventServiceId,
  serviceName,
  kind = 'time',
  newValue,
  oldValue,
  onResolved,
}) {
  const {t: uiTranslate}=useLanguage();
  const text = {
    time: { title: uiTranslate("שעת ההתייצבות השתנתה"), saved: uiTranslate("שעת ההתייצבות עודכנה במערכת בלבד"), empty: uiTranslate("שעת האירוע"), icon: Clock },
    location: { title: uiTranslate("מיקום ההתייצבות השתנה"), saved: uiTranslate("מיקום ההתייצבות עודכן במערכת בלבד"), empty: uiTranslate("מיקום האירוע"), icon: MapPin },
    both: { title: uiTranslate("שעת ההתייצבות והמיקום השתנו"), saved: uiTranslate("הפרטים עודכנו במערכת בלבד"), empty: uiTranslate("לפי האירוע"), icon: Clock }
  }[kind];
  const TitleIcon = text.icon;
  const [loadingAction, setLoadingAction] = useState(null); // 'notify' | 'cancel' | 'nothing' | null

  const runMode = async (mode) => {
    if (!eventServiceId) return;
    setLoadingAction(mode);
    try {
      await handleSupplierArrivalTimeChange({ event_service_id: eventServiceId, mode });
      if (mode === 'notify') {
        toast.success(uiTranslate("עדכון השירות הושלם. הודעות WhatsApp שנדרשו נשמרו בתור — מסירה טרם אומתה."));
      } else if (mode === 'cancel') {
        toast.success(uiTranslate("השיבוצים בוטלו. הודעות הביטול שנדרשו נשמרו בתור — מסירה טרם אומתה."));
      } else {
        toast.success(text.saved);
      }
      onResolved?.(mode);
    } catch (error) {
      console.error('Action failed:', error);
      toast.error('שגיאה: ' + (error.message || 'נסה שוב'));
    } finally {
      setLoadingAction(null);
    }
  };

  const isLoading = loadingAction !== null;

  return (
    <Dialog open={open} onOpenChange={(v) => { if (!isLoading) onOpenChange(v); }}>
      <DialogContent
        className="max-w-lg"
        onPointerDownOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-700">
            <TitleIcon className="h-5 w-5" />
            {text.title}
          </DialogTitle>
          <DialogDescription className="text-right pt-2 space-y-2">
            <div>
              {uiTranslate("פרטי ההתייצבות של הספקים השתנו בשירות")} <strong>{serviceName || ''}</strong>.
            </div>
            {(oldValue || newValue) && (
              <div className="text-sm">
                {oldValue && (
                  <>
                    <span className="text-gray-500">{uiTranslate("קודם:")}</span> {oldValue}
                    <span className="mx-2">←</span>
                  </>
                )}
                <span className="text-gray-500">{uiTranslate("חדש:")}</span> {newValue || text.empty}
              </div>
            )}
            <div className="pt-2">
              {uiTranslate("יש ספקים משובצים לשירות זה. מה ברצונך לעשות?")}
            </div>
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-1 gap-3 py-2">
          <Button
            onClick={() => runMode('notify')}
            disabled={isLoading}
            className="bg-green-600 hover:bg-green-700 text-white justify-start h-auto whitespace-normal py-3"
          >
            {loadingAction === 'notify' ? (
              <Loader2 className="h-5 w-5 ml-3 animate-spin" />
            ) : (
              <UserCheck className="h-5 w-5 ml-3" />
            )}
            <div className="text-right">
              <div className="font-semibold">{uiTranslate("שלח עדכון לספקים")}</div>
              <div className="text-xs opacity-90 font-normal">{uiTranslate("תישלח התראת עדכון לספקים והסטטוס שלהם יחזור ל\"ממתין\"")}</div>
            </div>
          </Button>

          <Button
            onClick={() => runMode('cancel')}
            disabled={isLoading}
            variant="destructive"
            className="justify-start h-auto whitespace-normal py-3"
          >
            {loadingAction === 'cancel' ? (
              <Loader2 className="h-5 w-5 ml-3 animate-spin" />
            ) : (
              <UserX className="h-5 w-5 ml-3" />
            )}
            <div className="text-right">
              <div className="font-semibold">{uiTranslate("בטל את השיבוצים בשירות זה")}</div>
              <div className="text-xs opacity-90 font-normal">{uiTranslate("הספקים יוסרו מהשירות ויקבלו התראת ביטול")}</div>
            </div>
          </Button>

          <Button
            onClick={() => runMode('nothing')}
            disabled={isLoading}
            variant="outline"
            className="justify-start h-auto whitespace-normal py-3"
          >
            {loadingAction === 'nothing' ? (
              <Loader2 className="h-5 w-5 ml-3 animate-spin" />
            ) : (
              <MinusCircle className="h-5 w-5 ml-3" />
            )}
            <div className="text-right">
              <div className="font-semibold">{uiTranslate("לא לעשות דבר")}</div>
              <div className="text-xs text-gray-600 font-normal">{uiTranslate("הפרטים יתעדכנו במערכת בלבד. הספקים לא יקבלו התראה.")}</div>
            </div>
          </Button>
        </div>

        <DialogFooter>
          <p className="text-xs text-gray-500 text-right w-full">
            {uiTranslate("יש לבחור אחת מהאפשרויות לפני סגירת חלון זה")}
          </p>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}