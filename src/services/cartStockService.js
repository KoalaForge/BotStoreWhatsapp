/**
 * Stock bookkeeping of a paid cart order. Resold lines (cost_price set) hold
 * platform stock, and are booked as a platform order of their own.
 */
const orderService = require('./orderService');
const transactionService = require('./transactionService');
const cycleService = require('./cycleService');
const OrderTransactionItemModel = require('../database/models/orderTransactionItemsModels');

const isResold = item => item.cost_price != null;

async function bookPlatformOrder(transaction, resold) {
    const cost = resold.reduce((sum, item) => sum + item.cost_price * item.quantity, 0);
    const settlement = Object.fromEntries(['paid_at', 'is_settled', 'settled_at', 'settle_expected_at']
        .filter(field => transaction[field])
        .map(field => [field, transaction[field]]));

    return transactionService.createPlatformRecord({
        transactionId: transaction.transactionId,
        user_id: transaction.ownerId,
        transaction_type: 'product',
        payment_method_code: transaction.payment_method_code || 'qris',
        orderChannel: 'whatsapp',
        productCode: resold[0].codeVariant,
        formattedDate: transaction.formattedDate,
        payment_fee: 0,
        orderQuantity: resold.reduce((sum, item) => sum + item.quantity, 0),
        totalPrice: cost,
        cart_lines: resold.map(item => ({ productCode: item.codeVariant, quantity: item.quantity, totalPrice: item.cost_price * item.quantity })),
        chatId: transaction.chatId,
        messageId: transaction.messageId,
        is_reseller_order: true,
        balance_deducted: true,
        payment_status: 'paid',
        ...settlement
    }, {
        items: resold.map(item => ({
            codeVariant: item.codeVariant,
            quantity: item.quantity,
            unitPrice: item.cost_price,
            stockItems: item.data,
            productInfo: { productCode: item.product_code, productName: item.product_name, variantName: item.variant_name }
        }))
    });
}

/**
 * Bind the claimed stock to the order for good. Safe to repeat.
 * @returns {Promise<Object|null>} the platform order of the resold lines
 */
async function settle(context, transaction, items) {
    const { transactionId } = transaction;
    for (const item of items.filter(item => !isResold(item))) {
        await orderService.finalizeTrackedStock(context, { stockItems: item.data, isReseller: false, transactionId, orderItemId: item._id });
    }

    const resold = items.filter(isResold);
    if (resold.length === 0) return null;

    const platform = await bookPlatformOrder(transaction, resold);
    if (!platform) throw new Error(`Platform order for ${transactionId} could not be recorded`);

    const platformItems = await OrderTransactionItemModel.find({ order_transaction_id: String(platform._id) }).lean();
    for (const item of resold) {
        await orderService.finalizeTrackedStock(context, {
            stockItems: item.data,
            isReseller: true,
            transactionId: platform.transactionId,
            orderItemId: platformItems.find(booked => booked.codeVariant === item.codeVariant)?._id || item._id
        });
    }

    return platform;
}

/** Stock is cycled from the order of whoever owns it, never from both. */
async function scheduleCycle(context, transaction, items, platform) {
    const paidAt = transaction.paid_at || new Date();
    const orderId = String(transaction._id);

    await cycleService.setCycleEligibilityForItems(context, orderId, paidAt);
    if (!items.some(isResold)) return;

    await OrderTransactionItemModel.updateMany({ order_transaction_id: orderId, cost_price: { $ne: null } }, { $set: { cycle_eligible_at: null } });
    if (platform) await cycleService.setCycleEligibilityForPlatformItems(platform._id, paidAt);
}

module.exports = { settle, scheduleCycle };
