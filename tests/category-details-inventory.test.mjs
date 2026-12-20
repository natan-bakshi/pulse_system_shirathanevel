import test from 'node:test';
import assert from 'node:assert/strict';
import {readCategoryInventory} from '../src/lib/categoryDetailsCatalog.js';
import {supplierCategoryCatalog} from '../src/lib/supplierFormData.js';

test('category inventory reads all pages and projects only the requested fields',async()=>{
 const calls=[];
 const first=Array.from({length:100},(_,i)=>({id:'s'+i,category:'First',service_name:'Service '+i}));
 const last=[{id:'last',category:'Last',service_name:'Last service'}];
 const entity={list:async(...args)=>{calls.push(args);return args[2]===0?first:last;}};
 const rows=await readCategoryInventory(entity,['id','category','service_name']);
 assert.equal(rows.length,101);
 assert.deepEqual(calls,[['id',100,0,['id','category','service_name']],['id',100,100,['id','category','service_name']]]);
 const result=supplierCategoryCatalog(rows,[{categories:['Supplier only']}],[{setting_key:'events_board_categories',setting_value:'["Last","Board only"]'}],['Edited category']);
 assert.deepEqual(result.find(e=>e.name==='Last'),{name:'Last',onBoard:true,services:['Last service']});
 assert.deepEqual(result.find(e=>e.name==='Board only'),{name:'Board only',onBoard:true,services:[]});
 assert.deepEqual(result.find(e=>e.name==='Supplier only'),{name:'Supplier only',onBoard:false,services:[]});
 assert.ok(result.some(e=>e.name==='Edited category'));
});

test('category inventory fails explicitly on invalid response or non-advancing pagination',async()=>{
 await assert.rejects(readCategoryInventory({list:async()=>null}),/inventory unavailable/);
 const page=Array.from({length:100},(_,i)=>({id:'id'+i}));
 let calls=0;
 await assert.rejects(readCategoryInventory({list:async()=>{calls++;return page;}}),/pagination did not advance/);
 assert.equal(calls,2);
});
