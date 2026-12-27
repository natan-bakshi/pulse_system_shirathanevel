// A job may be dispatched again only when the earlier attempt provably never
// reached WhatsApp. Two stored codes carry that proof on a retry_wait job:
// 429 - the provider refused the request.
// NOT_SENT_CODE - no request left Pulse, the connection never reached the
// provider, or the provider journal shows no such message.
export const NOT_SENT_CODE=460;
export const PROVEN_UNSENT_MAX_ATTEMPTS=6;
export const isProvenUnsentCode=(code:any)=>code===429||code===NOT_SENT_CODE;

// Cloudflare in front of Green answers these itself when it could not open a
// connection to Green (origin down, unreachable, TLS failure).
const NEVER_REACHED=new Set([521,523,525,526]);

// Set by the transport for errors thrown before the provider HTTP request.
export const markNotAttempted=(error:any)=>
  error&&typeof error==='object'?Object.assign(error,{providerNotAttempted:true}):error;

export function provesNotSent(error:any):boolean {
  return error?.providerNotAttempted===true||NEVER_REACHED.has(Number(error?.errorCode));
}
// 5s, 15s, 45s, 2m15s, 6m45s.
export const notSentRetryDelayMs=(attempt:number)=>5000*3**Math.max(0,Math.min(4,attempt-1));
