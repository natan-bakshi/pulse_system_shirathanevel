import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import {israelDate} from '../base44/shared/leadManagement.js';
import {closingRows,periodRange,summarizeClosings} from '../src/components/lead-management/leadClosings.js';
const require=createRequire(import.meta.url);
const e=(id,by,date,extra={})=>({id,status:'confirmed',event_name:`Event ${id}`,lead_closed_by_id:by,lead_closed_date:date,...extra});

test('responsibility details are shown only in the event card and when creating an event',()=>{
 for(const file of ['components/events/EventsBoard.jsx','components/events/EventCard.jsx','pages/AdminDashboard.jsx','pages/ClientManagement.jsx','pages/EventManagement.jsx'])
  assert.doesNotMatch(fs.readFileSync(`src/${file}`,'utf8'),/LeadSummary|LeadFieldsEditor|LeadDetailsCard|leadDraft|LeadDraft/,file);
 assert.match(fs.readFileSync('src/components/events/EventForm.jsx','utf8'),/!event&&leadManagement\.enabled&&<section[\s\S]*includeClosed=\{false\}/);
 assert.match(fs.readFileSync('src/components/event-details/EventDetailsTabs.jsx','utf8'),/isAdmin&&<LeadDetailsCard/);
});
test('closing date is admin-only in the schema',()=>{
 assert.match(fs.readFileSync('base44/entities/Event.jsonc','utf8'),/"lead_closed_date": \{.*"read": \{"user_condition": \{"role": "admin"\}\}/);
});
test('closing day follows the Israel calendar across a month boundary',()=>{
 assert.equal(israelDate('2026-11-30T22:30:00Z'),'2026-12-01');
 assert.equal(israelDate('bad'),'');
});
test('rows exclude open, cancelled and QA events and use the first agreement completion only as fallback',()=>{
 const rows=closingRows([e('1','a','2026-12-02'),e('2','a','2026-12-02',{status:'cancelled'}),e('3','a','2026-12-02',{status:'quote'}),
  e('4','a','2026-12-02',{stored_card_qa_only:true}),e('5'),e('6','b'),e('7')],
  [{event_id:'1',completed_at:'2026-10-01T10:00:00Z'},{event_id:'5',completed_at:'2026-09-29T10:00:00Z'},{event_id:'5',completed_at:'2026-09-27T10:00:00Z'}]);
 assert.deepEqual(rows.map(r=>[r.event.id,r.date,r.managerId]),[['1','2026-12-02','a'],['5','2026-09-27','unassigned'],['6','','b']]);
});
test('period boundaries, monthly totals and manager filter',()=>{
 assert.deepEqual(periodRange('previous','2027-01-10'),{from:'2026-12-01',to:'2026-12-31'});
 assert.deepEqual(periodRange('month','2028-02-10'),{from:'2028-02-01',to:'2028-02-29'});
 const rows=closingRows([e('1','a','2026-11-30'),e('2','a','2026-12-01'),e('3','b','2026-12-31'),e('4','','2026-12-05'),e('5','b')],[]);
 const all=summarizeClosings(rows,{from:'2026-12-01',to:'2026-12-31'});
 assert.equal(all.total,3);assert.deepEqual(all.totals,{a:1,b:1,unassigned:1});assert.equal(all.managers.at(-1),'unassigned');assert.equal(all.undated.length,1);
 const mine=summarizeClosings(rows,{from:'',to:'',managerId:'a'});
 assert.equal(mine.total,2);assert.deepEqual(mine.months.map(m=>[m.month,m.total]),[['2026-12',1],['2026-11',1]]);assert.equal(mine.undated.length,0);
});
test('report loads only when opened, pages through all events, filters, and stays hidden when disabled',async()=>{
 const file=path.resolve('node_modules/.cache/pulse-tests/lead-closings.cjs');
 const today=israelDate(),calls=[];
 const events=Array.from({length:501},(_,i)=>e(String(i),i%2?'a':'b',today));
 let enabled=true;
 globalThis.__leadApi={entities:{
  AppSettings:{filter:async()=>[{setting_key:'lead_management_v1',setting_value:JSON.stringify({enabled})}]},
  User:{filter:async()=>[{id:'a',full_name:'Dana'},{id:'b',full_name:'Noam'}]},
  Event:{filter:async(q,s,limit,skip)=>{calls.push(skip);return events.slice(skip,skip+limit);}},
  EventAgreement:{filter:async()=>[]}},auth:{me:async()=>({id:'a',role:'admin'})}};
 await build({entryPoints:['src/components/lead-management/LeadClosingsReport.jsx'],bundle:true,platform:'node',format:'cjs',outfile:file,jsx:'automatic',alias:{'@':path.resolve('src')},
  external:['react','react-dom','react/jsx-runtime','react-router-dom','@tanstack/react-query'],logLevel:'silent',plugins:[{name:'offline',setup(b){
   b.onResolve({filter:/^@\/(api\/base44Client|i18n\/LanguageProvider)$/},a=>({path:a.path,namespace:'fake'}));
   b.onLoad({filter:/.*/,namespace:'fake'},a=>({contents:a.path.includes('base44')?'export const base44=globalThis.__leadApi;':"export const useLanguage=()=>({t:x=>x,locale:'he',dir:'rtl'});"}));
 }}]});
 const dom=new JSDOM('<div id="root"></div>',{url:'https://test.invalid',pretendToBeVisual:true});
 for(const key of ['window','document','navigator','HTMLElement','Element','Node','MutationObserver','getComputedStyle','requestAnimationFrame','cancelAnimationFrame','Event','CustomEvent','HTMLSelectElement'])Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 const React=require('react'),{createRoot}=require('react-dom/client'),{QueryClient,QueryClientProvider}=require('@tanstack/react-query'),{MemoryRouter}=require('react-router-dom'),Report=require(file).default;
 const act=async fn=>{await React.act(async()=>{await fn();});for(let i=0;i<10;i++)await React.act(async()=>{await new Promise(r=>setTimeout(r,10));});};
 const mount=async()=>{const root=createRoot(document.getElementById('root')),qc=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
  await act(()=>root.render(React.createElement(QueryClientProvider,{client:qc},React.createElement(MemoryRouter,null,React.createElement(Report)))));return root;};
 let root=await mount();
 assert.match(document.body.textContent,/סגירות לפי מנהל/);assert.deepEqual(calls,[]);
 await act(()=>document.querySelector('button').click());
 assert.deepEqual(calls,[0,500]);
 const total=()=>[...document.querySelectorAll('tfoot td')].map(td=>td.textContent);
 assert.deepEqual(total(),['251','250','501']);
 const select=document.querySelectorAll('select')[1];
 await act(()=>{select.value='a';select.dispatchEvent(new window.Event('change',{bubbles:true}));});
 assert.deepEqual(total(),['250','250']);
 await act(()=>root.unmount());
 enabled=false;root=await mount();assert.equal(document.getElementById('root').textContent,'');await act(()=>root.unmount());
 dom.window.close();delete globalThis.__leadApi;
});
