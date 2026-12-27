// Base44 caps entity list/filter calls per minute for each caller, and every
// backend function of this app shares the service-token allowance. A burst of
// reminders used to exceed it and killed the WhatsApp worker mid-message.
// Wrap a client so a refused call waits and runs again instead of failing.
//
// A 429 means the platform refused the call before running it, so every
// operation, writes included, is safe to repeat. After a 5xx or a network
// error a write may already be stored, so only reads are repeated.
const MAX_TOTAL_WAIT_MS=65_000;      // The platform window is 60 seconds (seen 2026-12-27).
const MAX_READ_RETRIES=2;
const READS=new Set(['get','list','filter','count']);
const wrapped=new WeakMap<object,any>();
const proxies=new WeakSet<object>();
type Options={sleep?:(ms:number)=>Promise<unknown>;maxTotalWaitMs?:number};

const statusOf=(error:any)=>Number(error?.status||error?.response?.status||error?.originalError?.response?.status||0);

export function isRateLimitError(error:any):boolean {
  return statusOf(error)===429||/rate limit exceeded/i.test(String(error?.message||''));
}
export function isTransientDatabaseError(error:any):boolean {
  if(isRateLimitError(error)||statusOf(error)>=500)return true;
  return !statusOf(error)&&(error?.name==='Base44Error'||error?.name==='AxiosError'||error?.name==='TimeoutError');
}
export function rateLimitDelayMs(error:any,attempt:number):number {
  const hinted=Number(String(error?.message||'').match(/retry after\s+(\d+)\s*s/i)?.[1])||
    Number(error?.originalError?.response?.headers?.['retry-after']);
  // Without a hint back off 2, 4, 8, 16 seconds.
  const base=Number.isFinite(hinted)&&hinted>0?hinted*1000:Math.min(16_000,2000*2**(attempt-1));
  // Jitter keeps parallel functions from returning in the same instant.
  return base+250+Math.floor(Math.random()*750);
}
async function callWithRetry(name:string,run:()=>any,options:Options){
  const sleep=options.sleep||((ms:number)=>new Promise(resolve=>setTimeout(resolve,ms)));
  const budget=options.maxTotalWaitMs??MAX_TOTAL_WAIT_MS;
  let waited=0,limited=0,transient=0;
  for(;;){
    try{return await run();}
    catch(error){
      let delay:number;
      if(isRateLimitError(error))delay=rateLimitDelayMs(error,++limited);
      else if(READS.has(name)&&isTransientDatabaseError(error)&&transient<MAX_READ_RETRIES)delay=400*2**transient++;
      else throw error;
      if(waited+delay>budget)throw error;
      waited+=delay;
      if(limited)console.warn('[RateLimit] waiting before repeating '+name);
      await sleep(delay);
    }
  }
}
function wrapEntity(entity:any,options:Options){
  return new Proxy(entity,{get(target,key){
    const value=Reflect.get(target,key,target);
    if(typeof value!=='function'||typeof key!=='string'||key==='subscribe')return value;
    return (...args:any[])=>callWithRetry(key,()=>value.apply(target,args),options);
  }});
}
function wrapEntities(entities:any,options:Options){
  const cache=new Map<any,any>();
  return new Proxy(entities,{get(target,key){
    const value=Reflect.get(target,key,target);
    if(!value||typeof value!=='object'&&typeof value!=='function'||typeof key!=='string')return value;
    if(!cache.has(value))cache.set(value,wrapEntity(value,options));
    return cache.get(value);
  }});
}
function wrapLevel(level:any,options:Options):any {
  const parts:Record<string,any>={};
  const proxy=new Proxy(level,{get(target,key){
    if(key!=='entities'&&key!=='asServiceRole'){
      const value=Reflect.get(target,key,target);
      return typeof value==='function'?value.bind(target):value;
    }
    if(!parts[key]){
      const value=Reflect.get(target,key,target);
      if(!value)return value;
      parts[key]=key==='entities'?wrapEntities(value,options):wrapLevel(value,options);
    }
    return parts[key];
  }});
  proxies.add(proxy);
  return proxy;
}
// The same client always returns the same wrapper, so per-client caches hold.
export function withRateLimitRetry<T=any>(client:T,options:Options={}):T {
  if(!client||typeof client!=='object'||proxies.has(client as any))return client;
  if(!wrapped.has(client as any))wrapped.set(client as any,wrapLevel(client,options));
  return wrapped.get(client as any);
}
