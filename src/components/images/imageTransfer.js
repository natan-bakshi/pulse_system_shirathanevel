// DataTransfer.files is available on drop; clipboard implementations may expose
// only items. Never read clipboard text/HTML or fetch a remote URL implicitly.
export function firstTransferredFile(transfer) {
  if (!transfer) return null;
  const files=Array.from(transfer.files||[]);
  if (!files.length) for (const item of Array.from(transfer.items||[])) {
    if(item.kind==='file') {const file=item.getAsFile?.();if(file)files.push(file);}
  }
  return files.find(file=>file.type?.startsWith('image/'))||files[0]||null;
}
export function hasFileTransfer(transfer) {
  return !!transfer&&(Array.from(transfer.types||[]).includes('Files')||
    Array.from(transfer.items||[]).some(item=>item.kind==='file')||!!transfer.files?.length);
}
export function acceptsImage(file,accept='image/*',maxBytes=Infinity) {
  const type=file?.type?.toLowerCase();
  return !!type&&type.startsWith('image/')&&file.size>0&&file.size<=maxBytes&&
    accept.split(',').some(rule=>{rule=rule.trim().toLowerCase();return rule.endsWith('/*')?type.startsWith(rule.slice(0,-1)):type===rule;});
}
export function readImageDataURL(file) {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(String(reader.result));
    reader.onerror=()=>reject(reader.error||Error('Image read failed'));
    reader.onabort=()=>reject(Error('Image read aborted'));
    reader.readAsDataURL(file);
  });
}
