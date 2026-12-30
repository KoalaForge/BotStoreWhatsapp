const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Crypto Payment Model (bot WRITES here — the only shared payment model this
 * project creates rows in, rather than just reading).
 *
 * Shared MongoDB collection also owned by koalabotbe (Laravel) —
 * App\Models\CryptoPayment. WolvPay's webhook payload carries no merchant
 * reference, so koalabotbe's webhook handler looks up this row by invoice_id
 * BEFORE the webhook arrives. The bot must write a matching row — with these
 * exact field names — at invoice-creation time, or the real webhook 404s.
 *
 * Collection: crypto_payments
 * - transaction_id matches order_transactions.transactionId (the join key)
 * - invoice_id is WolvPay's own id, unique (enforced by a koalabotbe migration
 *   on this same collection — not duplicated here)
 * - last_webhook_at / last_webhook_fingerprint are written by koalabotbe's
 *   webhook handler after creation; the bot never touches them again
 *
 * No `index: true` on transaction_id/invoice_id here on purpose: Mongoose's
 * autoIndex would race koalabotbe's migration on every bot restart and build
 * a second, default-named index on the same keys, which Mongo then refuses
 * ("Index already exists with a different name") the next time the
 * migration runs. Index ownership for this collection is koalabotbe's.
 */
const cryptoPaymentSchema = new Schema({
    transaction_id: String,
    gateway_type: { type: String, default: 'wolvpay' },
    invoice_id: String,
    coin: String,
    coin_amount: Number,
    coin_address: String,
    coin_received: { type: Number, default: 0 },
    fiat_currency: { type: String, default: 'IDR' },
    base_amount: Number,
    invoice_amount: Number,
    markup_amount: Number,
    gateway_fee_percent: Number,
    platform_margin_percent: Number,
    expected_net_amount: Number,
    platform_margin_amount: Number,
    status: String,
    expires_at: Date,
    last_webhook_at: { type: Date, default: null },
    last_webhook_fingerprint: { type: String, default: null },
    raw_last_payload: Schema.Types.Mixed,
}, {
    strict: false,
    timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' },
});

module.exports = mongoose.model('CryptoPayment', cryptoPaymentSchema, 'crypto_payments');
