import React,{useMemo} from 'react';
import ReactQuill from 'react-quill';
import 'react-quill/dist/quill.snow.css';

// Quote-only rich text editor. The operator writes ordinary English;
// Quill owns HTML serialization and safe paste, not the operator.
export default function EnglishQuoteRichEditor({value,onChange,label}){
 const modules=useMemo(()=>({toolbar:[
  [{header:[false,2,3]}],
  ['bold','italic','underline'],
  [{list:'ordered'},{list:'bullet'}],
  [{align:[]}],
  ['link'],
  ['clean']
 ]}),[]);
 const formats=['header','bold','italic','underline','list','bullet','align','link'];
 return <div dir="ltr" lang="en" className="english-quote-editor rounded-md border bg-background">
  <ReactQuill
   theme="snow" value={value||''} onChange={onChange}
   modules={modules} formats={formats}
   placeholder="Write the English translation here. Use the toolbar to format it."
   aria-label={label||'English translation'}
  />
  <style>{`
   .english-quote-editor .ql-toolbar.ql-snow{border:0;border-bottom:1px solid hsl(var(--border));display:flex;flex-wrap:wrap}
   .english-quote-editor .ql-container.ql-snow{border:0;min-height:135px}
   .english-quote-editor .ql-editor{min-height:135px;direction:ltr;text-align:left;font-size:14px}
   .english-quote-editor .ql-editor ul{list-style:disc}
   .english-quote-editor .ql-editor ol{list-style:decimal}
   .english-quote-editor .ql-snow .ql-picker{max-width:100%}
  `}</style>
 </div>;
}
