import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);

test('copy page copies the code on tap, removes it from the address and rejects anything but six digits',async()=>{
 const app=process.cwd(),file=path.join(app,'node_modules','.cache','pulse-tests','copy-code.cjs');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 await build({entryPoints:[path.join(app,'src/pages/CopyCode.jsx')],bundle:true,platform:'node',format:'cjs',target:'node20',
  jsx:'automatic',outfile:file,alias:{'@':path.join(app,'src')},external:['react','react-dom','react/jsx-runtime'],logLevel:'silent'});
 const dom=new JSDOM('<html><body><div id="root"></div></body></html>',{url:'https://test.invalid/CopyCode#001234',pretendToBeVisual:true});
 for(const key of ['window','document','navigator','HTMLElement','Element','Node'])
  Object.defineProperty(globalThis,key,{value:dom.window[key],configurable:true,writable:true});
 globalThis.IS_REACT_ACT_ENVIRONMENT=true;
 const React=require('react'),{createRoot}=require('react-dom/client'),Page=require(file).default;
 const copied=[];let refuse=false;
 Object.defineProperty(dom.window.navigator,'clipboard',{value:{writeText:async v=>{if(refuse)throw Error('denied');copied.push(v);}}});
 const host=dom.window.document.getElementById('root');
 const open=async url=>{
  dom.window.history.replaceState(null,'',url);
  const root=createRoot(host);await React.act(async()=>root.render(React.createElement(Page)));return root;
 };
 const tap=()=>React.act(async()=>host.querySelector('button').click());

 let root=await open('/CopyCode#001234');
 assert.match(host.textContent,/001234/);
 assert.equal(dom.window.location.hash,'');
 assert.equal(copied.length,0);
 await tap();
 assert.deepEqual(copied,['001234']);
 assert.match(host.textContent,/הקוד הועתק/);
 await React.act(async()=>root.unmount());

 refuse=true;root=await open('/CopyCode?lang=en#001234');
 await tap();
 assert.match(host.textContent,/Press and hold the code/);
 assert.equal(dom.window.location.search,'?lang=en');
 await React.act(async()=>root.unmount());

 for(const bad of ['','#12345','#1234567','#<b>1234']){
  root=await open('/CopyCode'+bad);
  assert.equal(host.querySelector('button'),null);
  assert.match(host.textContent,/לא נמצא קוד/);
  await React.act(async()=>root.unmount());
 }
});
