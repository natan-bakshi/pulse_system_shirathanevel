// Where a supplier must report. The location saved on this service in this
// event wins; when it is empty the supplier gets the event location.
// The catalog default is copied to the event service when it is created, so
// editing a default later never changes messages about existing events.
const clean=(value:any)=>typeof value==='string'?value.trim().slice(0,180):'';
export const ownServiceLocation=(eventService:any):string=>clean(eventService?.supplier_location);
export function supplierEventLocation(event:any,eventService:any):string{
 return ownServiceLocation(eventService)||String(event?.location??'');
}
