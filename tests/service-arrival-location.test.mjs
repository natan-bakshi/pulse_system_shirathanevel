import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {ownServiceLocation,supplierEventLocation} from '../base44/shared/supplierLocation.ts';
import {renderAssignmentWhatsApp} from '../base44/shared/assignmentWhatsApp.ts';
import {supplierFeedAssignment} from '../base44/shared/supplierAssignmentsFeed.ts';
import {supplierEventAffectedService,supplierEventChangeSnapshot} from '../base44/shared/supplierEventChange.ts';
import {arrivalFingerprint,planEventChangeReconfirmation,reconfirmationMatchesEvent}
 from '../base44/shared/eventChangeReconfirmation.ts';
import {assignmentTransitionWhatsAppKey} from '../base44/shared/assignmentTransitionWhatsApp.ts';
import {arrivalChangeForSuppliers,changedArrivalFields,defaultServiceLocation} from '../src/lib/serviceArrival.js';
import {packageDraftOptions,buildNewEventPackageDraft} from '../src/lib/newEventPackageDraft.js';
import {addPoint,readTransportUnits,removePoint,transportPatch,withPoint} from '../src/lib/transportUnits.js';

const SUP='supplier-test-1';
const event={id:'event-test-1',event_date:'2026-11-09',event_time:'19:00',location:'אולם לדוגמה'};
const service=(extra={})=>({id:'service-test-1',event_id:event.id,service_name:'צילום',
 supplier_ids:JSON.stringify([SUP]),supplier_statuses:JSON.stringify({[SUP]:'pending'}),
 supplier_arrival_time:'',is_external:false,...extra});
const supplier={id:SUP,supplier_name:'ספק לדוגמה',phone:'0500000000'};

test('location saved on the event service wins; empty or blank falls back to the event',()=>{
 assert.equal(supplierEventLocation(event,service({supplier_location:' כניסת ספקים '})),'כניסת ספקים');
 for(const empty of [undefined,null,'','   ',7])
  assert.equal(supplierEventLocation(event,service({supplier_location:empty})),event.location);
 assert.equal(supplierEventLocation(null,null),'');
 assert.equal(ownServiceLocation({supplier_location:'א'.repeat(300)}).length,180);
});

test('assignment message shows the service location, and only an empty one shows the event location',()=>{
 const template='מיקום: {{event_location}}';
 assert.equal(renderAssignmentWhatsApp(template,event,service({supplier_location:'סטודיו'}),supplier),'מיקום: סטודיו');
 assert.equal(renderAssignmentWhatsApp(template,event,service(),supplier),'מיקום: '+event.location);
});

test('a catalog default is never applied behind the back of an existing event service',()=>{
 assert.equal(supplierEventLocation(event,service({default_supplier_location:'ברירת מחדל'})),event.location);
});

test('supplier feed gives the effective location, and hides it from a rejected supplier',()=>{
 const row=service({supplier_location:'סטודיו'});
 const active=supplierFeedAssignment(row,event,null,SUP);
 assert.deepEqual([active.location,active.supplier_location,active.original_location],['סטודיו','סטודיו',event.location]);
 const rejected=supplierFeedAssignment({...row,supplier_statuses:JSON.stringify({[SUP]:'rejected'})},event,null,SUP);
 assert.deepEqual([rejected.location,rejected.supplier_location,rejected.original_location],['','','']);
});

test('an event location change skips only services that have their own location',()=>{
 const moved=supplierEventChangeSnapshot(event,{...event,location:'אולם אחר'});
 assert.equal(supplierEventAffectedService(service(),moved),true);
 assert.equal(supplierEventAffectedService(service({supplier_location:'סטודיו'}),moved),false);
 assert.equal(supplierEventAffectedService(service({supplier_arrival_time:'16:00'}),moved),true);
 const both=supplierEventChangeSnapshot(event,{...event,location:'אולם אחר',event_time:'20:00'});
 assert.equal(supplierEventAffectedService(service({supplier_location:'סטודיו'}),both),true);
 assert.equal(supplierEventAffectedService(service({supplier_location:'סטודיו',supplier_arrival_time:'16:00'}),both),false);
});

test('approval of an arrival notice is refused once the location changed again',()=>{
 const approve=(sent,now)=>{
  const row=service(sent);
  const plan=planEventChangeReconfirmation(row,{kind:'arrival_notify',supplierIds:[SUP],
   fingerprint:arrivalFingerprint(row,event)});
  return reconfirmationMatchesEvent({...row,...now,supplier_reconfirmation_context:plan.value},event);
 };
 const sent={supplier_arrival_time:'16:00',supplier_location:'סטודיו'};
 assert.equal(approve(sent,{}),true);
 assert.equal(approve(sent,{supplier_location:'אולם אחר'}),false);
 assert.equal(approve(sent,{supplier_location:''}),false);
 assert.equal(approve({supplier_arrival_time:'16:00'},{}),true,'markers without a location stay valid');
 assert.equal(approve({supplier_arrival_time:'16:00'},{supplier_location:'סטודיו'}),false);
});

test('message key changes with the location but stays as it was for services without one',async()=>{
 const identity={kind:'arrival_notify',eventId:event.id,eventServiceId:'service-test-1',supplierId:SUP,
  templateId:'template-test-1',supplierArrivalTime:'16:00'};
 const plain=await assignmentTransitionWhatsAppKey(identity);
 assert.equal(await assignmentTransitionWhatsAppKey({...identity,supplierLocation:''}),plain);
 assert.notEqual(await assignmentTransitionWhatsAppKey({...identity,supplierLocation:'סטודיו'}),plain);
});

test('assignment dialogs save only what changed',()=>{
 const saved=service({supplier_arrival_time:'16:00',supplier_location:'סטודיו'});
 assert.deepEqual(changedArrivalFields(saved,{arrivalTime:'16:00',location:' סטודיו '}),{});
 assert.deepEqual(changedArrivalFields(saved,{arrivalTime:'16:00',location:''}),{supplier_location:''});
 assert.deepEqual(changedArrivalFields(service(),{arrivalTime:'17:00',location:''}),{supplier_arrival_time:'17:00'});
});

test('the notify question opens only when assigned suppliers are really affected',()=>{
 const ask=(saved,patch)=>arrivalChangeForSuppliers(saved,patch,'צילום');
 assert.deepEqual(ask(service(),{supplier_location:'סטודיו'}),
  {eventServiceId:'service-test-1',serviceName:'צילום',kind:'location',oldValue:'',newValue:'סטודיו'});
 assert.equal(ask(service(),{supplier_location:'סטודיו',supplier_arrival_time:'16:00'}).kind,'both');
 assert.equal(ask(service(),{supplier_arrival_time:'16:00'}).kind,'time');
 assert.equal(ask(service({supplier_ids:'[]'}),{supplier_location:'סטודיו'}),null);
 assert.equal(ask(service({is_external:true}),{supplier_location:'סטודיו'}),null);
 assert.equal(ask(service(),{supplier_location:'סטודיו',supplier_ids:'[]'}),null);
 assert.equal(ask(service({supplier_location:'סטודיו'}),{supplier_location:' סטודיו '}),null);
 assert.equal(ask(service(),{custom_price:5}),null);
 assert.equal(ask(service({supplier_ids:'broken'}),{supplier_location:'סטודיו'}),null);
});

test('a service added to an event starts with its catalog default; an existing one keeps its own value',()=>{
 const catalog=[{id:'photo',service_name:'צילום',default_supplier_location:' סטודיו '},{id:'dj',service_name:'תקליטן'}];
 assert.deepEqual(defaultServiceLocation(catalog[0]),{supplier_location:'סטודיו'});
 assert.deepEqual(defaultServiceLocation(undefined),{supplier_location:''});
 const build=rows=>buildNewEventPackageDraft(rows,packageDraftOptions(catalog,rows),
  {package_name:'חבילה',package_price:'1',selectedServices:['photo','dj']},'temp_pkg');
 assert.deepEqual(build([]).slice(1).map(s=>s.supplier_location),['סטודיו','']);
 const own={id:'row-1',service_id:'photo',supplier_location:'אצל הלקוח'};
 assert.equal(build([own]).find(s=>s.id==='row-1').supplier_location,'אצל הלקוח');
});

test('every place that shows or creates event services uses the shared rules',()=>{
 for(const file of ['src/components/events/EventServicesManager.jsx','src/components/event-details/ServicesCard.jsx'])
  assert.match(fs.readFileSync(file,'utf8'),/<EventServiceEditor\b/,file);
 for(const file of ['src/components/assignments/SupplierAssignmentDialog.jsx','src/components/events/EventsBoard.jsx'])
  assert.match(fs.readFileSync(file,'utf8'),/<AssignmentServiceFields\b/,file);
 for(const name of ['handleEntityEvents','manualTriggerNotification','handleSupplierArrivalTimeChange',
  'cancelAssignmentsAfterDateChange','confirmReassignAfterDateChange','processScheduledPushNotifications',
  'dailyScheduledNotifications','checkAutomatedTriggers','checkPendingAssignments','sendEventReminders',
  'onAssignmentChange','syncEventToGoogleCalendars'])
  assert.match(fs.readFileSync(`base44/functions/${name}/entry.ts`,'utf8'),/supplierEventLocation\(/,name);
});

test('transport points: old rows are readable, edits keep other points, first point is mirrored',()=>{
 const old=readTransportUnits({pickup_point:'תחנה',standing_time:'15:00',quantity:2});
 assert.equal(old.length,2);
 assert.equal(old[0].pickupPoints[0].location,'תחנה');
 const two=addPoint(old,0);
 const edited=withPoint(two,0,1,{contact:{name:'איש קשר'}});
 assert.deepEqual(edited[0].pickupPoints[1].contact,{name:'איש קשר',phone:''});
 assert.equal(edited[0].pickupPoints[0].time,'15:00');
 assert.equal(removePoint(edited,0,1)[0].pickupPoints.length,1);
 const patch=transportPatch(edited);
 assert.equal(patch.standing_time,'15:00');
 assert.deepEqual(readTransportUnits({pickup_point:patch.pickup_point,quantity:2}),edited);
});

test('service editing keeps to the width of a phone and keeps every field and action',()=>{
 const read=file=>fs.readFileSync(file,'utf8');
 const fields=read('src/components/services/ServiceFields.jsx'),editor=read('src/components/services/EventServiceEditor.jsx');
 // Without this a long description or location widens the whole event dialog.
 assert.match(fields,/fitWidth='[^']*\[contain:inline-size\]/);
 assert.match(editor,/<div className=\{`\$\{fitWidth\} mt-1\.5/);
 assert.match(read('src/components/events/EventForm.jsx'),/grid-cols-\[minmax\(0,1fr\)\]/);
 for(const field of ['custom_price','quantity','min_suppliers','includes_vat','show_price_in_quote','price_display_mode',
  'price_display_text','service_name','service_description','client_notes'])
  assert.ok(editor.includes(`id('${field}')`)||editor.includes(`text('${field}')`),field);
 for(const part of ['switchCurrency','SupplierArrivalFields','onSaveGlobalDescription','ContactPicker','addPoint','removePoint'])
  assert.ok(editor.includes(`{${part}`)||editor.includes(`<${part}`)||editor.includes(`${part}(`),part);
});
