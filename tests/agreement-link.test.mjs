import test from 'node:test';
import assert from 'node:assert/strict';
import {checkAgreementAccess,otpWindow,replacementMessage,renewalMessage} from '../base44/shared/agreementLink.ts';
const now=Date.parse('2026-12-21'), token='a'.repeat(72),session='session';
const digest=async v=>'test-'+v;
const current={active:true,link_hash:await digest(token),session_hash:await digest(session),session_expires_at:'2026-12-22'};
const check=(a,b,privateStep=false,time=now)=>checkAgreementAccess(a,b,privateStep,digest,time);
test('active links survive weeks, even with legacy expiry; signing still needs a valid session',async()=>{
 for(const link_expires_at of ['2026-01-01','',undefined]){
  const a={...current,link_expires_at};
  assert.equal(await check(a,{token},false,now+60*86400000),null);
  assert.equal(await check(a,{token,session},true),null);
  assert.equal(await check(a,{token,session},true,now+60*86400000),renewalMessage);
  assert.ok(await check(a,{},true));
 }
});
test('replacement revokes prior link and authenticated tab; cancellation stays separate',async()=>{
 const newer={...current,link_hash:'test-new',session_hash:''};
 for(const privateStep of [false,true]){
  assert.equal(await check(newer,{token,session},privateStep),replacementMessage);
  assert.equal(await check({...current,active:false,superseded_by_id:'new'},{token,session},privateStep),replacementMessage);
  assert.equal(await check({...current,active:false,state:'cancelled'},{token,session},privateStep),'הקישור אינו זמין או בוטל');
 }
});
test('verification quota resets after a day, never within the window',()=>{
 const a={otp_sent_at:'2026-12-21',otp_sends:3,otp_attempts:5};
 assert.equal(otpWindow(a,now+86399999).otp_sends,3);
 assert.equal(otpWindow(a,now+86400000).otp_attempts,0);
});
