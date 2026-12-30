const transactionService = require("../services/transactionService");
const qrisService = require("../services/qrisService");
const orderService = require("../services/orderService");
const orderTransactionItemService = require("../services/orderTransactionItemService");
const ownerBalanceService = require("../services/ownerBalanceService");
const resellerState = require("../state/resellerState");
const buyerNotesState = require("../state/buyerNotesState");
const { resolveCollectingGateway } = require('../services/payment/settlementGateway');
const moment = require("moment-timezone");
const { sanitizeErrorMessage } = require('../utils/errorSanitizer');
const { getMessageText } = require('../utils/messageContext');
const screenState = require('../state/screenState');
const variantAccessGuard = require('../services/variantAccessGuard');
const flashSaleCheckout = require('../utils/flashSaleCheckout');
const { checkShownPrice } = flashSaleCheckout;
const { randomUUID } = require('crypto');

/**
 * @param {Object} ctx - WaCtx
 * @param {Object} [options]
 * @param {string|null} [options.gatewayType] - 'wolvpay' for crypto; default is the shop's QRIS gateway
 */
async function payWithQris(ctx, { gatewayType = null } = {}) {
    // Tracks stock claimed before QRIS gen — restored on any post-claim failure
    let claimedStockItems = null;
    // Flash quota held by this handler until the order items are persisted
    let claimedFlashQuota = null;
    let isResellerOrder = false;

    try {
        // Parse order details from the last order message text
        const messageText = ctx.session?.lastOrderMessage || getMessageText(ctx);
        const orderDetails = orderService.parseOrderFromMessage(messageText);
        const { orderAmount, productName, variantName, price } = orderDetails;

        // Check for pending transaction
        const pendingTransaction = await transactionService.getPendingTransaction(ctx, ctx.from);
        if (pendingTransaction) {
            return ctx.reply("Harap selesaikan transaksi sebelumnya.");
        }

        const userId = ctx.from;
        const [resellerOrder, buyerNotes] = await Promise.all([
            resellerState.getResellerOrder(userId),
            buyerNotesState.getAppliedNotes(userId)
        ]);
        // Code-first lookup via screenState — prevents variant-name collisions
        // across products (e.g. multiple products with "HEAD 1 BULAN").
        const screenEntry = screenState.getScreen(userId);
        const productCodeFromState = screenEntry?.productCode || null;
        const variantCodeFromState = screenEntry?.variantCode || null;
        const orderCtx = await orderService.resolveOrderContext(ctx, {
            productName,
            variantName,
            productCode: productCodeFromState,
            variantCode: variantCodeFromState,
            resellerOrder,
            quantity: orderAmount
        });
        const { product, variant, effectivePrice, flashSale, isReseller, markupPerUnit, displayVariantName } = orderCtx;
        isResellerOrder = isReseller;

        // Never charge more than the flash price the buyer was shown
        const priceChangedMessage = checkShownPrice(screenEntry, { effectivePrice, flashSale });
        if (priceChangedMessage) {
            return ctx.reply(priceChangedMessage);
        }

        // Per-variant access guard (ban + whitelist; both default off)
        const accessGuard = await variantAccessGuard.checkPayment(ctx, userId, variant.codeVariant, product.code, {
            productRequiresWhitelist: product.requiresWhitelist === true,
            variantRequiresWhitelist: variant.requiresWhitelist === true
        });
        if (!accessGuard.allowed) {
            return ctx.reply(accessGuard.message);
        }

        // Owner balance pre-check for reseller orders with own credentials
        const balanceValidation = await validateResellerBalanceIfNeeded(ctx, {
            gatewayType,
            isResellerOrder,
            ownerId: ctx.repositoryContext?.ownerId,
            effectivePrice,
            markupPerUnit,
            orderAmount
        });
        if (!balanceValidation.ok) {
            return ctx.reply(balanceValidation.message);
        }

        // Use orderService helper to get voucher details and calculate totals (with reseller cap)
        const resellerContext = isResellerOrder ? { markupPerUnit, quantity: orderAmount } : null;
        const orderCalculation = await orderService.calculateOrderTotal({
            userId: userId,
            quantity: orderAmount,
            unitPrice: effectivePrice,
            resellerContext
        });

        const { voucherCode, voucherDiscount, totalPrice: totalAmount } = orderCalculation;
        const reservation = {
            token: randomUUID(),
            transactionId: null,
            orderItemId: null,
            // A crypto invoice stays payable for hours, so its stock is held as long
            expiresAt: new Date(Date.now() + (gatewayType === 'wolvpay' ? 24 * 60 : 6) * 60 * 1000)
        };

        // CLAIM STOCK ATOMICALLY BEFORE generating QRIS.
        // Prevents race where multiple buyers receive QRIS for stock that no longer exists.
        // processOrderStock uses atomic deleteOne + deletedCount checks; only winners proceed.
        let stockResult;
        try {
            stockResult = await orderService.processOrderStock(ctx, {
                isReseller: isResellerOrder,
                variant,
                quantity: orderAmount,
                 productInfo: {
                    productCode: product.code,
                    productName: product.name,
                     variantName: displayVariantName
                 },
                 reservation
             });
        } catch (stockErr) {
            if (orderService.isStockUnavailableError(stockErr)) {
                return ctx.reply('Stok habis, tidak bisa melanjutkan.');
            }
            throw stockErr;
        }

        const { stockItems } = stockResult;
        claimedStockItems = stockItems;

        // CLAIM FLASH QUOTA after stock and before the QRIS exists, so a buyer
        // never receives a QRIS at a flash price whose quota is gone. Held here
        // until the order items are persisted (see the catch block).
        const quotaResult = await flashSaleCheckout.claimForOrder(ctx, {
            flashSale,
            userId,
            quantity: orderAmount
        });
        if (!quotaResult.ok) {
            await orderService.restoreClaimedStock(ctx, { stockItems, isReseller: isResellerOrder });
            claimedStockItems = null;
            return ctx.reply(quotaResult.message);
        }
        claimedFlashQuota = quotaResult.claimed;

        await ctx.reply(gatewayType ? '⏳ Membuat invoice crypto...' : "⏳ Membuat pembayaran...");

        // Generate QRIS for product purchase (includes gateway fee calculation)
        const { qrisImage, transactionId, messageText: qrisMessage, formattedDate, formattedDateFile, gatewayFee, feePaidBy, finalAmount, paymentMethodCode, gatewayReference, expiresAt } =
            await qrisService.generateProductQRIS({
                ctx,
                totalAmount,
                orderAmount,
                price: effectivePrice,
                productName,
                gatewayType,
                voucherCode,
                voucherDiscount
            });

        // Resolve QRIS image to a Buffer for WhatsApp
        const imageBuffer = resolveImageBuffer(qrisImage);

        // Convert HTML message to WhatsApp markdown
        const { htmlToWhatsApp } = require('../utils/waFormatter');
        // The cancel hint rides in the caption: one bubble, so deleting the QR removes it all.
        const waMessage = `${htmlToWhatsApp(qrisMessage)}

_Ketik *batal* untuk membatalkan pesanan_`;

        const sentMsg = imageBuffer
            ? await ctx.sendImage(imageBuffer, waMessage)
            : await ctx.reply(waMessage);

        // Extract message key for transaction tracking
        const msgKey = sentMsg?.key || null;
        const chatId = ctx.chat;
        const messageId = msgKey?.id || '0';

        const transactionProfit = orderService.calculateTransactionProfit({
            isReseller: isResellerOrder,
            markupPerUnit,
            quantity: orderAmount,
            voucherDiscount,
            // The fee and who bears it are only known now that the QR exists
            order: { payment_fee: gatewayFee, fee_paid_by: feePaidBy },
            items: [{ unit_price: effectivePrice, data: stockItems }]
        });

        // Create pending transaction record
        await transactionService.createTransaction(ctx, {
            transactionId: transactionId,
            user_id: ctx.from,
            productCode: variant.codeVariant,
            orderQuantity: orderAmount,
            formattedDate: formattedDate,
            payment_fee: gatewayFee,
            totalPrice: finalAmount,
            chatId: chatId,
            messageId: messageId,
            profit: transactionProfit,
            transaction_type: "product",
            payment_method_code: paymentMethodCode,
            orderChannel: "whatsapp",
            isDelivered: false,
            voucherCode: voucherCode,
            voucherDiscount: voucherDiscount,
            gateway_reference: gatewayReference,
            expires_at: expiresAt,
            is_reseller_order: isResellerOrder,
            buyer_notes: buyerNotes || null,
            originGroupJid: ctx.originGroupJid || null,
            originSenderJid: ctx.originGroupJid ? ctx.jid : null,
            originMessageId: ctx.originGroupJid ? (ctx.rawMessage?.key?.id || null) : null,
        });

        // Create transaction items (dual-write for web system compatibility)
        await orderTransactionItemService.createTransactionItems(ctx, transactionId, [{
            codeVariant: variant.codeVariant,
            quantity: orderAmount,
            unitPrice: effectivePrice,
            costPrice: isResellerOrder ? (effectivePrice - markupPerUnit) : null,
            stockItems: stockItems,
            productInfo: {
                productCode: product.code,
                productName: product.name,
                variantName: displayVariantName
            },
            flashSale: flashSaleCheckout.toItemSnapshot(flashSale)
        }]);

        // Stock and flash quota now bound to a persisted transaction — disarm rollback
        claimedStockItems = null;
        claimedFlashQuota = null;

        // Clear reseller, notes, and screen state after successful order creation
        screenState.clear(userId);
        const clearTasks = [];
        if (isResellerOrder) clearTasks.push(resellerState.clearResellerOrder(userId));
        if (buyerNotes) clearTasks.push(buyerNotesState.clearBuyerNotes(userId));
        if (clearTasks.length > 0) await Promise.all(clearTasks);

    } catch (err) {
        // Restore any stock claimed before the failure so it isn't lost
        if (claimedStockItems) {
            await orderService
                .restoreClaimedStock(ctx, { stockItems: claimedStockItems, isReseller: isResellerOrder })
                .catch((restoreErr) => console.error('[ payWithQris ] restore failed:', restoreErr.message));
            claimedStockItems = null;
        }
        await flashSaleCheckout.releaseClaim(claimedFlashQuota);
        claimedFlashQuota = null;
        console.error(`[ ERROR ] [${moment().format("YYYY-MM-DD HH:mm:ss")}]:`, {
            userId: ctx.from,
            error: err.message,
            stack: err.stack,
        });
        ctx.reply(`*Terjadi kesalahan:* ${sanitizeErrorMessage(err)}\n_Silakan coba lagi atau hubungi admin jika masalah berlanjut._`);
    }
}

/**
 * Resolve QRIS image to a Buffer for WhatsApp sending.
 * Handles Buffer, URL string, data URI, and raw base64 string.
 * @param {Buffer|string} qrisImage
 * @returns {Buffer}
 */
function resolveImageBuffer(qrisImage) {
    if (Buffer.isBuffer(qrisImage)) {
        return qrisImage;
    }
    if (typeof qrisImage === 'string') {
        if (qrisImage.startsWith('data:')) {
            return Buffer.from(qrisImage.split(',')[1], 'base64');
        }
        if (/^https?:\/\//i.test(qrisImage)) {
            // URL — return as-is, ctx.sendImage should handle URLs
            return qrisImage;
        }
        // Raw base64
        return Buffer.from(qrisImage, 'base64');
    }
    return qrisImage;
}

/**
 * Validate owner balance for reseller orders when using own payment gateway credentials
 * @param {Object} ctx - WhatsApp context
 * @param {Object} params - Validation parameters
 * @param {boolean} params.isResellerOrder - Whether this is a reseller order
 * @param {string} params.ownerId - Owner ID
 * @param {number} params.effectivePrice - Price per unit
 * @param {number} params.markupPerUnit - Markup per unit
 * @param {number} params.orderAmount - Quantity ordered
 * @returns {Promise<{ok: boolean, message?: string}>}
 */
async function validateResellerBalanceIfNeeded(ctx, { gatewayType, isResellerOrder, ownerId, effectivePrice, markupPerUnit, orderAmount }) {
    if (!isResellerOrder) {
        return { ok: true };
    }

    const { useOwnCredentials } = await resolveCollectingGateway(ownerId, gatewayType);
    if (!useOwnCredentials) {
        return { ok: true };
    }

    const costPerUnit = effectivePrice - markupPerUnit;
    return await ownerBalanceService.validateResellerBalance(ownerId, { isResellerOrder, costPerUnit, quantity: orderAmount });
}

module.exports = payWithQris;
