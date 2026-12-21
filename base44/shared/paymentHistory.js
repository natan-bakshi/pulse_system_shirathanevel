// Provider attempts must survive for callbacks, reconciliation and link expiry.
export function providerPayment(p) {
  return Boolean(p.clearing_method || p.is_payment_link || p.stored_card_operation_id ||
    p.invoice4u_callback_token || p.invoice4u_payment_id || p.invoice4u_clearing_status || p.payment_link_url);
}
export function recordedPayment(p) {
  if (p.payment_status && p.payment_status !== 'completed') return false;
  if (p.agreement_id && !p.agreement_verified) return false;
  if (!providerPayment(p)) return true;
  return p.payment_status === 'completed' && p.invoice4u_clearing_status === 'approved';
}
