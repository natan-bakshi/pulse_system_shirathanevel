import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {packageDraftOptions,buildNewEventPackageDraft} from '../src/lib/newEventPackageDraft.js';
const require=createRequire(import.meta.url);
const catalog=[
 {id:'sound',service_name:'הגברה',service_description:'Audio',base_price:700,default_min_suppliers:2},
 {id:'light',service_name:'תאורה',base_price:900,default_min_suppliers:1},
 {id:'photo',service_name:'צילום',base_price:500},
 {id:'bus',service_name:'נסיעה',base_price:300}
];
const form=(selectedServices,overrides={})=>({package_name:'חבילת בדיקה',package_price:'5500',package_includes_vat:true,package_description:'תיאור',selectedServices,...overrides});

test('empty event: all loaded catalog services are available and form builds a nonempty parent/child package',()=>{
 const options=packageDraftOptions(catalog,[]);
 assert.deepEqual(options.map(o=>o.id),['sound','light','photo','bus']);
 const rows=buildNewEventPackageDraft([],options,form(['light','sound','sound']),'temp_pkg_test');
 assert.equal(rows.length,3);
 const [main,...children]=rows;
 assert.equal(main.custom_price,5500);
 assert.equal(main.includes_vat,true);
 assert.equal(main.is_package_main_item,true);
 assert.equal(main.package_name,'חבילת בדיקה');
 assert.equal(main.service_description,'תיאור');
 assert.deepEqual(children.map(s=>s.service_id),['light','sound']);
 assert.ok(children.every(c=>c.parent_package_event_service_id===main.id && c.custom_price===0 && c.includes_vat===true));
 assert.deepEqual(children.map(c=>c.min_suppliers),[1,2]);
 assert.deepEqual(children.map(c=>c.supplier_ids),[[],[]]);
 assert.equal(new Set(rows.map(row=>row.id)).size,3);
});

test('existing standalone remains selectable and retains event-specific values; packaged/external rows stay untouched',()=>{
 const standalone={id:'existing-service',service_id:'sound',service_name:'הגברה מיוחדת',quantity:3,custom_price:123,includes_vat:false,supplier_ids:['synthetic-supplier'],supplier_statuses:{'synthetic-supplier':'pending'},client_notes:'private draft',min_suppliers:4,order_index:20};
 const parent={id:'old-package',service_id:'light',is_package_main_item:true,custom_price:888,order_index:1000};
 const child={id:'old-child',service_id:'photo',parent_package_event_service_id:parent.id,order_index:1001};
 const external={id:'external',service_id:'bus',is_external:true};
 const old=[standalone,parent,child,external];
 const before=structuredClone(old);
 const options=packageDraftOptions(catalog,old);
 assert.deepEqual(options.map(o=>[o.id,o.name]),[['sound','הגברה מיוחדת'],['light','תאורה']]);
 const rows=buildNewEventPackageDraft(old,options,form(['sound','light','photo','bus']),'temp_pkg_test');
 assert.deepEqual(old,before,'input draft not mutated');
 assert.deepEqual(rows[0],{...standalone,parent_package_event_service_id:'temp_pkg_test',is_package_main_item:false,package_id:null,order_index:3001});
 assert.equal(rows[1],parent);assert.equal(rows[2],child);assert.equal(rows[3],external);
 assert.equal(rows.filter(row=>row.service_id==='sound'&&!row.is_package_main_item).length,1);
 assert.equal(rows.filter(row=>row.service_id==='light'&&!row.is_package_main_item).length,1);
 assert.equal(rows[4].order_index,3000);
 assert.equal(rows[5].order_index,3002);
});

test('legacy package members are excluded, missing catalog definitions do not hide an existing standalone',()=>{
 const existing=[{id:'a',service_id:'deleted',service_name:'שירות מותאם'},{id:'b',service_id:'light',package_id:'old-package'}];
 const options=packageDraftOptions(catalog,existing);
 assert.equal(options.some(o=>o.id==='light'),false);
 assert.equal(options[0].name,'שירות מותאם');
 assert.ok(buildNewEventPackageDraft(existing,options,form(['deleted']),'temp_pkg_one'));
});

test('blank name, empty or unavailable selections cannot create an empty package',()=>{
 const options=packageDraftOptions(catalog,[]);
 for (const bad of [form([]),form(['unavailable']),form(['sound'],{package_name:'   '})]) {
  assert.equal(buildNewEventPackageDraft([],options,bad,'temp_pkg_test'),null);
 }
});

test('real React event dialog selects catalog without any event service, searches, checks minimum and stages one priced package',async()=>{
 const {JSDOM}=require('jsdom');
 const esbuild=require('esbuild');
 const app=process.cwd(),file=path.join(app,'node_modules','.cache','pulse-tests','new-event-package-catalog.cjs');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 await esbuild.build({
  stdin:{contents:`export {default as Manager} from './src/components/events/EventServicesManager.jsx';
    export {Dialog,DialogContent,DialogTitle} from './src/components/ui/dialog.jsx';
    export {LanguageProvider} from './src/i18n/LanguageProvider.jsx';
    export {calculateEventFinancials} from './src/components/utils/eventFinancials.jsx';`,resolveDir:app},
  outfile:file,bundle:true,format:'cjs',platform:'node',target:'node20',external:['react','react-dom','react/jsx-runtime','react-dom/client'],
  alias:{'@':path.join(app,'src')},logLevel:'silent',loader:{'.css':'empty'},
  plugins:[{name:'no-live-api',setup(build){
    build.onResolve({filter:/^@\/(?:api\/base44Client|entities\/Service)$/},args=>({path:args.path,namespace:'offline-api'}));
    build.onLoad({filter:/.*/,namespace:'offline-api'},()=>({contents:'const forbidden=new Proxy({}, {get(){throw Error("Live API is forbidden in this test")}});export const base44=forbidden;export const Service=forbidden;',loader:'js'}));
    // The rich text editor is unrelated and closed throughout this dialog test.
    build.onResolve({filter:/^react-quill$/},()=>({path:'quill',namespace:'unused-widget'}));
    build.onLoad({filter:/.*/,namespace:'unused-widget'},()=>({contents:'export default function Quill(){return null}',loader:'js'}));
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
 const React=require('react'),{createRoot}=require('react-dom/client');
 const {Manager,Dialog,DialogContent,DialogTitle,LanguageProvider,calculateEventFinancials}=require(file),h=React.createElement;
 const root=createRoot(document.getElementById('root'));
 const saved=[];let submits=0;
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 const click=async el=>{assert.ok(el,'expected clickable element');await React.act(async()=>{el.click();await pause(15);});};
 const input=async(el,value)=>{assert.ok(el);await React.act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));await pause(5);});};
 const button=(scope,label)=>[...scope.querySelectorAll('button')].find(el=>el.textContent.trim()===label);
 try{
  await React.act(async()=>{root.render(h(LanguageProvider,null,h(Dialog,{open:true,onOpenChange:()=>{}},h(DialogContent,{'aria-describedby':undefined},h(DialogTitle,null,'Event editor'),h('form',{onSubmit:e=>{e.preventDefault();submits++;}},h(Manager,{allServices:catalog,allSuppliers:[],allPackages:[],selectedServices:[],onServicesChange:rows=>saved.push(rows),onAllInclusiveChange:()=>{}}))))));await pause(40);});
  await click(button(document,'צור חבילה'));
  const dialog=[...document.querySelectorAll('[role=dialog]')].find(el=>el.textContent.includes('יצירת חבילה חדשה'));
  assert.ok(dialog);
  const create=button(dialog,'צור חבילה');
  assert.equal(create.disabled,true);
  const name=dialog.querySelector('input:not([type=number]):not([placeholder])');
  await input(name,'חבילת בר מצווה');
  await input(dialog.querySelector('input[type=number]'),'5500');
  assert.equal(create.disabled,true);
  const search=dialog.querySelector('input[placeholder="חיפוש שירותים..."]');
  assert.ok(dialog.querySelector('#new-package-service-sound'));
  await input(search,'תאורה');
  assert.equal(dialog.querySelector('#new-package-service-sound'),null);
  await click(dialog.querySelector('#new-package-service-light'));
  assert.equal(create.disabled,false);
  await input(search,'הגברה');
  await click(dialog.querySelector('#new-package-service-sound'));
  assert.match(dialog.textContent,/2 שירותים נבחרים/);
  await click(dialog.querySelector('#new-package-service-light'));
  await click(dialog.querySelector('#new-package-service-sound'));
  assert.equal(create.disabled,true,'zero selected again');
  await click(dialog.querySelector('#new-package-service-sound'));
  await click(dialog.querySelector('#new-package-service-light'));
  const vat=[...dialog.querySelectorAll('[role=checkbox]')].find(el=>!el.id.startsWith('new-package-service-'));
  await click(vat);
  await click(create);
  assert.equal(saved.length,1);
  assert.equal(saved[0].length,3);
  assert.equal(submits,0,'does not submit the outer event form');
  const result=calculateEventFinancials({primary_currency:'ILS'},saved[0],[],0.18);
  assert.ok(Math.abs(result.finalTotal-5500)<0.001,'includes VAT exactly once');
  assert.equal(document.querySelectorAll('[role=dialog]').length,1);
 }finally{await React.act(async()=>root.unmount());await pause(80);}
});

test('package main placeholders cannot reserve catalog IDs, receive child suppliers or be removed with a child',()=>{
 const source=fs.readFileSync('src/components/events/EventServicesManager.jsx','utf8');
 assert.match(source,/selectedServices\.filter\(s => s\.is_package_main_item \|\| s\.service_id !== serviceId\)/);
 assert.match(source,/if \(!s\.is_package_main_item && s\.service_id === selectedServiceForSupplier\.service_id\)/);
 assert.equal((source.match(/selectedServices\.some\(s => !s\.is_package_main_item && s\.service_id === service(?:\.id|Id)\)/g)||[]).length,3);
 const save=fs.readFileSync('src/components/events/EventForm.jsx','utf8');
 assert.match(save,/const created = await EventService\.create\(data\);[\s\S]*tempIdMap\[pkgItem\.id\] = created\.id/);
 assert.match(save,/parentId = tempIdMap\[parentId\]/);
 assert.match(save,/parent_package_event_service_id: serviceItem\.is_external \? null : parentId/);
});
