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
const productVariantRepository = require('../repositories/ProductVariantRepository');
const botUserRepository = require('../repositories/BotUserRepository');
const pricingService = require('./pricingService');
const ownerBalanceService = require('./ownerBalanceService');
const waMessageFormatter = require('../utils/waMessageFormatter');
const fileDelivery = require('../utils/fileDelivery');

const ALERT_AFTER_FAILURES = 5;

/** Everything a single-product sale reports, for one variant of the cart. */
async function describeItem(context, transaction, item) {
    const resold = item.cost_price != null;
    // Resold items carry the platform's terms
    const terms = resold
        ? await productVariantSnkModel.findOne({ codeVariant: item.codeVariant, ownerId: null })
        : await productVariantSnkRepository.findByCodeVariant(context, item.codeVariant);
    const variant = resold
        ? await productVariantRepository.findPlatformVariant(item.codeVariant)
        : await productVariantRepository.findByCodeVariant(context, item.codeVariant);

    let resellerInfo = null;
    if (resold) {
        const totalCost = item.cost_price * item.quantity;
        const net = transaction.cart_lines?.find(line => line.productCode === item.codeVariant)?.totalPrice
            ?? item.unit_price * item.quantity;
        resellerInfo = {
            markupPerUnit: item.unit_price - item.cost_price,
            costPerUnit: item.cost_price,
            totalCost,
            totalProfit: net - totalCost
        };
    }

    return {
        productName: item.product_name,
        variantName: item.variant_name,
        quantity: item.quantity,
        variantPrice: item.unit_price || variant?.price || 0,
        appliedTier: item.applied_tier || (variant && !item.flash_sale_id
            ? pricingService.getApplicableTier(variant, item.quantity)
            : null),
        orderData: (item.data || []).map(unit => unit.dataStock).join('\n'),
        snkContent: terms?.content || null,
        snkTermsAndConditions: terms?.termsAndConditions || null,
        snkWarrantyTerms: terms?.warrantyTerms || null,
        resellerInfo
    };
}

async function describeSale(context, transaction, rows) {
    const items = await Promise.all(rows.map(row => describeItem(context, transaction, row)));
    const resold = items.filter(item => item.resellerInfo);
    if (resold.length && transaction.balance_deducted) {
        resold[resold.length - 1].resellerInfo.remainingBalance =
            await ownerBalanceService.getAvailableBalance(transaction.ownerId);
    }
    const user = await botUserRepository.findByWhatsappId(context, transaction.user_id);

    return { items, buyer: user?.name || transaction.user_id };
}

async function send(sock, context, transaction, rows, { paymentDate, newBalance }) {
    const { transactionId, chatId } = transaction;
    const record = field => transactionRepository.updateOne(context, { transactionId }, { $set: { [field]: 1 } });
    const { items, buyer } = await describeSale(context, transaction, rows);
    const receipt = {
        transactionId,
        items,
        totalPrice: transaction.totalPrice,
        payment_method_code: transaction.payment_method_code,
        paymentDate,
        newBalance,
        voucherCode: transaction.voucherCode,
        voucherDiscount: transaction.voucherDiscount || 0
    };
    const sale = { ...receipt, buyer, buyer_notes: transaction.buyer_notes || null };

    // Same rule as a single purchase: a large or long order goes out as a file
    let asFile = fileDelivery.shouldDeliverAsFile(items.reduce((sum, item) => sum + item.quantity, 0));
    let message = asFile ? null : waMessageFormatter.formatCartSuccessMessage(receipt);
    let adminMessage = asFile ? null : waMessageFormatter.formatCartAdminNotification(sale);
    if (!asFile) asFile = fileDelivery.exceedsMessageLimit(message) || fileDelivery.exceedsMessageLimit(adminMessage);

    let document = null;
    const fileName = `${transactionId}.txt`;
    if (asFile) {
        message = waMessageFormatter.formatCartSuccessMessage({ ...receipt, withData: false });
        const snkInFile = fileDelivery.exceedsMessageLimit(message);
        if (snkInFile) message = waMessageFormatter.formatCartSuccessMessage({ ...receipt, withData: false, withSnk: false });
        adminMessage = waMessageFormatter.formatCartAdminNotification({ ...sale, withData: false });

        document = Buffer.from(items.map(item => [
            fileDelivery.generateFileContent({
                transactionId,
                productName: item.productName,
                variantName: item.variantName,
                orderData: item.orderData,
                orderQuantity: item.quantity
            }),
            snkInFile ? waMessageFormatter._formatSnK(item.snkContent, item.snkTermsAndConditions, item.snkWarrantyTerms) : ''
        ].filter(Boolean).join('\n')).join('\n\n'), 'utf-8');
    }

    if (!transaction.customerSummaryMessageId) {
        await withRetry(() => sock.sendMessage(chatId, { text: message }));
        await record('customerSummaryMessageId');
    }
    if (document && !transaction.customerDocumentMessageId) {
        await withRetry(() => sock.sendMessage(chatId, {
            document, fileName, mimetype: 'text/plain', caption: `Data pembelian untuk transaksi \`${transactionId}\``
        }));
        await record('customerDocumentMessageId');
    }

    // One rating covers every variant of the order
    await waProductDeliveryService.sendRatingPrompt(sock, chatId, context, {
        transactionId,
        ratingUserId: transaction.user_id,
        productName: [...new Set(items.map(item => item.productName))].join(', '),
        variantName: items.map(item => item.variantName).join(', ')
    });

    // The buyer has the goods: an admin who cannot be messaged changes nothing
    try {
        await sendNotification(sock, adminMessage, context);
        if (document) {
            await sendFileNotification(sock, document, fileName, context, `Data pembelian: \`${transactionId}\` | ${buyer}`);
        }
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
            '> *Pesanan Keranjang Belum Terkirim*',
            '',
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
