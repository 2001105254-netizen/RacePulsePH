import { auth } from '../firebase';
import { Gender, RaceEntryCategory, RunnerProfile } from '../types';
import { getAppCheckHeaders, type HumanFormSignals } from './botProtection';
import { boundedFetch, parseRetryAfterSeconds } from './resilientFetch';

export interface PendingRegistrationPayload {
  raceId: string;
  distance: string;
  entryCategory: RaceEntryCategory;
  fullName: string;
  firstName?: string;
  middleInitial?: string;
  lastName?: string;
  gender: Gender;
  age: number;
  emergencyContactName: string;
  emergencyContactPhone: string;
  shirtSize?: string;
  teamName?: string;
  teamMembers?: string[];
  parentalConsentConfirmed?: boolean;
  parentalGuardianName?: string;
  parentalGuardianRelationship?: string;
  termsAcceptedAt?: string;
  marketingOptIn?: boolean;
  couponCode?: string;
}

export interface CouponPreviewResponse {
  valid: true;
  code: string;
  distance: string;
  originalCentavos: number;
  discountCentavos: number;
  finalCentavos: number;
  originalAmount: number;
  discountAmount: number;
  finalAmount: number;
  isFreeComp: boolean;
}

export interface PaymentCheckoutRedirectResponse {
  compCompleted?: false;
  paymentId: string;
  checkoutUrl: string;
}

export interface PaymentCheckoutCompResponse {
  compCompleted: true;
  paymentId: string;
  registrationId: string;
  bibNumber: string;
  amount: number;
  couponCode: string;
  originalAmount: number;
  discountAmount: number;
  registration: RunnerProfile;
}

export type PaymentCheckoutResponse = PaymentCheckoutRedirectResponse | PaymentCheckoutCompResponse;

export interface ManualCouponRegistrationResponse {
  registration: RunnerProfile;
  replayed: boolean;
}

export interface PaymentStatusResponse {
  paymentId: string;
  raceId: string;
  status: 'creating' | 'pending' | 'paid' | 'failed' | 'expired';
  amount: number;
  raceName: string;
  registrationId?: string;
  couponCode?: string;
  originalAmount?: number;
  discountAmount?: number;
}

export class PaymentRequestError extends Error {
  constructor(
    message: string,
    public readonly status = 0,
    public readonly retryAfter = 0,
  ) {
    super(message);
    this.name = 'PaymentRequestError';
  }
}

// This is the standard Firebase Functions URL for RacePulsePH. A staging or
// custom domain can override it without rebuilding through VITE_PAYMENTS_API_URL.
const paymentsApiUrl = (import.meta.env.VITE_PAYMENTS_API_URL || 'https://asia-southeast1-racepulseph.cloudfunctions.net/paymentsApi').replace(/\/$/, '');

async function paymentRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in before paying for a race registration.');
  const [token, appCheckHeaders] = await Promise.all([
    user.getIdToken(),
    getAppCheckHeaders(),
  ]);
  const response = await boundedFetch(
    `${paymentsApiUrl}${path}`,
    {
      ...init,
      headers: {
        ...appCheckHeaders,
        Authorization: `Bearer ${token}`,
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...init?.headers,
      },
    },
    {
      maxRetries: init?.method === 'POST' ? 0 : 1,
      timeoutMs: 15_000,
      dedupeGet: (init?.method || 'GET').toUpperCase() === 'GET',
      circuitKey: 'paymentsApi',
    },
  );
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const retryAfter = parseRetryAfterSeconds(response, body);
    const msg = typeof body.error === 'string' && body.error
      ? body.error
      : 'Unable to start secure checkout. Please try again.';
    throw new PaymentRequestError(msg, response.status, retryAfter);
  }
  return body as T;
}

export async function previewDistanceCoupon(params: {
  raceId: string;
  distance: string;
  couponCode: string;
}): Promise<CouponPreviewResponse> {
  return paymentRequest<CouponPreviewResponse>('/coupons/preview', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function createPayMongoCheckout(
  registration: PendingRegistrationPayload,
  signals?: HumanFormSignals,
): Promise<PaymentCheckoutResponse> {
  const result = await paymentRequest<PaymentCheckoutResponse>('/checkout', {
    method: 'POST',
    body: JSON.stringify({
      registration,
      ...(registration.couponCode ? { couponCode: registration.couponCode } : {}),
      ...(signals ? signals : {}),
    }),
  });
  if (result.compCompleted === true) {
    return result;
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(result.checkoutUrl);
  } catch {
    throw new Error('Received an invalid checkout redirect URL.');
  }
  if (parsedUrl.protocol !== 'https:') {
    throw new Error('Checkout redirect must use HTTPS.');
  }
  return result;
}

export async function createManualCouponRegistration(params: {
  registration: PendingRegistrationPayload;
  couponCode: string;
  paymentReference?: string;
  signals?: HumanFormSignals;
}): Promise<ManualCouponRegistrationResponse> {
  return paymentRequest<ManualCouponRegistrationResponse>('/manual-register', {
    method: 'POST',
    body: JSON.stringify({
      registration: params.registration,
      couponCode: params.couponCode,
      ...(params.paymentReference ? { paymentReference: params.paymentReference } : {}),
      ...(params.signals ? params.signals : {}),
    }),
  });
}

export function getPaymentStatus(paymentId: string): Promise<PaymentStatusResponse> {
  return paymentRequest<PaymentStatusResponse>(`/payments/${encodeURIComponent(paymentId)}`);
}
