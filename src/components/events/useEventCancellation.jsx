import React, { useCallback, useRef, useState } from 'react';
import { refreshEventStatus } from '@/lib/eventStatus';
import { useLanguage } from '@/i18n/LanguageProvider';
import CancelEventSuppliersDialog from './CancelEventSuppliersDialog';

/**
 * Cancels an event through the server. When suppliers are assigned, the server
 * returns their list and nothing changes until the administrator approves it.
 * cancelEvent resolves to true when cancelled, false when the manager went back.
 */
export function useEventCancellation() {
  const { t } = useLanguage();
  const [request, setRequest] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  const pending = useRef(null);
  const saving = useRef(false);

  const finish = useCallback((method, value) => {
    const current = pending.current;
    pending.current = null;
    setRequest(null);
    current?.[method](value);
  }, []);

  const report = useCallback(result => {
    const missed = result.supplierNotices?.notNotified || [];
    if (missed.length) window.alert(`${t("האירוע בוטל, אבל אין דרך לשלוח הודעה לספקים הבאים. יש לעדכן אותם ישירות:")}\n${missed.join('\n')}`);
  }, [t]);

  const cancelEvent = useCallback(async eventId => {
    try {
      report(await refreshEventStatus(eventId, { requestedStatus: 'cancelled' }));
      return true;
    } catch (error) {
      if (!error.suppliers) throw error;
      return new Promise((resolve, reject) => {
        pending.current = { resolve, reject };
        setRequest({ eventId, suppliers: error.suppliers, error: '' });
      });
    }
  }, [report]);

  const confirm = async () => {
    if (saving.current) return;
    saving.current = true;
    setIsSaving(true);
    try {
      const result = await refreshEventStatus(request.eventId, {
        requestedStatus: 'cancelled', approvedSupplierIds: request.suppliers.map(supplier => supplier.id)
      });
      finish('resolve', true);
      report(result);
    } catch (error) {
      setRequest(current => current && ({
        ...current, suppliers: error.suppliers || current.suppliers,
        error: error.suppliers ? t("רשימת הספקים השתנתה. יש לבדוק אותה ולאשר שוב.")
          : error.code ? error.message : t("שגיאה בעדכון סטטוס האירוע")
      }));
    } finally {
      saving.current = false;
      setIsSaving(false);
    }
  };

  const cancellationDialog = <CancelEventSuppliersDialog request={request} isSaving={isSaving}
    onConfirm={confirm} onClose={() => finish('resolve', false)} />;
  return { cancelEvent, cancellationDialog };
}
