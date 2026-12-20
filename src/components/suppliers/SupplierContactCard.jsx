import React from 'react';
import { Phone, MessageCircle, Copy, Users } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import EmailAddress from '@/components/ui/EmailAddress';
import { getWhatsAppLink, getTelLink } from '@/lib/contactSettings';
import {useLanguage} from '@/i18n/LanguageProvider';

function groupLink(value) {
  try {
    const url = new URL(value);
    return url.protocol==='https:' && url.hostname==='chat.whatsapp.com' && !url.username && !url.password && url.pathname.length>1 ? url.href : null;
  } catch { return null; }
}

// Read-only contact card. No mutation or provider request is made on opening.
export default function SupplierContactCard({supplier,onClose}) {
  const {t,dir}=useLanguage();
  if(!supplier)return null;
  const whatsapp=getWhatsAppLink(supplier.phone);
  const group=groupLink(supplier.whatsapp_group_url);
  const tags=(items)=>Array.isArray(items)?items:[];
  return <Dialog open={!!supplier} onOpenChange={open=>{if(!open)onClose();}}>
    <DialogContent aria-describedby={undefined} dir={dir} className="max-w-md max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-y-contain">
      <DialogHeader><DialogTitle>{supplier.supplier_name}</DialogTitle></DialogHeader>
      <div className="space-y-4">
        {supplier.contact_person&&<p className="text-sm text-muted-foreground">{t('איש קשר')}: {supplier.contact_person}</p>}
        {supplier.phone&&<div className="space-y-2">
          <p className="font-medium" dir="ltr">{supplier.phone}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" asChild><a href={getTelLink(supplier.phone)}><Phone className="h-4 w-4 me-1"/>{t('התקשר')}</a></Button>
            {whatsapp!=='#'&&<Button variant="outline" size="sm" asChild><a href={whatsapp} target="_blank" rel="noopener noreferrer"><MessageCircle className="h-4 w-4 me-1 text-green-600"/>{t('שלח וואטסאפ')}</a></Button>}
            <Button variant="ghost" size="icon" title={t('העתק מספר')} aria-label={t('העתק מספר')} onClick={()=>navigator.clipboard.writeText(supplier.phone)}><Copy className="h-4 w-4"/></Button>
          </div>
        </div>}
        {group&&<Button variant="outline" size="sm" asChild><a href={group} target="_blank" rel="noopener noreferrer"><Users className="h-4 w-4 me-1 text-green-600"/>{t('קבוצת WhatsApp')}</a></Button>}
        {tags(supplier.contact_emails).filter(Boolean).map(email=><EmailAddress key={email} email={email} className="flex-wrap break-all"/>)}
        {tags(supplier.categories).length>0&&<div className="space-y-1"><p className="text-sm font-medium">{t('קטגוריות:')}</p><div className="flex flex-wrap gap-1">{tags(supplier.categories).map(name=><Badge variant="outline" key={name}>{name}</Badge>)}</div></div>}
        {tags(supplier.services_provided).length>0&&<div className="space-y-1"><p className="text-sm font-medium">{t('שירותים:')}</p><div className="flex flex-wrap gap-1">{tags(supplier.services_provided).map(name=><Badge variant="secondary" key={name}>{name}</Badge>)}</div></div>}
        {!supplier.phone&&!group&&!tags(supplier.contact_emails).filter(Boolean).length&&<p className="text-sm text-muted-foreground">{t('לא צוינו פרטי קשר')}</p>}
      </div>
      <Button type="button" variant="outline" onClick={onClose}>{t('סגור')}</Button>
    </DialogContent>
  </Dialog>;
}
