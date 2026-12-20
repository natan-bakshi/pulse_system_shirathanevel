import test from "node:test";
import assert from "node:assert/strict";
import {build} from "esbuild";
import {jsPDF} from "jspdf";

// Use the actual PDF writer, collecting the text passed to its renderer.
globalThis.__realJsPDF=jsPDF;
globalThis.__agreementPdfText=[];
const bundle=await build({entryPoints:["base44/shared/agreementPdf.ts"],bundle:true,platform:"node",format:"esm",write:false,plugins:[{name:"record-pdf-text",setup(b){
 b.onResolve({filter:/^npm:jspdf/},()=>({path:"pdf",namespace:"fixture"}));
 b.onLoad({filter:/.*/,namespace:"fixture"},()=>({contents:`export class jsPDF {constructor(...args){
 const doc=new globalThis.__realJsPDF(...args);const original=doc.text;
 doc.text=function(value,...rest){globalThis.__agreementPdfText.push(String(value));return original.call(this,value,...rest);};
 return doc;}}`}));
}}]});
const {makeAgreementPdf}=await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].text).toString("base64"));
const base={id:"synthetic",version:1,signed_at:"2026-01-01",require_token:true,require_deposit:false,content_hash:"c".repeat(64),signature_hash:"b".repeat(64),signature:{name:"Test",accepted:{token:true,regular:true},strokes:[]},snapshot:{event_name:"Test",event_date:"2030-01-01",currency:"ILS",total:1000,terms:"Terms",milestones:[{label:"Payment",amount:1000,due_date:"2030-01-01"}],require_token:true,regular_cap:1000,exceptional_cap:2000,exceptional_notice:true,exceptional_notice_days:3,clauses:[{code:"token",label:"Security card",text:"Manual authorization"},{code:"regular",label:"Milestones",text:"Payment by milestones"}]}};
test("real signed PDF emits no exceptional limit/notice when opted out, in Hebrew and English",async()=>{
 for(const language of ["he","en"]){
  for(const enabled of [true,false,undefined]){
   const a=structuredClone(base);a.signature.language=language;
   if(enabled!==undefined)a.snapshot.exceptional_enabled=enabled;
   if(enabled!==false)a.snapshot.clauses.push({code:"exceptional",label:language==="en"?"Exceptional charge consent":"הרשאה לחיוב חריג",text:"200%"});
   globalThis.__agreementPdfText=[];
   const bytes=await makeAgreementPdf(a);
   assert.equal(Buffer.from(bytes).subarray(0,4).toString(),"%PDF");
   const text=globalThis.__agreementPdfText.join(" ");
   assert.match(text,/תקרת חיוב רגיל|Regular charge limit/);
   if(enabled===false)assert.doesNotMatch(text,/חיוב חריג|exceptional charge|200%|2,000/i);
   else assert.match(text,/חיוב חריג|exceptional charge/i);
  }
 }
});
