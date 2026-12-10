/*
 * RacePulsePH payments backend.
 *
 * PayMongo secret keys intentionally live only in Firebase Functions secrets.
 * The browser can request a Checkout URL and view its own payment status, but
 * a signed PayMongo webhook is the sole path that issues a paid registration
 * and its race bib.
 */
const admin = require('firebase-admin');
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret, defineString } = require('firebase-functions/params');

admin.initializeApp();
exports.accountApi = require('./auth-api').accountApi;
exports.raceBibClaimApi = require('./race-bib-claim-api').raceBibClaimApi;
exports.routeApi = require('./route-api').routeApi;
exports.communityApi = require('./community-api').communityApi;
const storageTelemetry = require('./storage-telemetry');
exports.onStorageObjectFinalized = storageTelemetry.onStorageObjectFinalized;
exports.onStorageObjectDeleted = storageTelemetry.onStorageObjectDeleted;

const paymongoSecretKey = defineSecret('PAYMONGO_SECRET_KEY');
const paymongoWebhookSecret = defineSecret('PAYMONGO_WEBHOOK_SECRET');
const appUrl = defineString('PAYMENTS_APP_URL', { default: 'https://racepulseph.com' });
const paymongoPaymentMethods = defineString('PAYMONGO_PAYMENT_METHODS', { default: '' });

let cachedPaymentsHandler = null;
function getPaymentsHandler() {
  if (!cachedPaymentsHandler) {
    const { createPaymentsApp } = require('./payments-service');
    cachedPaymentsHandler = createPaymentsApp({
      admin,
      db: admin.firestore(),
      getPaymongoSecretKey: () => paymongoSecretKey.value(),
      getPaymongoWebhookSecret: () => paymongoWebhookSecret.value(),
      getAppUrl: () => appUrl.value(),
      getPaymentMethodTypes: () => paymongoPaymentMethods.value(),
    });
  }
  return cachedPaymentsHandler;
}

exports.paymentsApi = onRequest(
  {
    region: 'asia-southeast1',
    memory: '512MiB',
    cpu: 1,
    minInstances: 0,
    maxInstances: 40,
    concurrency: 80,
    timeoutSeconds: 30,
    secrets: [paymongoSecretKey, paymongoWebhookSecret],
  },
  (req, res) => getPaymentsHandler()(req, res),
);
