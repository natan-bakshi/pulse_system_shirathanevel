import { jsPDF } from "npm:jspdf@4.2.0";
import { agreementFont } from "./agreementFont.ts";
import { digest } from "./agreementRules.ts";
import { loadAgreementBackground, agreementPdfMargins } from "./agreementPdfBackground.ts";
import { localizedAgreement } from "./closingLanguage.ts";
import { exceptionalChargesEnabled } from "./closingClauses.ts";

// The signed snapshot is immutable. This renderer changes its presentation, not its contents.
export async function makeAgreementPdf(a, config={}) {
  const doc=new jsPDF({unit:"mm",format:"a4",compress:true});
  const background=await loadAgreementBackground(config);
  const margins=agreementPdfMargins(config);
  doc.addFileToVFS("NotoSansHebrew.ttf",agreementFont);
  doc.addFont("NotoSansHebrew.ttf","Agreement","normal");
  doc.setFont("Agreement");
  const s=localizedAgreement(a.snapshot,a.signature?.language),english=a.signature?.language==="en",right=!english;
  const ink=[42,38,37],muted=[104,99,95],red=[127,29,29];
  const t=(he,en)=>english?en:he;
  const money=n=>new Intl.NumberFormat(english?"en-US":"he-IL",{maximumFractionDigits:2}).format(Number(n)||0)+" "+s.currency;
  doc.setProperties({title:t("הסכם חתום — ","Signed agreement — ")+s.event_name,author:"שירת הנבל",subject:a.id});
  let y=margins.top;
  function header(){
    if(background){
      const p=doc.getImageProperties(background.data);
      const scale=Math.max(210/p.width,297/p.height);
      const width=p.width*scale,height=p.height*scale;
      doc.addImage(background.data,background.format,(210-width)/2,(297-height)/2,width,height,undefined,"FAST");
    }else{
      doc.setDrawColor(227,218,207);doc.line(18,281,192,281);
    }
  }
  function pageIf(height=10){if(y+height>297-margins.bottom){doc.addPage();header();y=margins.top;}}
  header();
  function lines(value,size=10,color=ink,pad=2){
   doc.setFontSize(size);doc.setTextColor(...color);
   const parts=String(value??"").split(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g);
   for(let i=0;i<parts.length;i++){
     if(i%3===1){
       const url=parts[i+1];
       for(const label of doc.splitTextToSize(parts[i],174)){
         pageIf(size*.46+2);doc.setFontSize(size);doc.setTextColor(...red);
         doc.text(label,right?192:18,y,{align:right?"right":"left",isInputVisual:false,isOutputVisual:true,isInputRtl:/[\u0590-\u05ff]/.test(label),isOutputRtl:false});
         const width=Math.min(174,doc.getTextWidth(label)+2);
         doc.link(right?192-width:18,y-size*.45,width,size*.65,{url});
         y+=size*.46+1.8;
       }
       i++;continue;
     }
     if(!parts[i])continue;
     for(const part of doc.splitTextToSize(parts[i],174)){
       pageIf(size*.46+2);doc.setFontSize(size);doc.setTextColor(...color);
       const rtl=/[\u0590-\u05ff]/.test(part);
       doc.text(part,right?192:18,y,{align:right?"right":"left",isInputVisual:false,isOutputVisual:true,isInputRtl:rtl,isOutputRtl:false});
       y+=size*.46+1.8;
     }
   }
   y+=pad;
  }
  function section(label){
    pageIf(20);y+=5;doc.setFontSize(12);doc.setTextColor(...red);
    doc.text(label,right?192:18,y+3,{align:right?"right":"left",isInputVisual:false,isOutputVisual:true,isInputRtl:!english,isOutputRtl:false});
    doc.setDrawColor(227,218,207);doc.line(18,y+6,192,y+6);y+=12;
  }
  doc.setFontSize(11);doc.setTextColor(...red);doc.text(t("שירת הנבל","Shirat Hanevel"),105,y,{align:"center",isInputVisual:false,isOutputVisual:true,isInputRtl:!english,isOutputRtl:false});y+=8;
  doc.setFontSize(19);doc.text(t("הסכם ואישור אירוע","Event agreement & confirmation"),105,y,{align:"center",isInputVisual:false,isOutputVisual:true,isInputRtl:!english,isOutputRtl:false});y+=10;
  doc.setFontSize(15);doc.setTextColor(...ink);for(const titleLine of doc.splitTextToSize(String(s.event_name||""),170)){pageIf(9);doc.text(titleLine,105,y,{align:"center",isInputVisual:false,isOutputVisual:true,isInputRtl:/[\u0590-\u05ff]/.test(titleLine),isOutputRtl:false});y+=8;}y+=1;
  doc.setDrawColor(227,218,207);doc.line(18,y,192,y);y+=6;
  lines(t("מזהה הסכם: ","Agreement ID: ")+a.id+"  ·  "+t("גרסה: ","Version: ")+a.version,9,muted);
  lines(t("נחתם: ","Signed: ")+a.signed_at,9,muted);
  section(t("פרטי האירוע והחותם","Event & signatory"));
  lines(t("לקוח/ה: ","Client: ")+s.recipient_name+"  ·  "+t("טלפון: ","Phone: ")+s.recipient_phone);
  lines(t("מועד האירוע: ","Event date: ")+(s.event_date||"")+"  ·  "+t("מחיר כולל: ","Total: ")+money(s.total));
  lines(t("חותם/ת: ","Signed by: ")+a.signature.name+(a.signature.role?"  ·  "+a.signature.role:"")+(a.signature.id_last4?"  ·  "+(a.signature.id_type==="passport"?t("דרכון, 4 תווים אחרונים: ","Passport, last 4 characters: "):t("ת.ז., 4 ספרות אחרונות: ","ID, last 4 digits: "))+a.signature.id_last4:""));
  section(t("פרטי הצעת המחיר","Quote details"));
  if(s.quote_file?.file_uri&&a.signature_hash){
    pageIf(14);
    const label=t("פתיחת הצעת המחיר המלאה (PDF)","Open full quotation (PDF)");
    const url="https://pulse-system.base44.app/functions/eventAgreement?kind=signed_quote&id="+encodeURIComponent(a.id)+"&proof="+encodeURIComponent(a.signature_hash);
    doc.setTextColor(...red);doc.setFontSize(10);
    doc.text(label,right?192:18,y+2,{align:right?"right":"left",isInputVisual:false,isOutputVisual:true,isInputRtl:right,isOutputRtl:false});
    doc.link(18,y-6,174,12,{url});y+=12;
  }
  lines(s.quote_text||s.quote||"",10,ink,1);
  section(t("תנאי ההתקשרות","Agreement terms"));
  lines(s.terms,10,ink,1);
  section(t("אישורים והרשאות","Consents & authorizations"));
  for(const c of s.clauses||[]){
    pageIf(20);lines(c.label,11,red,0);lines(c.text,10,ink,0);
    lines(t("אושר במפורש: ","Explicitly accepted: ")+(a.signature.accepted?.[c.code]?t("כן","Yes"):t("לא","No")),9,muted,4);
  }
  section(t("אבני הדרך לתשלום","Payment milestones"));
  for(const [i,m] of (s.milestones||[]).entries())lines(m.label+"  ·  "+money(m.amount)+"  ·  "+(i===0&&m.amount>0&&s.deposit_paid_at_creation?t("שולם — הושלם","Paid — completed"):t("עד ","Due ")+m.due_date),10,ink,1);
  if((s.clauses||[]).some(c=>c.code==="token")){
  lines(t("תקרת חיוב רגיל: ","Regular charge limit: ")+money(s.regular_cap));
  if(exceptionalChargesEnabled(s))lines(t("תקרת חיוב חריג: ","Exceptional charge limit: ")+money(s.exceptional_cap));
  }
  lines(t("דרישות סגירה: חתימה","Closing requirements: signature")+(a.require_token?t(" וכרטיס מאומת"," and verified card"):t("; ללא חובת כרטיס","; card not required"))+(a.require_deposit?t(" ומקדמה"," and deposit"):t("; ללא חובת מקדמה","; deposit not required")));
  if((s.clauses||[]).some(c=>c.code==="token")&&exceptionalChargesEnabled(s))lines(s.exceptional_notice?t("הודעה לפני חיוב חריג: לפחות ","Exceptional charge notice: at least ")+s.exceptional_notice_days+t(" ימים, עם אפשרות לתשלום חלופי."," days, with an alternative payment option."):t("ללא חובת הודעה מקדימה לחיוב חריג במסגרת הרשאה זו.","No advance notice is required for an exceptional charge under this authorization."));
  pageIf(73);section(t("חתימה ואימות","Signature & verification"));
  const sigY=y;
  doc.setDrawColor(222,211,200);doc.roundedRect(18,sigY-4,174,45,2,2,"S");
  doc.setDrawColor(...ink);doc.setLineWidth(0.45);
  for(const stroke of a.signature.strokes||[])for(let i=1;i<stroke.length;i++)doc.line(27+stroke[i-1][0]*155,sigY+stroke[i-1][1]*32,27+stroke[i][0]*155,sigY+stroke[i][1]*32);
  y=sigY+45;
  lines(t("הטלפון אומת באמצעות קוד חד־פעמי: ","Phone verified using a one-time code: ")+(a.signature.verified_at||a.verified_at),9,muted);
  lines(t("טביעת תוכן: ","Content hash: ")+a.content_hash,8,muted,0);
  lines(t("טביעת חתימה: ","Signature hash: ")+a.signature_hash,8,muted,0);
  const legacyText=((s.quote_text||"")+"\n"+(s.terms||"")+"\n"+(s.clauses||[]).map(c=>c.text).join("\n")).replace(/\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)/g,"");
  const links=[...new Set(legacyText.match(/https?:\/\/[^\s<>"\]]+/g)||[])];
  if(links.length)section(t("קישורים הנזכרים בהסכם","Links referenced in the agreement"));
  for(const url of links){pageIf(16);const top=y;lines(url,8,muted,0);doc.link(18,top-4,174,y-top+4,{url});}
  const pages=doc.getNumberOfPages();
  if(!background)for(let i=1;i<=pages;i++){doc.setPage(i);doc.setFontSize(8);doc.setTextColor(...muted);doc.text(i+" / "+pages,105,297-Math.min(margins.bottom/2,14),{align:"center"});}
  return new Uint8Array(doc.output("arraybuffer"));
}
export async function persistAgreementPdf(client,a) {
  if(a.pdf_uri)return a;
  const config=Object.fromEntries((await client.entities.AppSettings.list()).map(r=>[r.setting_key,r.setting_value]));
  const bytes=await makeAgreementPdf(a,config);
  const pdfHash=await digest(bytes);
  const upload=await client.integrations.Core.UploadPrivateFile({file:new File([bytes],"agreement-"+a.id+".pdf",{type:"application/pdf"})});
  if(!upload?.file_uri)throw new Error("שמירת PDF נכשלה");
  return client.entities.EventAgreement.update(a.id,{pdf_uri:upload.file_uri,pdf_hash:pdfHash,pdf_state:"ready"});
}