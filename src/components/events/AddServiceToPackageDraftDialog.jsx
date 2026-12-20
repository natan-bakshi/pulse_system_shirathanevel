import React from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Search, Plus } from 'lucide-react';
import {useLanguage} from '@/i18n/LanguageProvider';

export default function AddServiceToPackageDraftDialog({
  open,
  onOpenChange,
  packageName,
  searchTerm,
  setSearchTerm,
  filteredServices,
  selected,
  setSelected,
  onAdd,
  onCreateNewService,
  children
}) {
  const {t: uiTranslate}=useLanguage();
  // Nested inside modal EventForm. Radix must treat this dialog as the top
  // active modal so the parent's scroll lock won't intercept its list swipes.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-w-md max-h-[90dvh] overflow-y-auto overscroll-y-contain"
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{uiTranslate("הוספת שירות לחבילה")}{packageName ? `: ${packageName}` : ''}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-2">
              <Label>{uiTranslate("בחר שירותים להוספה")}</Label>
              {onCreateNewService&&<Button type="button" size="sm" variant="outline" onClick={onCreateNewService}><Plus className="h-4 w-4 ml-1"/>{uiTranslate("צור שירות חדש")}</Button>}
            </div>
            <div className="relative mb-2">
              <Search className="absolute right-3 top-3 h-4 w-4 text-gray-400" />
              <Input
                placeholder={uiTranslate("חיפוש שירותים...")}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pr-10"
              />
            </div>
            <div className="space-y-2 max-h-64 min-h-0 overflow-y-auto overscroll-y-contain touch-pan-y border rounded p-2">
              {filteredServices.length === 0 ? (
                <div className="text-center text-gray-500 text-sm py-3">{uiTranslate("לא נמצאו שירותים זמינים")}</div>
              ) : (
                filteredServices.map(service => (
                  <div key={service.id} className="flex items-center gap-2">
                    <Checkbox
                      checked={selected.includes(service.id)}
                      onCheckedChange={(checked) => {
                        setSelected(checked ? [...selected, service.id] : selected.filter(id => id !== service.id));
                        setSearchTerm('');
                      }}
                    />
                    <Label>{service.service_name}</Label>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { onOpenChange(false); setSearchTerm(''); }}>{uiTranslate("ביטול")}</Button>
          <Button onClick={onAdd} disabled={selected.length === 0} className="bg-red-800 hover:bg-red-700">{uiTranslate("הוסף לחבילה")}</Button>
        </DialogFooter>
        {children}
      </DialogContent>
    </Dialog>
  );
}