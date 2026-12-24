import React from 'react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { useLanguage } from '@/i18n/LanguageProvider';

/** Administrator approval before an event with assigned suppliers is cancelled. */
export default function CancelEventSuppliersDialog({ request, isSaving, onConfirm, onClose }) {
  const { t, dir } = useLanguage();
  if (!request) return null;
  return (
    <Dialog open onOpenChange={open => { if (!open && !isSaving) onClose(); }}>
      <DialogContent dir={dir} className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-amber-700">
            <AlertTriangle className="h-5 w-5" />
            {t("האם לבטל את האירוע?")}
          </DialogTitle>
          <DialogDescription className="text-start pt-2">
            {t("הספקים הבאים יקבלו הודעת ביטול, והשיבוץ שלהם לאירוע יבוטל:")}
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-1 text-sm">
          {request.suppliers.map(supplier => (
            <li key={supplier.id} className="flex items-center justify-between gap-2 rounded bg-gray-50 px-3 py-2">
              <span className="font-medium break-words min-w-0">{supplier.name}</span>
              <span className="text-xs text-gray-600 shrink-0">{supplier.approved ? t("אישר") : t("ממתין לאישור")}</span>
            </li>
          ))}
        </ul>
        {request.error && <p role="alert" className="text-sm text-red-700">{request.error}</p>}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onClose} disabled={isSaving}>{t("חזרה בלי לבטל")}</Button>
          <Button type="button" variant="destructive" onClick={onConfirm} disabled={isSaving}>
            {isSaving && <Loader2 className="h-4 w-4 ml-2 animate-spin" />}
            {t("ביטול האירוע ושליחת הודעות")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
