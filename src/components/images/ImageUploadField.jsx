import React,{useRef,useId} from 'react';
import {Button} from '@/components/ui/button';
import {Loader2,UploadCloud} from 'lucide-react';
import {useLanguage} from '@/i18n/LanguageProvider';

// The optional URL input stays a normal editable input: only binary files
// are consumed by the area, not pasted text or dragged text.
export default function ImageUploadField({transfer,label,children,id}){
  const {t}=useLanguage(),input=useRef(null),hint=useId();
  return <div role="group" aria-label={label} aria-describedby={hint} aria-busy={transfer.busy}
    tabIndex={0} onPaste={transfer.onPaste} onDragOver={transfer.onDragOver}
    onDragLeave={transfer.onDragLeave} onDrop={transfer.onDrop}
    className={'rounded-md border border-dashed p-2 space-y-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring '+(transfer.dragging?'border-primary bg-accent':'border-input')}>
    <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
      {children&&<div className="min-w-0 flex-1 basis-32">{children}</div>}
      <input ref={input} id={id} type="file" accept={transfer.accept} onChange={transfer.onChange} disabled={transfer.disabled}
        className="sr-only" tabIndex={-1} aria-label={label}/>
      <Button type="button" variant="outline" size="sm" disabled={transfer.disabled} onClick={()=>input.current?.click()}>
        {transfer.busy?<Loader2 aria-hidden="true" className="h-4 w-4 animate-spin"/>:<UploadCloud aria-hidden="true" className="h-4 w-4"/>}
        <span>{t(transfer.busy?'מעלה קובץ...':'בחר תמונה')}</span>
      </Button>
    </div>
    <p id={hint} className="text-xs text-muted-foreground">{t('אפשר להדביק תמונה או לגרור לכאן')}</p>
    {transfer.error&&<p role="alert" className="text-xs text-destructive">{transfer.error}</p>}
  </div>;
}
