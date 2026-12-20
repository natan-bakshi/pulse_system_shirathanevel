import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);

test('every service creation surface uses the original full service-management form, with one catalog create operation',()=>{
 const read=p=>fs.readFileSync(p,'utf8');
 const consumers=['src/pages/ServiceManagement.jsx','src/components/events/EventServicesManager.jsx','src/pages/EventDetails.jsx','src/components/event-details/ServicesCard.jsx','src/components/events/ServiceSelector.jsx'];
 for(const file of consumers){
  const source=read(file);
  assert.match(source,/<ServiceFormDialog\b/,file);
  assert.doesNotMatch(source,/\bService\.create\(/,file);
 }
 const form=read('src/components/services/ServiceFormDialog.jsx');
 for(const marker of ['<ReactQuill','<SupplierCategorySelector','<CatalogEnglishFields','default_min_suppliers','default_includes_vat','admin_notes','persistCatalogEnglish','refreshEventStatus','savingRef.current','savedRecordRef.current=record'])assert.ok(form.includes(marker),marker);
 assert.equal((form.match(/base44\.entities\.Service\.create\(/g)||[]).length,1);
 assert.match(form,/<SupplierCategorySelector[\s\S]*?multiple=\{false\}/);
 const manager=read(consumers[1]);
 assert.match(manager,/serviceCreateContext==='new-package'&&serviceFormDialog/);
 assert.match(manager,/serviceCreateContext==='event'&&serviceFormDialog/);
 assert.match(manager,/serviceCreateContext==='existing-package'&&serviceFormDialog/);
 assert.match(read('src/components/events/EventForm.jsx'),/onServiceCreated=\{service=>setAllServices/);
 assert.match(read(consumers[0]),/creatingServiceForPackage&&<ServiceFormDialog/);
 assert.match(read(consumers[2]),/creatingServiceForNewPackage&&serviceFormDialog/);
});

test('real nested package workflow: cancel preserves draft, create auto-selects, and failed English write retries the same catalog record',async()=>{
 const {JSDOM}=require('jsdom'),esbuild=require('esbuild');
 const app=process.cwd(),file=path.join(app,'node_modules','.cache','pulse-tests','shared-service-form.cjs');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const calls={create:[],update:[],translation:0,submitted:0,categoryReads:0};
 globalThis.__serviceFormFakeApi={entities:{
  Service:{list:async(_sort,limit,skip,fields)=>{calls.categoryReads++;assert.equal(limit,100);assert.deepEqual(fields,['id','service_name','category']);return skip===0?[
    {id:'catalog-existing',service_name:'הגברה',category:'מוזיקה'},
    {id:'catalog-extra',service_name:'קלידים',category:'מוזיקה'},
    {id:'catalog-other',service_name:'בלונים',category:'אטרקציות'}
  ]:[];},create:async payload=>{calls.create.push(payload);return {id:'created-service',...payload};},
   update:async(id,payload)=>{calls.update.push({id,payload});return {id,...payload};}},
  AppSettings:{filter:async filter=>{calls.categoryReads++;assert.deepEqual(filter,{setting_key:'events_board_categories'});return [{setting_key:'events_board_categories',setting_value:'["מוזיקה","לוח ריק"]'}];}},
  Supplier:{list:async(_sort,limit,skip,fields)=>{calls.categoryReads++;assert.deepEqual(fields,['id','categories']);return skip===0?[{id:'supplier-category',categories:['קטגוריית ספק בלבד']}]:[];}},
  ContentTranslation:{filter:async()=>[],create:async payload=>{calls.translation++;if(calls.translation===1)throw Error('Simulated translation failure');return {id:'fake-translation',...payload};}}
 }};
 await esbuild.build({
  stdin:{contents:`export {default as Manager} from './src/components/events/EventServicesManager.jsx';
    export {Dialog,DialogContent,DialogTitle} from './src/components/ui/dialog.jsx';
    export {LanguageProvider} from './src/i18n/LanguageProvider.jsx';`,resolveDir:app},
  outfile:file,bundle:true,format:'cjs',platform:'node',target:'node20',
  external:['react','react-dom','react/jsx-runtime','react-dom/client','@tanstack/react-query'],
  alias:{'@':path.join(app,'src')},logLevel:'silent',loader:{'.css':'empty'},
  plugins:[{name:'mock-service-api',setup(build){
    build.onResolve({filter:/^@\/api\/base44Client$/},()=>({path:'fake',namespace:'offline-api'}));
    build.onLoad({filter:/.*/,namespace:'offline-api'},()=>({contents:'export const base44=globalThis.__serviceFormFakeApi;',loader:'js'}));
    build.onResolve({filter:/^react-quill$/},()=>({path:'quill',namespace:'test-widget'}));
    build.onLoad({filter:/.*/,namespace:'test-widget'},()=>({contents:'import React from "react"; export default function Quill({value,onChange,placeholder}){return React.createElement("textarea",{value,placeholder,onChange:e=>onChange(e.target.value)})}',loader:'js'}));
  }}]
 });
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://test.pulse.local',pretendToBeVisual:true});
 for(const key of ['window','document','navigator','HTMLElement','Element','Node','DocumentFragment','ShadowRoot','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','Event','CustomEvent','MouseEvent','KeyboardEvent','DOMRect','EventTarget','NodeFilter','HTMLInputElement','HTMLButtonElement','HTMLSelectElement','HTMLTextAreaElement','SVGElement']){
  Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
 }
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 globalThis.ResizeObserver=class {observe(){} unobserve(){} disconnect(){}};
 if(!globalThis.PointerEvent)globalThis.PointerEvent=dom.window.MouseEvent;
 for(const [name,fn] of Object.entries({scrollIntoView(){},hasPointerCapture(){return false;},setPointerCapture(){},releasePointerCapture(){}}))if(!HTMLElement.prototype[name])HTMLElement.prototype[name]=fn;
 const React=require('react'),{createRoot}=require('react-dom/client'),{QueryClient,QueryClientProvider}=require('@tanstack/react-query');
 const {Manager,Dialog,DialogContent,DialogTitle,LanguageProvider}=require(file),h=React.createElement;
 const qc=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
 const root=createRoot(document.getElementById('root'));
 const saved=[];
 const initial=[{id:'catalog-existing',service_name:'הגברה',category:'מוזיקה',base_price:500}];
 function Harness(){
  const [services,setServices]=React.useState(initial);
  return h(QueryClientProvider,{client:qc},h(LanguageProvider,null,h(Dialog,{open:true,onOpenChange:()=>{}},
   h(DialogContent,{'aria-describedby':undefined},h(DialogTitle,null,'Event editor'),
    h('form',{onSubmit:e=>{e.preventDefault();calls.submitted++;}},
     h(Manager,{allServices:services,allSuppliers:[],allPackages:[],selectedServices:[],
      onServiceCreated:record=>setServices(prev=>prev.some(row=>row.id===record.id)?prev.map(row=>row.id===record.id?record:row):[...prev,record]),
      onServicesChange:rows=>saved.push(rows),onAllInclusiveChange:()=>{}}))))));
 }
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const click=async el=>{assert.ok(el,'expected clickable element');await React.act(async()=>{el.click();await pause(25);});};
 const input=async(el,value)=>{assert.ok(el,'expected input');const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
  await React.act(async()=>{Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));await pause(5);});};
 const button=(scope,label)=>[...scope.querySelectorAll('button')].find(el=>el.textContent.trim()===label);
 const findDialog=title=>[...document.querySelectorAll('[role=dialog]')].find(el=>el.querySelector('h2')?.textContent===title);
 try{
  await React.act(async()=>{root.render(h(Harness));await pause(50);});
  await click(button(document,'צור חבילה'));
  const pkg=findDialog('יצירת חבילה חדשה');
  assert.ok(pkg);
  const packageName=pkg.querySelector('input:not([type=number]):not([placeholder])');
  const packagePrice=pkg.querySelector('input[type=number]');
  await input(packageName,'חבילת בר מצווה');await input(packagePrice,'5500');
  await click(pkg.querySelector('#new-package-service-catalog-existing'));
  await click(button(pkg,'צור שירות חדש'));
  assert.equal(document.querySelectorAll('[role=dialog]').length,3);
  let service=findDialog('שירות חדש');assert.ok(service);
  await input(service.querySelector('input[placeholder="שם השירות"]'),'בטל אותי');
  await click(button(service,'ביטול'));
  assert.equal(document.querySelectorAll('[role=dialog]').length,2);
  assert.equal(packageName.value,'חבילת בר מצווה');assert.equal(packagePrice.value,'5500');
  assert.equal(pkg.querySelector('#new-package-service-catalog-existing').getAttribute('aria-checked'),'true');
  assert.equal(calls.create.length,0);
  await click(button(pkg,'צור שירות חדש'));
  service=findDialog('שירות חדש');assert.ok(service);
  const name=service.querySelector('input[placeholder="שם השירות"]');
  assert.equal(name.value,'','new service form does not inherit cancelled data');
  await input(name,'צילום');
  await input(service.querySelector('textarea[placeholder="תיאור מפורט של השירות"]'),'תיאור צילום');
  await input(service.querySelector('input[type=number]'),'250');
  // Same disclosure UX as suppliers: board-only badge, full catalog
  // (including a service absent from the parent event's inventory), and
  // independent information click. Service category stays single-valued.
  await React.act(async()=>{await pause(75);});
  const beforeReads=calls.categoryReads;
  const categoryButton=label=>[...service.querySelectorAll('button')].find(el=>el.textContent.trim()===label||el.textContent.trim()===label+'בלוח אירועים');
  const infoButton=label=>service.querySelector('button[aria-label="שירותים בקטגוריה '+label+'"]');
  await click(button(service,'בחר קטגוריה קיימת'));
  const boardCategory=categoryButton('מוזיקה');
  assert.ok(boardCategory);assert.match(boardCategory.textContent,/בלוח אירועים/);
  assert.match(categoryButton('לוח ריק').textContent,/בלוח אירועים/);
  assert.ok(categoryButton('קטגוריית ספק בלבד'),'supplier-only category is selectable');
  await click(infoButton('מוזיקה'));
  assert.match(service.querySelector('[role=region]').textContent,/הגברה.*קלידים/);
  assert.ok(boardCategory.isConnected,'opening info does not pick a category');
  await click(infoButton('לוח ריק'));
  assert.match(service.querySelector('[role=region]').textContent,/אין שירותים בקטגוריה זו/);
  await click(boardCategory);
  assert.ok(infoButton('מוזיקה'));
  await click(infoButton('מוזיקה'));
  assert.match(service.querySelector('[role=region]').textContent,/הגברה.*קלידים/);
  await click(button(service,'בחר קטגוריה קיימת'));
  await click(categoryButton('אטרקציות'));
  assert.equal(service.querySelector('button[aria-label="הסר קטגוריה מוזיקה"]'),null,'selected category was replaced');
  assert.ok(service.querySelector('button[aria-label="הסר קטגוריה אטרקציות"]'));
  assert.equal(calls.categoryReads,beforeReads,'information disclosure and selection do not fetch data');
  const cat=service.querySelector('input[placeholder="או הקלד קטגוריה חדשה"]');
  await input(cat,'צילום ואמנות');await click(cat.parentElement.querySelector('button'));
  await click(service.querySelector('button[role=switch]'));
  await click(service.querySelector('summary'));
  await input(service.querySelector('input[lang=en]'),'Photography');
  const save=button(service,'שמור');assert.ok(save);
  await React.act(async()=>{save.click();save.click();await pause(100);});
  assert.equal(calls.create.length,1,'double save is guarded');
  assert.equal(calls.translation,1);
  assert.ok(findDialog('שירות חדש'),'failed English write keeps form open');
  assert.match(service.textContent,/ללא יצירת כפילות/);
  await click(button(service,'שמור'));
  await React.act(async()=>{await pause(50);});
  assert.equal(calls.create.length,1,'retry does not recreate the catalog service');
  assert.equal(calls.update.length,1);
  assert.equal(calls.update[0].id,'created-service');
  assert.equal(calls.translation,2);
  assert.equal(calls.create[0].category,'צילום ואמנות');
  assert.equal(calls.create[0].base_price,250);
  assert.equal(calls.create[0].default_includes_vat,true);
  assert.equal(document.querySelectorAll('[role=dialog]').length,2);
  assert.equal(packageName.value,'חבילת בר מצווה');assert.equal(packagePrice.value,'5500');
  assert.equal(pkg.querySelector('#new-package-service-created-service').getAttribute('aria-checked'),'true');
  assert.equal(pkg.querySelector('#new-package-service-catalog-existing').getAttribute('aria-checked'),'true');
  assert.equal(saved.length,0,'creating a catalog service does not submit or add a standalone event row');
  await click(button(pkg,'צור חבילה'));
  assert.equal(saved.length,1);
  assert.deepEqual(saved[0].filter(row=>!row.is_package_main_item).map(row=>row.service_id),['catalog-existing','created-service']);
  assert.equal(saved[0].find(row=>row.is_package_main_item).custom_price,5500);
  assert.equal(calls.submitted,0);
 }finally{await React.act(async()=>root.unmount());qc.clear();await pause(80);}
});
