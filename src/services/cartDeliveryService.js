const transactionRepository = require('../repositories/TransactionRepository');
const productVariantSnkRepository = require('../repositories/ProductVariantSnkRepository');
const productVariantSnkModel = require('../database/models/productVariantSnkModels');
const orderTransactionItemService = require('./orderTransactionItemService');
const voucherService = require('./voucherService');
const voucherState = require('../state/voucherState');
const cartStockService = require('./cartStockService');
const cartService = require('./cartService');
const waProductDeliveryService = require('./waProductDeliveryService');
const { sendNotification, sendFileNotification } = require('../utils/waNotifications');
const { withRetry } = require('../utils/waRetry');
const { formatMoney } = require('../database/models/money');

const ALERT_AFTER_FAILURES = 5;
const name = item => `${item.product_name} — ${item.variant_name}`;

async function itemSection(context, item, index) {
    // Resold items carry the platform's terms
    const terms = item.cost_price != null
        ? await productVariantSnkModel.findOne({ codeVariant: item.codeVariant, ownerId: null })
        : await productVariantSnkRepository.findByCodeVariant(context, item.codeVariant);
    const data = (item.data || []).flatMap(unit => String(unit.dataStock ?? '').split(',').map(part => part.trim()));
    const snk = [terms?.termsAndConditions, terms?.warrantyTerms].filter(Boolean);
    if (snk.length === 0 && terms?.content) snk.push(terms.content);

    return [`== ${index + 1}. ${name(item)} (x${item.quantity}) ==`, ...data, ...(snk.length ? ['', 'S&K:', ...snk] : []), ''].join('\n');
}

function summary(transaction, items, { paymentDate, newBalance, buyer }) {
    return [
        buyer ? '🛒 *PENJUALAN KERANJANG*' : '✅ *PEMBAYARAN BERHASIL*',
        [`ID: \`${transaction.transactionId}\``, buyer, paymentDate, transaction.buyer_notes && buyer ? `Catatan: ${transaction.buyer_notes}` : null].filter(Boolean).join('\n'),
        items.map(item => `• ${name(item)} × ${item.quantity}`).join('\n'),
        [
            transaction.voucherCode ? `Voucher ${transaction.voucherCode}: -${formatMoney(transaction.voucherDiscount || 0)}` : null,
            `*Total: ${formatMoney(transaction.totalPrice)}*`,
            newBalance == null ? null : `Sisa saldo: ${formatMoney(newBalance)}`
        ].filter(Boolean).join('\n')
    ].join('\n\n');
}

async function send(sock, context, transaction, items, { paymentDate, newBalance }) {
    const { transactionId, chatId } = transaction;
    const record = field => transactionRepository.updateOne(context, { transactionId }, { $set: { [field]: 1 } });
    const sections = await Promise.all(items.map((item, index) => itemSection(context, item, index)));
    const document = Buffer.from([transactionId, '', ...sections].join('\n'), 'utf-8');
    const fileName = `${transactionId}.txt`;

    if (!transaction.customerSummaryMessageId) {
        await withRetry(() => sock.sendMessage(chatId, { text: summary(transaction, items, { paymentDate, newBalance }) }));
        await record('customerSummaryMessageId');
    }
    if (!transaction.customerDocumentMessageId) {
        await withRetry(() => sock.sendMessage(chatId, {
            document, fileName, mimetype: 'text/plain', caption: `Data pembelian untuk transaksi \`${transactionId}\``
        }));
        await record('customerDocumentMessageId');
    }

    await waProductDeliveryService.sendRatingPrompt(sock, chatId, context, {
        transactionId,
        ratingUserId: transaction.user_id,
        productName: items[0].product_name,
        variantName: items[0].variant_name
    });

    // The buyer has the goods: an admin who cannot be messaged changes nothing
    try {
        const buyer = String(transaction.user_id);
        await sendNotification(sock, summary(transaction, items, { paymentDate, buyer }), context);
        await sendFileNotification(sock, document, fileName, context, `Data pembelian: \`${transactionId}\` | ${buyer}`);
    } catch (err) {
        console.error(`[cartDelivery] Admin notification failed: ${err.message}`);
    }
}

/** The order is retried for ever, so tell the admins once it clearly is stuck. */
async function countFailure(sock, context, transaction, error) {
    const { transactionId } = transaction;
    try {
        await transactionRepository.updateOne(context, { transactionId }, { $inc: { delivery_failures: 1 } });
        const stored = await transactionRepository.findByTransactionId(context, transactionId);
        if (stored?.delivery_failures !== ALERT_AFTER_FAILURES) return;

        await sendNotification(sock, [
            '⚠️ *Pesanan keranjang belum terkirim*',
            'Pembeli sudah bayar, tapi pengiriman gagal berulang kali.',
            `ID: \`${transactionId}\``,
            `Pembeli: ${transaction.user_id}`,
            `Error: ${error.message}`,
            '',
            'Bot terus mencoba. Mohon dicek.'
        ].join('\n'), context);
    } catch (err) {
        console.error(`[cartDelivery] Could not report ${transactionId}: ${err.message}`);
    }
}

/**
 * Deliver a paid cart order. Safe to call from the polling loop and the payment
 * trigger at once: only the holder of the delivery claim sends anything.
 */
async function fulfil(sock, context, { transactionId }, paymentDate, { newBalance = null } = {}) {
    const token = await transactionRepository.claimDelivery(context, transactionId);
    if (!token) return;

    let transaction = { transactionId };
    try {
        transaction = await transactionRepository.findByTransactionId(context, transactionId);
        const items = await orderTransactionItemService.getTransactionItems(context, transactionId);
        if (!items?.length) throw new Error(`Cart order ${transactionId} has no items`);

        if (transaction.voucherCode && await voucherService.confirmVoucherUsage(context, transaction.voucherCode)) {
            await voucherState.clearUserVoucherState(transaction.user_id);
        }

        const platform = await cartStockService.settle(context, transaction, items);
        await send(sock, context, transaction, items, { paymentDate, newBalance });
        await transactionRepository.completeDelivery(context, transactionId, token);

        if (transaction._id) await cartStockService.scheduleCycle(context, transaction, items, platform);
        await cartService.subtract(transaction.botId || null, String(transaction.user_id), transaction.cart_lines);
    } catch (err) {
        await countFailure(sock, context, transaction, err);
        await transactionRepository.releaseDelivery(context, transactionId, token);
        throw err;
    }
}

/**
 * Deliver an order that is already paid and fully recorded (balance payment).
 * It is only now marked undelivered, so the polling loop cannot pick it up half
 * written; if sending fails, that loop retries it.
 */
async function fulfilNow(sock, context, transaction, paymentDate, options) {
    const { transactionId } = transaction;
    try {
        await transactionRepository.updateOne(context, { transactionId }, { $set: { isDelivered: false } });
        await fulfil(sock, context, transaction, paymentDate, options);
    } catch (err) {
        console.error(`[cartDelivery] ${transactionId} will be retried: ${err.message}`);
    }
}

module.exports = { fulfil, fulfilNow };
