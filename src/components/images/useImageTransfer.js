import {useRef,useState} from 'react';
import {useLanguage} from '@/i18n/LanguageProvider';
import {acceptsImage,firstTransferredFile,hasFileTransfer} from './imageTransfer';

// One lock for all input methods of a given field; no document clipboard listener.
export default function useImageTransfer({onFile,disabled=false,accept='image/*',maxBytes=Infinity,invalidMessage,onInvalid}){
  const {t}=useLanguage();
  const lock=useRef(false);
  const [busy,setBusy]=useState(false),[dragging,setDragging]=useState(false),[error,setError]=useState('');
  const select=async file=>{
    if(!file||disabled||lock.current)return;
    setError('');
    if(!acceptsImage(file,accept,maxBytes)){
      onInvalid?.();
      setError(invalidMessage||t('יש לבחור קובץ תמונה תקין'));
      return;
    }
    lock.current=true;setBusy(true);
    try{await onFile(file);}
    catch{setError(t('לא ניתן להעלות את התמונה. נסו שוב.'));}
    finally{lock.current=false;setBusy(false);}
  };
  const consume=(event,transfer)=>{
    if(event.defaultPrevented)return false;
    const file=firstTransferredFile(transfer);
    if(!file)return false;
    event.preventDefault();event.stopPropagation();void select(file);return true;
  };
  return {busy,dragging,error,disabled:disabled||busy,accept,select,
    onChange:event=>{const file=event.target.files?.[0];event.target.value='';void select(file);},
    onPaste:event=>consume(event,event.clipboardData),
    onDragOver:event=>{
      if(event.defaultPrevented||!hasFileTransfer(event.dataTransfer))return;
      event.preventDefault();event.stopPropagation();
      event.dataTransfer.dropEffect=disabled||lock.current?'none':'copy';
      if(!disabled&&!lock.current)setDragging(true);
    },
    onDragLeave:event=>{if(!event.currentTarget.contains(event.relatedTarget instanceof Node?event.relatedTarget:null))setDragging(false);},
    onDrop:event=>{
      setDragging(false);
      if(!consume(event,event.dataTransfer)&&!event.defaultPrevented&&hasFileTransfer(event.dataTransfer)){
        event.preventDefault();event.stopPropagation();
      }
    }};
}
