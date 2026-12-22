import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {firstTransferredFile,hasFileTransfer,acceptsImage} from '../src/components/images/imageTransfer.js';
const require=createRequire(import.meta.url);

test('clipboard items, dropped FileList, invalid files and private evidence restrictions',()=>{
 const png={name:'capture.png',type:'image/png',size:100};
 const pdf={name:'document.pdf',type:'application/pdf',size:100};
 const jpeg={name:'capture.jpg',type:'image/jpeg',size:2*1024*1024};
 assert.equal(firstTransferredFile({files:[],items:[{kind:'string'},{kind:'file',getAsFile:()=>png}]}),png);
 assert.equal(firstTransferredFile({files:[pdf,png]}),png);
 assert.equal(firstTransferredFile({types:['text/plain'],files:[]}),null);
 assert.equal(hasFileTransfer({types:['Files'],files:[]}),true);
 assert.equal(hasFileTransfer({types:['text/plain']}),false);
 assert.equal(acceptsImage(png),true);
 assert.equal(acceptsImage(pdf),false);
 assert.equal(acceptsImage({...png,size:0}),false);
 assert.equal(acceptsImage(jpeg,'image/png,image/jpeg',2*1024*1024),true);
 assert.equal(acceptsImage({...jpeg,size:jpeg.size+1},'image/png,image/jpeg',2*1024*1024),false);
 assert.equal(acceptsImage({...png,type:'image/webp'},'image/png,image/jpeg',2*1024*1024),false);
});

test('all existing image file controls share the transfer path; consent remains private and contact import untouched',()=>{
 const read=f=>fs.readFileSync(f,'utf8');
 const payment=read('src/components/event-details/EventDetailDialogs.jsx');
 assert.match(payment,/onPaste=\{receipt\.onPaste\}/);
 assert.match(payment,/<ImageUploadField[^>]*transfer=\{receipt\}/);
 assert.match(payment,/disabled=\{uploadBusy\|\|savingPayment\}/);
 const details=read('src/pages/EventDetails.jsx');
 assert.match(details,/handleUploadReceipt = useCallback\(async \(file\)/);
 assert.match(details,/Core\.UploadFile\(\{ file \}\)/);
 const settings=read('src/pages/SettingsPage.jsx');
 for(const [hook,key] of [['logoImage','company_logo_url'],['lightImage','background_image_url'],['darkImage','background_image_dark_url']]){
  assert.ok(settings.includes("const "+hook+"=useImageTransfer({onFile:file=>handleFileChange(file,'"+key+"')"));
  assert.ok(settings.includes('transfer={'+hook+'}'));
 }
 const quotes=read('src/pages/QuoteTemplateManagement.jsx');
 assert.match(quotes,/<ImageUploadField[^>]*transfer=\{backgroundImage\}/);
 assert.equal((quotes.match(/<ImageEnabledQuill\b/g)||[]).length,2);
 const card=read('src/components/billing/StoredCards.jsx');
 assert.match(card,/accept:'image\/png,image\/jpeg',maxBytes:2\*1024\*1024/);
 assert.match(card,/setConsentImage\(await readImageDataURL\(file\)\)/);
 assert.doesNotMatch(card,/Core\.UploadFile/);
 assert.match(card,/disabled=\{evidence\.busy \|\| busy/);
 assert.match(read('src/components/ui/ContactPicker.jsx'),/type="file"/);
 assert.match(read('src/components/manualQuote/RichTextEditor.jsx'),/onPasteCapture=\{imageTransfer\.onPaste\}/);
 assert.match(read('src/components/images/ImageEnabledQuill.jsx'),/onDropCapture=\{transfer\.onDrop\}/);
});

test('React dialog: paste from notes, drop, regular picker, duplicate guard, text paste and separate image targets',async()=>{
 const {JSDOM}=require('jsdom'),esbuild=require('esbuild');
 const app=process.cwd(),outfile=path.join(app,'node_modules','.cache','pulse-tests','image-transfer-runtime.cjs');
 fs.mkdirSync(path.dirname(outfile),{recursive:true});
 await esbuild.build({stdin:{contents:`export {PaymentDialog} from './src/components/event-details/EventDetailDialogs.jsx';
 export {default as ImageUploadField} from './src/components/images/ImageUploadField.jsx';
 export {default as useImageTransfer} from './src/components/images/useImageTransfer.js';
 export {LanguageProvider} from './src/i18n/LanguageProvider.jsx';
 export {default as ImageEnabledQuill} from './src/components/images/ImageEnabledQuill.jsx';
 export {default as RichTextEditor} from './src/components/manualQuote/RichTextEditor.jsx';`,resolveDir:app},
 outfile,bundle:true,format:'cjs',platform:'node',target:'node20',external:['react','react-dom','react/jsx-runtime','react-dom/client','@tanstack/react-query'],alias:{'@':path.join(app,'src')},logLevel:'silent',loader:{'.css':'empty'}});
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://test.pulse.local',pretendToBeVisual:true});
 for(const key of ['window','document','navigator','HTMLElement','Element','Node','DocumentFragment','ShadowRoot','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','Event','CustomEvent','MouseEvent','KeyboardEvent','DOMRect','EventTarget','NodeFilter','HTMLInputElement','HTMLButtonElement','HTMLSelectElement','HTMLTextAreaElement','SVGElement','File','Blob','FileReader','Range','DOMParser','Text','getSelection']){
  Object.defineProperty(globalThis,key,{value:typeof dom.window[key]==='function'&&['getSelection'].includes(key)?dom.window[key].bind(dom.window):dom.window[key],configurable:true,writable:true});
 }
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 globalThis.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
 if(!globalThis.PointerEvent)globalThis.PointerEvent=dom.window.MouseEvent;
 for(const [name,fn] of Object.entries({scrollIntoView(){},hasPointerCapture(){return false;},setPointerCapture(){},releasePointerCapture(){}}))if(!HTMLElement.prototype[name])HTMLElement.prototype[name]=fn;
 document.execCommand=()=>true;
 if(!Range.prototype.getBoundingClientRect)Range.prototype.getBoundingClientRect=()=>new DOMRect();
 if(!Range.prototype.getClientRects)Range.prototype.getClientRects=()=>[];
 const React=require('react'),{createRoot}=require('react-dom/client');
 const {PaymentDialog,ImageUploadField,useImageTransfer,LanguageProvider,ImageEnabledQuill,RichTextEditor}=require(outfile);
 const h=React.createElement,root=createRoot(document.getElementById('root'));
 const transfer=(target,type,data)=>{const e=new Event(type,{bubbles:true,cancelable:true});Object.defineProperty(e,type==='paste'?'clipboardData':'dataTransfer',{value:data});target.dispatchEvent(e);return e;};
 const png=new File(['test'],'receipt.png',{type:'image/png'}),jpg=new File(['test2'],'receipt.jpg',{type:'image/jpeg'}),pdf=new File(['abc'],'bad.pdf',{type:'application/pdf'});
 const calls=[];let resolveUpload,added=0,closed=0,logo=0,background=0;
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const act=async fn=>React.act(async()=>{fn();await pause(15);});
 const render=child=>act(()=>root.render(h(LanguageProvider,null,child)));
 function PaymentHarness(){
  const [form,setForm]=React.useState({amount:'50',currency:'ILS',payment_date:'2026-01-01',notes:'unchanged',receipt_image_url:''});
  return h(PaymentDialog,{open:true,onOpenChange:()=>closed++,paymentForm:form,setPaymentForm:setForm,onAddPayment:()=>added++,uploadingReceipt:false,eventPrimaryCurrency:'ILS',
   onUploadReceipt:async f=>{calls.push(f);await new Promise(r=>resolveUpload=r);setForm(old=>({...old,receipt_image_url:'https://example.test/receipt'}));}});
 }
 function Targets(){
  const first=useImageTransfer({onFile:async()=>{logo++}}),second=useImageTransfer({onFile:async()=>{background++}});
  return h('div',null,h(ImageUploadField,{label:'logo',transfer:first},h('input',{defaultValue:'https://example.test/logo'})),
   h(ImageUploadField,{label:'background',transfer:second},h('input',{defaultValue:'https://example.test/bg'})));
 }
 try{
  await render(h(PaymentHarness));
  const dialog=document.querySelector('[role=dialog]'),notes=dialog.querySelector('textarea'),zone=dialog.querySelector('[role=group]');
  const submit=[...dialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='הוסף תשלום');
  const cancel=[...dialog.querySelectorAll('button')].find(b=>b.textContent.trim()==='ביטול');
  assert.ok(dialog&&notes&&zone&&submit&&cancel);
  await act(()=>{const e=transfer(notes,'paste',{items:[{kind:'file',getAsFile:()=>png}],files:[]});assert.equal(e.defaultPrevented,true);
   transfer(zone,'drop',{files:[jpg],types:['Files']});});
  assert.deepEqual(calls,[png],'paste must upload once; concurrent drop is ignored');
  assert.equal(submit.disabled,true);assert.equal(cancel.disabled,true);await act(()=>submit.click());assert.equal(added,0);
  await act(()=>resolveUpload());assert.equal(submit.disabled,false);assert.match(dialog.textContent,/אסמכתא הועלתה בהצלחה/);
  await act(()=>{const e=transfer(notes,'paste',{types:['text/plain'],items:[{kind:'string'}]});assert.equal(e.defaultPrevented,false);});
  assert.equal(notes.value,'unchanged');assert.equal(calls.length,1);
  await act(()=>{const e=transfer(zone,'drop',{files:[pdf],types:['Files']});assert.equal(e.defaultPrevented,true);});
  assert.equal(calls.length,1);assert.match(zone.textContent,/יש לבחור קובץ תמונה תקין/);
  await act(()=>{transfer(zone,'dragover',{types:['Files'],files:[]});});assert.match(zone.className,/border-primary/);
  await act(()=>transfer(zone,'drop',{files:[jpg],types:['Files']}));assert.deepEqual(calls,[png,jpg]);await act(()=>resolveUpload());
  const fileInput=zone.querySelector('input[type=file]');
  Object.defineProperty(fileInput,'files',{value:[png],configurable:true});await act(()=>fileInput.dispatchEvent(new Event('change',{bubbles:true})));
  assert.equal(calls.length,3);await act(()=>resolveUpload());
  await act(()=>submit.click());assert.equal(added,1);assert.equal(closed,0);
  await render(h(Targets));
  let groups=document.querySelectorAll('[role=group]');
  await act(()=>transfer(groups[0].querySelector('input:not([type=file])'),'paste',{files:[png]}));
  await act(()=>transfer(groups[1],'drop',{files:[jpg],types:['Files']}));
  assert.deepEqual([logo,background],[1,1]);
  await act(()=>{const e=transfer(groups[1].querySelector('input:not([type=file])'),'paste',{types:['text/plain']});assert.equal(e.defaultPrevented,false);});
  // Both rich editors already support image nodes; test real paste/drop events
  // rather than changing their document serialization or toolbar commands.
  let quillValue='',tipValue='';
  function RichHarness(){
   const [q,setQ]=React.useState('<p>Quill text</p>'),[t,setT]=React.useState('<p>Tiptap text</p>');
   return h('div',null,h(ImageEnabledQuill,{value:q,onChange:v=>{quillValue=v;setQ(v)},theme:'snow',modules:{toolbar:[['image']]},formats:['image']}),
    h(RichTextEditor,{value:t,onChange:v=>{tipValue=v;setT(v)}}));
  }
  await render(h(RichHarness));
  const q=document.querySelector('.ql-editor'),tip=document.querySelector('.tiptap');
  assert.ok(q&&tip);
  await act(()=>transfer(q,'paste',{files:[png]}));await act(()=>{});
  assert.match(quillValue,/Quill text/);assert.match(quillValue,/data:image\/png;base64/);
  await act(()=>transfer(tip,'drop',{files:[jpg],types:['Files']}));await act(()=>{});
  assert.match(tipValue,/Tiptap text/);assert.match(tipValue,/data:image\/jpeg;base64/);
 }finally{
  await React.act(async()=>root.unmount());dom.window.close();
 }
});

