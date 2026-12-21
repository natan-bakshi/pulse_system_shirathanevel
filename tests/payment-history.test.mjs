import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {recordedPayment} from '../base44/shared/paymentHistory.js';

test('only completed approved provider payments enter history',()=>{
  const link={is_payment_link:true};
  for(const payment_status of ['failed','pending','cancelled',undefined,'completed']){
    assert.equal(recordedPayment({...link,payment_status}),false);
    assert.equal(recordedPayment({...link,payment_status,invoice4u_clearing_status:'approved'}),payment_status==='completed');
  }
  assert.equal(recordedPayment({stored_card_operation_id:'x',payment_status:'completed'}),false);
  assert.equal(recordedPayment({payment_status:'completed',invoice4u_clearing_status:'failed'}),false);
  assert.equal(recordedPayment({payment_status:'completed',invoice4u_clearing_status:'approved',agreement_id:'a'}),false);
  assert.equal(recordedPayment({payment_method:'cash'}),true);
  assert.equal(recordedPayment({payment_status:'completed'}),true);
});
test('rapid clicks save once and release before refresh, failure keeps form',async()=>{
  const src=readFileSync('src/pages/EventDetails.jsx','utf8');
  const body=src.split('const handleAddPayment = useCallback(async () => {')[1].split('\n  }, [eventId, paymentForm')[0];
  let resolve,calls=0,busy=false,closed=0,rows=[],alerts=0;
  const deps={paymentSaveRef:{current:false},uploadingReceipt:false,setSavingPayment:v=>busy=v,
    paymentForm:{amount:'10',payment_date:'2026-01-01'},eventId:'e',event:{},
    base44:{entities:{Payment:{create:()=>++calls===1?new Promise(r=>resolve=r):Promise.reject(Error())}}},
    queryClient:{setQueryData:(k,f)=>rows=f(rows),invalidateQueries:()=>{}},
    setShowPaymentDialog:()=>closed++,setPaymentForm:()=>{},refreshStoredCardPolicy:()=>new Promise(()=>{}),
    console:{error:()=>{}},alert:()=>alerts++,uiTranslate:x=>x};
  const save=Function(...Object.keys(deps),'return async()=>{'+body+'} ')(...Object.values(deps));
  const first=save(); await save(); assert.equal(calls,1); assert.equal(busy,true);
  resolve({id:'p'}); await first; assert.equal(closed,1); assert.equal(rows.length,1); assert.equal(busy,false);
  await save(); assert.equal(alerts,1); assert.equal(closed,1); assert.equal(busy,false);
});
