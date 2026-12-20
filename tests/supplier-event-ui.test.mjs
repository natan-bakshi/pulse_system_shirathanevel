import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {supplierFormData,supplierFormPayload,supplierCategoryCatalog} from '../src/lib/supplierFormData.js';
const require=createRequire(import.meta.url);

test('shared form preserves complete supplier fields, including disabled WhatsApp, and unrelated fields on edit',()=>{
 const fields={supplier_name:'Example',contact_person:'Contact',phone:'0500000000',contact_emails:['test@example.invalid','other@example.invalid'],services_provided:['A','B'],categories:['Audio','Travel'],whatsapp_group_url:'https://chat.whatsapp.com/example',whatsapp_enabled:false,preferred_channel:'both',google_calendar_id:'cal'};
 const form=supplierFormData({...fields,is_active:false,notes:'untouched',rating:3});
 assert.deepEqual(supplierFormPayload(form,false),fields);
 assert.deepEqual(supplierFormPayload(form,true),{...fields,is_active:true});
 assert.deepEqual(supplierFormPayload(supplierFormData(),true),{supplier_name:'',contact_person:'',phone:'',contact_emails:[],services_provided:[],categories:[],whatsapp_group_url:'',whatsapp_enabled:true,preferred_channel:'phone',google_calendar_id:null,is_active:true});
 assert.deepEqual(supplierFormPayload({...form,categories:' Audio, , Travel  '}).categories,['Audio','Travel']);
});

test('board marking follows actual configuration and category info lists all distinct services',()=>{
 const rows=[{category:'Audio',service_name:'Sound'},{category:'Audio',service_name:'Sound'},{category:'Audio',service_name:'Lighting'},{category:'Travel',service_name:'Van'},{category:'',service_name:'Not categorized'}];
 const catalog=supplierCategoryCatalog(rows,[{categories:['Other','Travel']}],[{setting_key:'events_board_categories',setting_value:'["Audio","Empty", "Audio"]'}],['Custom']);
 assert.deepEqual(catalog.map(({name,onBoard,services})=>[name,onBoard,services]),[
  ['Audio',true,['Lighting','Sound']],['Custom',false,[]],['Empty',true,[]],['Other',false,[]],['Travel',false,['Van']]
 ]);
 assert.equal(supplierCategoryCatalog(rows,[],[{setting_key:'events_board_categories',setting_value:'invalid'}]).some(row=>row.onBoard),false);
});

test('each event entry point uses the same full form and retains its own assignment workflow',()=>{
 const read=p=>fs.readFileSync(p,'utf8');
 const management=read('src/pages/SupplierManagement.jsx');
 const board=read('src/components/events/EventsBoard.jsx');
 const details=read('src/components/event-details/ServicesCard.jsx');
 const editor=read('src/components/events/EventServicesManager.jsx');
 for(const source of [management,board,details,editor])assert.match(source,/<SupplierFormDialog\b/);
 for(const source of [board,details,editor])assert.match(source,/<SupplierContactCard\b/);
 assert.match(board,/onClick=\{\(\) => setContactSupplier\(suppliers\.find/);
 assert.match(board,/onClick=\{\(\) => handleEditAssignment\(service\.eventServiceData, supplier/);
 assert.match(details,/supplier=\{isAdmin \? contactSupplier : null\}/);
 assert.match(details,/verifyAssignmentWhatsApp\(eventServiceId,\[newSupplierRecord.id\]\)/);
 assert.match(editor,/onSupplierCreated\?\.\(createdSupplier\)/);
 assert.match(read('src/components/events/EventForm.jsx'),/onSupplierCreated=\{supplier => setAllSuppliers/);
 const contact=read('src/components/suppliers/SupplierContactCard.jsx');
 assert.doesNotMatch(contact,/base44|\.create\(|\.update\(|fetch\(/);
});

test('real React supplier form in a nested modal: category details, selection, full save and contact actions',async()=>{
 const {JSDOM}=require('jsdom');
 const esbuild=require('esbuild');
 const app=process.cwd();
 const file=path.join(app,'node_modules','.cache','pulse-tests','supplier-event-ui.cjs');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const fakeApi={entities:{
  Service:{list:async(_sort,limit,skip)=>skip===0?[
   {id:'s1',category:'Audio',service_name:'Sound'},{id:'s2',category:'Audio',service_name:'Lighting'},{id:'s3',category:'Travel',service_name:'Van'}
  ]:[]},
  AppSettings:{filter:async()=>[{setting_key:'events_board_categories',setting_value:'["Audio"]'}]},
  Supplier:{create:async payload=>{calls.push(payload);await new Promise(r=>setTimeout(r,25));return {id:'fake-new',...payload};},update:async()=>{throw Error('Unexpected edit');}}
 }};
 const calls=[];
 globalThis.__supplierFakeApi=fakeApi;
 await esbuild.build({
  stdin:{contents:`export {default as Form} from './src/components/suppliers/SupplierFormDialog.jsx';
  export {default as Contact} from './src/components/suppliers/SupplierContactCard.jsx';
  export {Dialog,DialogContent,DialogTitle} from './src/components/ui/dialog.jsx';
  export {LanguageProvider} from './src/i18n/LanguageProvider.jsx';`,resolveDir:app},
  outfile:file,bundle:true,format:'cjs',platform:'node',target:'node20',external:['react','react-dom','react/jsx-runtime','react-dom/client','@tanstack/react-query'],
  alias:{'@':path.join(app,'src')},logLevel:'silent',
  plugins:[{name:'mock-api',setup(build){
   build.onResolve({filter:/^@\/api\/base44Client$/},()=>({path:'base44',namespace:'supplier-mock'}));
   build.onLoad({filter:/.*/,namespace:'supplier-mock'},()=>({contents:'export const base44=globalThis.__supplierFakeApi;',loader:'js'}));
  }}]
 });
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://test.pulse.local',pretendToBeVisual:true});
 for(const key of ['window','document','navigator','HTMLElement','Element','Node','DocumentFragment','ShadowRoot','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','Event','CustomEvent','MouseEvent','KeyboardEvent','DOMRect','EventTarget','NodeFilter','HTMLInputElement','HTMLButtonElement','HTMLSelectElement','HTMLTextAreaElement','SVGElement','File','FileReader']){
  Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
 }
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 if(!globalThis.PointerEvent)globalThis.PointerEvent=dom.window.MouseEvent;
 for(const [name,fn] of Object.entries({scrollIntoView(){},hasPointerCapture(){return false;},setPointerCapture(){},releasePointerCapture(){}}))if(!HTMLElement.prototype[name])HTMLElement.prototype[name]=fn;
 const React=require('react'),{createRoot}=require('react-dom/client'),{QueryClient,QueryClientProvider}=require('@tanstack/react-query');
 const {Form,Contact,Dialog,DialogContent,DialogTitle,LanguageProvider}=require(file),h=React.createElement;
 const qc=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
 const root=createRoot(document.getElementById('root'));
 const saved=[];
 function Harness(){
  const [open,setOpen]=React.useState(true);
  const [contact,setContact]=React.useState(null);
  return h(QueryClientProvider,{client:qc},h(LanguageProvider,null,h(Dialog,{open:true,onOpenChange:()=>{}},h(DialogContent,{'aria-describedby':undefined},
   h(DialogTitle,null,'Event editor'),
   h(Form,{open,onOpenChange:setOpen,suppliers:[],lockDismiss:true,onSaved:record=>{saved.push(record);setContact(record);}}),
   h(Contact,{supplier:contact,onClose:()=>setContact(null)})))));
 }
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const button=(text)=>[...document.querySelectorAll('button')].find(el=>el.textContent.trim()===text);
 const click=async el=>{assert.ok(el,'expected button exists');await React.act(async()=>{el.click();await pause(15);});};
 const input=async(id,value)=>{const el=document.getElementById(id);assert.ok(el,id);await React.act(async()=>{
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));await pause(2);
 });};
 try{
  await React.act(async()=>{root.render(h(Harness));await pause(40);});
  await React.act(async()=>{await pause(50);});
  assert.equal(document.querySelectorAll('[role=dialog]').length,2);
  await click(button('בחר קטגוריה קיימת'));
  const audio=button('Audioבלוח אירועים')||[...document.querySelectorAll('button')].find(el=>el.textContent.includes('Audio')&&el.textContent.includes('בלוח אירועים'));
  assert.ok(audio,'board category is visually marked');
  await click(document.querySelector('button[aria-label="שירותים בקטגוריה Audio"]'));
  assert.match(document.querySelector('[role=region]').textContent,/Lighting.*Sound/);
  assert.ok(audio.isConnected,'details do not select or close the category list');
  await click(audio);
  await click(document.querySelector('button[aria-label="שירותים בקטגוריה Audio"]'));
  assert.match(document.querySelector('[role=region]').textContent,/Lighting.*Sound/);
  await click(button('בחר קטגוריה קיימת'));
  const travel=button('Travel');
  await click(travel);
  assert.ok(document.querySelector('button[aria-label="הסר קטגוריה Audio"]'),'supplier keeps its first category');
  assert.ok(document.querySelector('button[aria-label="הסר קטגוריה Travel"]'),'supplier can still select multiple categories');
  await click(document.querySelector('button[aria-label="הסר קטגוריה Travel"]'));
  await input('s_name','Synthetic Supplier');
  await input('s_phone','0501234567');
  await input('s_contact','Synthetic contact');
  await input('s_emails','test@example.invalid');
  await input('s_gcal_id','test-calendar');
  await click(document.getElementById('s_wa_enabled'));
  const save=button('שמור');assert.ok(save);
  await React.act(async()=>{save.click();save.click();await pause(100);});
  await React.act(async()=>{await pause(50);});
  assert.equal(calls.length,1,'double click does not create duplicate suppliers');
  assert.equal(saved.length,1,'assignment callback runs once');
  assert.equal(calls[0].supplier_name,'Synthetic Supplier');
  assert.equal(calls[0].whatsapp_enabled,false);
  assert.deepEqual(calls[0].categories,['Audio']);
  assert.deepEqual(calls[0].contact_emails,['test@example.invalid']);
  assert.equal(calls[0].google_calendar_id,'test-calendar');
  assert.equal(document.querySelector('a[href="tel:0501234567"]')?.getAttribute('href'),'tel:0501234567');
  assert.equal(document.querySelector('a[href="https://wa.me/972501234567"]')?.getAttribute('target'),'_blank');
  assert.ok(document.querySelector('a[href="mailto:test@example.invalid"]'));
  assert.equal(document.querySelectorAll('[role=dialog]').length,2,'contact card opens without closing event editor');
  await click(button('סגור'));
  assert.equal(document.querySelectorAll('[role=dialog]').length,1);
 }finally{
  await React.act(async()=>root.unmount());qc.clear();await pause(80);
 }
});
