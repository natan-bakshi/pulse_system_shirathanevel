import React,{useRef} from 'react';
import ReactQuill from 'react-quill';
import useImageTransfer from './useImageTransfer';
import {readImageDataURL} from './imageTransfer';
import {useLanguage} from '@/i18n/LanguageProvider';

// The template editor already embeds image data URLs from its native image
// picker. Use that same Quill format, without additional network uploads.
export default function ImageEnabledQuill(props){
  const ref=useRef(null);
  const {t}=useLanguage();
  const transfer=useImageTransfer({disabled:props.readOnly,onFile:async file=>{
    const editor=ref.current?.getEditor();
    if(!editor||!editor.isEnabled())return;
    const position=editor.getSelection()?.index??Math.max(0,editor.getLength()-1);
    const src=await readImageDataURL(file);
    if(ref.current?.getEditor()!==editor||!editor.isEnabled())return;
    editor.insertEmbed(Math.min(position,editor.getLength()-1),'image',src,'user');
  }});
  return <div onPasteCapture={transfer.onPaste} onDragOverCapture={transfer.onDragOver}
    onDragLeave={transfer.onDragLeave} onDropCapture={transfer.onDrop}>
    <ReactQuill ref={ref} {...props}/>
    <p className="text-xs text-muted-foreground">{t(transfer.busy?'מעלה קובץ...':'אפשר להדביק תמונה או לגרור לכאן')}</p>
    {transfer.error&&<p role="alert" className="text-xs text-destructive">{transfer.error}</p>}
  </div>;
}
