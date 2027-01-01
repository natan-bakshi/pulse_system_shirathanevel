import {readEvidenceImage} from './consentEvidence.ts';

// ID photos are encrypted before upload, each with its own key in the admin-only record.
// The platform cannot be relied on to delete a private file, so erasing the key is what
// makes the photo unreadable for good; the file itself is deleted too where that works.
export const clearedPhoto={image_uri:'',image_key:'',image_type:'',image_file_id:'',image_uploaded_at:''};
const toBase64=(bytes:Uint8Array)=>{let text='';for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(text);};
const fromBase64=(text:string)=>Uint8Array.from(atob(text),c=>c.charCodeAt(0));

export async function storeIdentityPhoto(service:any,value:any){
 const {bytes,type}=readEvidenceImage(value);
 const raw=crypto.getRandomValues(new Uint8Array(32)),iv=crypto.getRandomValues(new Uint8Array(12));
 const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt']);
 const sealed=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv},key,bytes));
 const file=new File([iv,sealed],'client-id-'+crypto.randomUUID()+'.bin',{type:'application/octet-stream'});
 const uploaded=await service.integrations.Core.UploadPrivateFile({file});
 if(!uploaded?.file_uri)throw new Error('upload failed');
 return {image_uri:uploaded.file_uri,image_key:toBase64(raw),image_type:type,image_file_id:uploaded.file_id||'',image_uploaded_at:new Date().toISOString()};
}
export async function openIdentityPhoto(service:any,row:any){
 const {signed_url}=await service.integrations.Core.CreateFileSignedUrl({file_uri:row.image_uri,expires_in:60});
 const response=await fetch(signed_url);
 if(!response.ok)throw new Error('photo unavailable');
 const data=new Uint8Array(await response.arrayBuffer());
 const key=await crypto.subtle.importKey('raw',fromBase64(row.image_key),'AES-GCM',false,['decrypt']);
 const bytes=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:data.subarray(0,12)},key,data.subarray(12)));
 return `data:${row.image_type};base64,${toBase64(bytes)}`;
}
// Call only after the key was erased from the record. Failure leaves an unreadable file.
export async function deletePhotoFile(service:any,row:any){
 if(row?.image_file_id)await service.integrations.Core.DeleteFile({file_id:row.image_file_id}).catch(()=>{});
}
