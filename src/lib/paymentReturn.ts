const SAFE_PAYMENT_ID_PATTERN = /^pay_[a-zA-Z0-9_]+$/;

export interface PaymentReturnParams {
  paymentId: string | null;
  cancelled: boolean;
}

export function parsePaymentReturnParams(search: string): PaymentReturnParams {
  const params = new URLSearchParams(search);
  const rawPaymentId = params.get('payment')?.trim() || '';
  if (!rawPaymentId || !SAFE_PAYMENT_ID_PATTERN.test(rawPaymentId)) {
    return { paymentId: null, cancelled: false };
  }
  const cancelled = params.get('payment_status')?.trim().toLowerCase() === 'cancelled';
  return { paymentId: rawPaymentId, cancelled };
}

export function stripPaymentReturnParamsFromUrl(href: string): string {
  const url = new URL(href, 'https://racepulseph.com');
  url.searchParams.delete('payment');
  url.searchParams.delete('payment_status');
  return `${url.pathname}${url.search}${url.hash}`;
}
