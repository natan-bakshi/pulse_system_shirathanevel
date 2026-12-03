import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const rows=JSON.parse(fs.readFileSync(new URL('./fixtures/he-en-translation-l70.json',import.meta.url),'utf8'));
test('L70 synthetic Hebrew-English benchmark is complete and safe for provider comparison',()=>{
 assert.ok(rows.length>=30);
 const ids=new Set(rows.map(x=>x.id));
 assert.equal(ids.size,rows.length,'Every benchmark case has a unique ID');
 const categories=new Set(rows.map(x=>x.category));
 for(const category of ['place','religion','colloquial','legal','finance','ambiguity']){
  assert.ok(categories.has(category),category+' must be represented');
 }
 for(const r of rows){
  assert.ok(typeof r.source==='string'&&/[\u0590-\u05ff]/u.test(r.source));
  assert.ok(typeof r.reference==='string');
  assert.ok(Array.isArray(r.must));
  assert.ok(typeof r.risk==='string'&&r.risk.trim());
  if(r.shouldClarify) assert.equal(r.reference,'','Ambiguous sources must not have a guessed authoritative translation');
  else assert.ok(r.reference.length>=10);
  assert.ok(!/\b\d{7,}\b/.test(r.source),'No personal data in benchmark text');
 }
});
