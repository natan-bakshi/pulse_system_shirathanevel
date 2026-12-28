import test from 'node:test';
import assert from 'node:assert/strict';
import {ESLint} from 'eslint';
import globals from 'globals';
import react from 'eslint-plugin-react';

// A component used in JSX without an import passes the build and only throws when
// its dialog opens, which unmounts the whole app (white screen). FIX-010.
const rules={'no-undef':'error','react/jsx-no-undef':'error'};
const eslint=new ESLint({
 overrideConfigFile:true,
 allowInlineConfig:false,
 overrideConfig:[{files:['src/**/*.{js,jsx}'],plugins:{react},rules,
  languageOptions:{globals:globals.browser,parserOptions:{ecmaVersion:'latest',sourceType:'module',ecmaFeatures:{jsx:true}}}}]
});
const problems=results=>results.flatMap(({filePath,messages})=>messages.map(m=>`${filePath}:${m.line} ${m.message}`));

test('no screen uses a component or name that was never imported',async()=>{
 assert.deepEqual(problems(await eslint.lintFiles(['src/**/*.{js,jsx}'])),[]);
});
test('the check catches a missing component import',async()=>{
 const found=problems(await eslint.lintText('export default()=><Textarea/>;',{filePath:'src/sample.jsx'}));
 assert.equal(found.length,1);
 assert.match(found[0],/Textarea/);
});
