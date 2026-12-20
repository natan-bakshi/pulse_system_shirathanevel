import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {JSDOM} from "jsdom";
import fs from "node:fs";
import path from "node:path";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);

test("admin closing switch starts checked, hides and restores only exceptional controls; regular-only collection has no exceptional option",async()=>{
 const app=process.cwd(),file=path.join(app,"node_modules",".cache","pulse-tests","closing-exceptional-dialog.cjs");
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const codes=["terms","token","regular","exceptional","fee","changes"];
 const clauses=codes.map(code=>({code,label:code==="exceptional"?"חיובים חריגים לפי ההסכם":code,text:`text-${code}`}));
 const milestone={id:"m1",label:"Payment",amount:500,due_date:"2030-01-01",cumulative_amount:500};
 const variant={terms:"Terms",clauses,milestones:[milestone]};
 const preview={...variant,sourceHash:"hash",total:500,currency:"ILS",deposit:500,require_token:true,require_deposit:true,exceptional_enabled:true,regular_cap:500,exceptional_cap:1000,exceptional_notice:true,exceptional_notice_days:3,send_copy:true,form_language:"he",message_language:"he",available_languages:["he","en"],available_languages_without_exceptional:["he","en"],english_terms_configured:true,english_missing:[],translations:{he:variant,en:variant},contacts:[],notifications:{enabled:true,days:3,time:"09:00",template:"Reminder",notify_admin:true}};
 const calls=[];
 globalThis.__closingDialogApi={agreementAction:async(action,body)=>{calls.push({action,body});return action==="preview"?structuredClone(preview):action==="create"?{id:"fake"}:{current:null};},
  base44:{entities:{EventAgreement:{subscribe:()=>()=>{}}},functions:{invoke:async(_name,body)=>{calls.push({action:body.action,body});return {data:{snapshot:{...preview,exceptional_enabled:false,clauses:clauses.filter(c=>c.code!=="exceptional"),total:500},name:"Synthetic",hash:"signed",version:1,signedAt:"2026-01-01",milestones:[milestone],notices:[]}};}}}};
 await build({stdin:{contents:`export {default as Panel} from './src/components/billing/EventClosingPanel.jsx'; export {default as Charge} from './src/components/billing/AgreementChargeForm.jsx';`,resolveDir:app},bundle:true,platform:"node",format:"cjs",target:"node20",outfile:file,alias:{"@":path.join(app,"src")},external:["react","react-dom","react/jsx-runtime","react-dom/client","@tanstack/react-query"],logLevel:"silent",plugins:[{name:"offline",setup(b){
  b.onResolve({filter:/^@\/api\/base44Client$/},()=>({path:"base",namespace:"fake"}));
  b.onResolve({filter:/^@\/lib\/agreementApi$/},()=>({path:"api",namespace:"fake"}));
  b.onResolve({filter:/^@\/i18n\/LanguageProvider$/},()=>({path:"lang",namespace:"fake"}));
  b.onResolve({filter:/^sonner$/},()=>({path:"toast",namespace:"fake"}));
  b.onResolve({filter:/MilestoneScheduleEditor|CurrentPaymentSchedule/},()=>({path:"stub",namespace:"fake"}));
  b.onLoad({filter:/.*/,namespace:"fake"},({path})=>({contents:{
   base:"export const base44=globalThis.__closingDialogApi.base44;",
   api:"export const agreementAction=(...a)=>globalThis.__closingDialogApi.agreementAction(...a);export const agreementError=e=>e.message;export const statusLabel=s=>s;",
   lang:"export const useLanguage=()=>({t:x=>x,locale:'he',dir:'rtl'});",
   toast:"export const toast={success:()=>{}};",
   stub:"export default function Stub(){return null;}"
  }[path]}));
 }}]});
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:"https://test.invalid",pretendToBeVisual:true});
 for(const key of ["window","document","navigator","HTMLElement","Element","Node","DocumentFragment","ShadowRoot","MutationObserver","getComputedStyle","requestAnimationFrame","cancelAnimationFrame","Event","CustomEvent","MouseEvent","KeyboardEvent","DOMRect","EventTarget","NodeFilter","HTMLInputElement","HTMLButtonElement","HTMLSelectElement","HTMLTextAreaElement","SVGElement"])Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 if(!globalThis.PointerEvent)globalThis.PointerEvent=dom.window.MouseEvent;
 for(const [name,fn] of Object.entries({scrollIntoView(){},hasPointerCapture(){return false;},setPointerCapture(){},releasePointerCapture(){}}))if(!HTMLElement.prototype[name])HTMLElement.prototype[name]=fn;
 const React=require("react"),{createRoot}=require("react-dom/client"),{QueryClient,QueryClientProvider}=require("@tanstack/react-query"),{Panel,Charge}=require(file);
 const qc=new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}}),root=createRoot(document.getElementById("root")),h=React.createElement;
 const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const click=async el=>{assert.ok(el);await React.act(async()=>{el.click();await pause(20);});};
 const button=text=>[...document.querySelectorAll("button")].find(el=>el.textContent.trim()===text);
 const label=text=>[...document.querySelectorAll("label")].find(el=>el.textContent.trim().startsWith(text));
 const input=async(el,value)=>{assert.ok(el);await React.act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,value);el.dispatchEvent(new Event("input",{bubbles:true}));await pause(5);});};
 const event={id:"fake-event",event_name:"Synthetic event"};
 try{
  await React.act(async()=>{root.render(h(QueryClientProvider,{client:qc},h(Panel,{event})));await pause(50);});
  await click(button("הכן טופס לסגירת אירוע"));
  const toggle=()=>label("כלול הרשאה לחיוב מקרי קצה").querySelector("input");
  assert.equal(toggle().checked,true);
  assert.ok(label("תקרת חיוב חריג"));assert.ok(label("חיובים חריגים לפי ההסכם"));
  await click(toggle());assert.equal(toggle().checked,false);
  assert.equal(label("תקרת חיוב חריג"),undefined);
  assert.equal(label("חיובים חריגים לפי ההסכם"),undefined);
  assert.ok(label("תקרת חיוב רגיל"));assert.equal(label("חובת כרטיס").querySelector("input").checked,true);
  assert.equal(label("חובת מקדמה").querySelector("input").checked,true);
  await click(toggle());assert.ok(label("תקרת חיוב חריג"));
  await click(toggle());
  await input(label("שם מלא").querySelector("input"),"Synthetic client");
  await input(label("טלפון הלקוח").querySelector("input"),"0500000000");
  await click(label("שלח קישור לחתימה").querySelector("input"));
  await click(button("שמור את הטופס והכן לשליחה"));
  const created=calls.find(c=>c.action==="create");
  assert.ok(created);assert.equal(created.body.exceptional_enabled,false);assert.equal(created.body.require_token,true);assert.equal(created.body.require_deposit,true);
  assert.equal(calls.some(c=>c.action==="issue"),false);

  await React.act(async()=>{root.render(h(Charge,{event,customer:{id:"payer",name:"Test"},card:{id:"card",card_suffix:"0000"},onFinished:()=>{}}));await pause(50);});
  assert.ok(document.querySelector('option[value="regular"]'));assert.equal(document.querySelector('option[value="exceptional"]'),null);
  assert.doesNotMatch(document.body.textContent,/חיוב חריג|חריגה|הודעה מקדימה/);
  assert.ok(label("אבן דרך"));assert.equal(calls.filter(c=>c.action==="charge_context").length,1);
  assert.equal(calls.some(c=>["charge","charge_notice"].includes(c.action)),false);
 }finally{await React.act(async()=>root.unmount());qc.clear();await pause(30);}
});
