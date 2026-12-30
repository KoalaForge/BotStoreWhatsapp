const moment = require('moment-timezone');
const QRCode = require('qrcode');
const BasePaymentGateway = require('./BasePaymentGateway');
const { generateQRCodeWithTemplate, isQrisOverlayEnabled } = require('../utils/qrCodeGenerator');
const { computeCharge } = require('../utils/cryptoChargeCalculator');
const PaymentMethod = require('../../../database/models/paymentMethodModel');
const CryptoPayment = require('../../../database/models/cryptoPaymentModel');
const axios = require('axios');

const axiosInstance = axios.create({
  timeout: 15000,
  headers: {
    'Connection': 'keep-alive',
    'Keep-Alive': 'timeout=5, max=1000'
  }
});

/**
 * WolvPay — non-custodial crypto payment gateway (https://wolvpay.com/docs).
 *
 * Unlike every other gateway in this file, WolvPay needs two things none of
 * the siblings do:
 *  1. Its own fee config (coin, gateway_fee_percent, platform_margin_percent)
 *     isn't passed down through qrisService — it lives in this payment
 *     method's own `configuration` (seeded/edited via koalabotbe's Admin
 *     Panel), so this gateway reads payment_methods itself.
 *  2. WolvPay's real webhook always lands on koalabotbe (stable platform
 *     domain), not this bot, and koalabotbe's webhook handler looks up the
 *     invoice by invoice_id in the SHARED crypto_payments collection —
 *     created here, BEFORE the webhook can ever arrive. Skipping this write
 *     means a real payment can never be detected.
 */
class WolvPayGateway extends BasePaymentGateway {
  constructor() {
    super('WolvPay');
    this.baseUrl = process.env.WOLVPAY_BASE_URL || 'https://wolvpay.com/api/v1';
    // Bootstrap fallback only — the real source of truth is payment_gateways.credentials,
    // set via koalabotbe's Admin Panel and resolved by GatewayResolverService
    // before this instance is used (see _applyCredentials).
    this.apiKey = process.env.WOLVPAY_API_KEY;
    this.methodCode = process.env.WOLVPAY_METHOD || 'wolvpay-usdt-bep20';
  }

  /**
   * @param {Object} creds - Credential key-value pairs from payment_gateways / user_payment_gateways
   * @protected
   */
  _applyCredentials(creds) {
    if (creds.api_key) this.apiKey = creds.api_key;
    if (creds.apiKey) this.apiKey = creds.apiKey;
    if (creds.base_url) this.baseUrl = creds.base_url;
    if (creds.baseUrl) this.baseUrl = creds.baseUrl;
    if (creds.method) this.methodCode = creds.method;
  }

  validateConfig() {
    if (!this.apiKey) {
      throw new Error('Missing WolvPay configuration. Please check WOLVPAY_API_KEY environment variable.');
    }
    return true;
  }

  getPaymentMethodCode() {
    return this.methodCode;
  }

  /**
   * Create a WolvPay invoice and generate a wallet-address QR image.
   * @param {Object} params
   * @param {number} params.amount - Base order amount in IDR (before gross-up).
   * @param {string} params.referenceId - Transaction id — sent as WolvPay's `description`
   *   so koalabotbe's webhook handler can cross-check it against the invoice.
   * @param {string} [params.methodCode] - payment_methods.code to read coin/fee config from.
   * @param {Object} [params.qrOptions={}] - QR styling options.
   * @param {Object} [params.ctx=null]
   * @returns {Promise<{imageBuffer: Buffer, paymentUrl: null, reference: string, expired: string, raw: any, coin: string, coinAmount: number, coinAddress: string, markupAmount: number, baseAmount: number}>}
   */
  async createQRIS({ amount, referenceId, paymentMethodCode: methodCode, qrOptions = {}, ctx = null }) {
    this.validateConfig();

    const code = methodCode || this.methodCode;
    const paymentMethod = await PaymentMethod.findOne({ code }).lean();
    const coin = paymentMethod?.configuration?.coin;

    if (!paymentMethod || !coin) {
      throw new Error(`WolvPay payment method is not configured: ${code}`);
    }

    const gatewayFeePercent = Number(paymentMethod.configuration.gateway_fee_percent ?? 1.0);
    const platformMarginPercent = Number(paymentMethod.configuration.platform_margin_percent ?? 0);
    const charge = computeCharge({ baseAmount: amount, gatewayFeePercent, platformMarginPercent });

    const minAmount = Number(paymentMethod.min_amount ?? 0);
    const maxAmount = Number(paymentMethod.max_amount ?? Infinity);
    if (charge.invoiceAmount < minAmount || charge.invoiceAmount > maxAmount) {
      throw new Error(`Nominal di luar batas pembayaran crypto (Rp ${minAmount.toLocaleString('id-ID')} - Rp ${maxAmount.toLocaleString('id-ID')}).`);
    }

    let resp;
    try {
      const { data } = await axiosInstance.post(
        `${this.baseUrl}/invoices`,
        {
          amount: charge.invoiceAmount,
          currency: 'IDR',
          coin,
          description: referenceId,
          white_label: true,
        },
        {
          headers: {
            'Authorization': `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
        }
      );
      resp = data;
    } catch (err) {
      throw this._translateError(err);
    }

    const invoice = resp?.data;

    if (!resp?.success || !invoice?.invoice_id || !invoice?.coin_address) {
      throw new Error(`Failed to create WolvPay invoice: ${resp?.result || 'Unknown error'}`);
    }

    // Must exist before the real WolvPay webhook can land on koalabotbe. If this
    // write fails after a successful invoice creation, the invoice is orphaned
    // (WolvPay has no cancel endpoint) — logged loudly since there's no automatic
    // recovery; this should be treated as an incident, not retried silently.
    try {
      await CryptoPayment.create({
        transaction_id: referenceId,
        gateway_type: 'wolvpay',
        invoice_id: invoice.invoice_id,
        coin,
        coin_amount: invoice.coin_amount,
        coin_address: invoice.coin_address,
        coin_received: 0,
        fiat_currency: 'IDR',
        base_amount: charge.baseAmount,
        invoice_amount: charge.invoiceAmount,
        markup_amount: charge.markupAmount,
        gateway_fee_percent: gatewayFeePercent,
        platform_margin_percent: platformMarginPercent,
        expected_net_amount: charge.expectedNetAmount,
        platform_margin_amount: charge.platformMarginAmount,
        status: invoice.status || 'AWAITING_PAYMENT',
        // new Date(invoice.expires_at) would parse this naive "YYYY-MM-DD HH:mm:ss"
        // string as local time — it's actually UTC (see checkPaymentStatus() below).
        // moment.utc(...).toDate() anchors it to the correct real-world instant.
        expires_at: invoice.expires_at ? moment.utc(invoice.expires_at, 'YYYY-MM-DD HH:mm:ss').toDate() : null,
        raw_last_payload: invoice,
      });
    } catch (err) {
      console.error(
        `[${this.name}] CRITICAL: invoice ${invoice.invoice_id} created at WolvPay but crypto_payments write failed — webhook will 404:`,
        err.message
      );
      throw new Error('Gagal menyimpan data pembayaran crypto. Hubungi admin sebelum mengirim dana.');
    }

    const imageBuffer = await isQrisOverlayEnabled(ctx)
      ? await generateQRCodeWithTemplate(invoice.coin_address, qrOptions, ctx)
      : await QRCode.toBuffer(invoice.coin_address, { errorCorrectionLevel: 'M', margin: 2, width: 300 });

    // WolvPay's expires_at carries no offset but IS UTC (confirmed against a real
    // invoice: created_at "04:10:57" for an 11:10 WIB request) — parsing it as
    // Asia/Jakarta directly shifted every expiry 7 hours early. Parse as UTC,
    // then convert to Asia/Jakarta to match every other gateway's display format.
    const expired = invoice.expires_at
      ? moment.utc(invoice.expires_at, 'YYYY-MM-DD HH:mm:ss').tz('Asia/Jakarta').format('YYYYMMDDHHmmss')
      : moment().tz('Asia/Jakarta').add(24, 'hours').format('YYYYMMDDHHmmss');

    return {
      imageBuffer,
      paymentUrl: null,
      reference: invoice.invoice_id,
      expired,
      raw: resp,
      coin,
      coinAmount: invoice.coin_amount,
      coinAddress: invoice.coin_address,
      markupAmount: charge.markupAmount,
      baseAmount: charge.baseAmount,
    };
  }

  /**
   * Manual/fallback status check (GET /invoices/{id}) — not polled automatically
   * (processing_mode is webhook_only; see known SINGLE-mode polling limitation).
   */
  async checkPaymentStatus({ referenceId }) {
    this.validateConfig();

    try {
      const { data: resp } = await axiosInstance.get(
        `${this.baseUrl}/invoices/${encodeURIComponent(referenceId)}`,
        { headers: { 'Authorization': `Bearer ${this.apiKey}` }, timeout: 10000 }
      );

      const invoice = resp?.data;

      if (!resp?.success || !invoice || invoice.status !== 'PAID') {
        return { success: false };
      }

      return {
        success: true,
        amount: Number(invoice.amount),
        // See createPayment() — WolvPay's naive timestamps are UTC, not Asia/Jakarta.
        date: invoice.created_at
          ? moment.utc(invoice.created_at, 'YYYY-MM-DD HH:mm:ss').tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss')
          : moment().tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss'),
      };
    } catch (err) {
      console.error(`[${this.name}] checkPaymentStatus error:`, err.message);
      return { success: false };
    }
  }

  parseAmounts(raw, sentAmount) {
    return {
      customerPays: sentAmount,
      fee: null,
      merchantReceives: null,
      recordAmount: sentAmount,
    };
  }

  /**
   * Translate a WolvPay API error per https://wolvpay.com/docs (Errors + Rate Limits).
   * @protected
   */
  _translateError(err) {
    const status = err.response?.status;
    const body = err.response?.data;
    const message = body?.error?.message;

    if (status === 429) {
      const reset = err.response?.headers?.['x-ratelimit-reset'];
      console.warn(`[${this.name}] Rate limited (429)${reset ? `, resets at ${reset}` : ''}`);
      return new Error('WolvPay sedang sibuk (rate limit), coba lagi sebentar.');
    }

    if (status >= 500) {
      return new Error('WolvPay sedang mengalami gangguan server, coba lagi sebentar.');
    }

    if (status === 401) {
      return new Error('Kredensial WolvPay tidak valid. Hubungi admin.');
    }

    if (message) {
      return new Error(`WolvPay: ${message}`);
    }

    return new Error(`WolvPay request failed: ${err.message}`);
  }
}

module.exports = WolvPayGateway;
