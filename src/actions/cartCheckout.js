const moment = require('moment-timezone');
const { randomUUID } = require('crypto');
const checkout = require('../services/cartCheckoutService');
const cartStockService = require('../services/cartStockService');
const cartDeliveryService = require('../services/cartDeliveryService');
const ownerBalanceService = require('../services/ownerBalanceService');
const { resolveCollectingGateway } = require('../services/payment/settlementGateway');
const settingsService = require('../services/settingsService');
const transactionService = require('../services/transactionService');
const orderTransactionItemService = require('../services/orderTransactionItemService');
const qrisService = require('../services/qrisService');
const modeService = require('../services/modeService');
const transactionRepository = require('../repositories/TransactionRepository');
const transactionItemsHelper = require('../utils/transactionItemsHelper');
const screenState = require('../state/screenState');
const buyerNotesState = require('../state/buyerNotesState');
const waMessageFormatter = require('../utils/waMessageFormatter');
const { deleteQrisMessage } = require('../utils/deleteQrisMessage');
const { htmlToWhatsApp } = require('../utils/waFormatter');
const { formatMoney } = require('../database/models/money');
const { sanitizeErrorMessage } = require('../utils/errorSanitizer');
const { buildPayConfirmButtons } = require('../utils/choiceScreens');
const { numberedPickId } = require('../utils/callbackIds');

const HOLD_MS = 6 * 60 * 1000;
// A crypto invoice stays payable for hours, so its stock is held as long
const CRYPTO_HOLD_MS = 24 * 60 * 60 * 1000;
const ownerOf = ctx => ctx.repositoryContext?.ownerId;

const logError = (where, err) => console.error(`[ ERROR ] [${moment().format('YYYY-MM-DD HH:mm:ss')}]: ${where}: ${err.message}`);

async function reportFailure(ctx, where, err) {
    logError(where, err);
    await ctx.reply(`*Terjadi kesalahan:* ${sanitizeErrorMessage(err)}`).catch(() => {});
}

/**
 * The priced cart, if it may be paid now. Tells the buyer and returns null
 * otherwise; never charges more than the cart screen showed.
 */
async function payableQuote(ctx) {
    const refuse = async message => {
        await ctx.reply(message);
        return null;
    };
    const settings = await settingsService.getSettings(ctx);
    if (settings?.cartEnabled !== true || ctx.isGroup) return refuse('Keranjang tidak tersedia.');
    if (await transactionService.getPendingTransaction(ctx, ctx.from)) {
        return refuse('Harap selesaikan transaksi sebelumnya.');
    }

    const quote = await checkout.quote(ctx);
    if (!quote.ok) return refuse(quote.message);

    const shown = screenState.getScreen(ctx.from)?.shownSubtotal;
    if (shown != null && quote.subtotal > shown) return refuse('Harga berubah. Ketik `keranjang` untuk melihat harga terbaru.');

    return { quote, settings };
}

/**
 * Resold lines cost the shop owner the wholesale price. It comes out of their
 * platform balance when the money reaches them directly (own gateway, or the
 * buyer's balance); otherwise settlement nets it off.
 */
async function ownerCanCover(ctx, quote) {
    const check = await ownerBalanceService.validateResellerBalance(ownerOf(ctx), {
        isResellerOrder: true, costPerUnit: quote.resellerCost, quantity: 1
    });
    if (!check.ok) await ctx.reply(check.message);
    return check.ok;
}

const takeWholesale = (ctx, quote, transactionId) => ownerBalanceService.deductForPurchase(
    ownerOf(ctx), quote.resellerCost,
    { transactionId, description: `Pembelian stok keranjang ${transactionId}` }
);

async function payWithGateway(ctx, gatewayType) {
    let claimed = null;
    try {
        const ready = await payableQuote(ctx);
        if (!ready) return;
        const { quote } = ready;
        const ownerPays = quote.resellerCost > 0
            && (await resolveCollectingGateway(ownerOf(ctx), gatewayType)).useOwnCredentials;
        if (ownerPays && !await ownerCanCover(ctx, quote)) return;

        const held = await checkout.claim(ctx, quote, {
            token: randomUUID(), transactionId: null, orderItemId: null,
            expiresAt: new Date(Date.now() + (gatewayType === 'wolvpay' ? CRYPTO_HOLD_MS : HOLD_MS))
        });
        if (!held.ok) return await ctx.reply(held.message);
        claimed = held.claimed;

        const buyerNotes = await buyerNotesState.getAppliedNotes(ctx.from);
        await ctx.reply(gatewayType ? '⏳ Membuat invoice crypto...' : '⏳ Membuat pembayaran...');
        const payment = await qrisService.generateProductQRIS({
            ctx,
            totalAmount: quote.total,
            orderAmount: quote.quantity,
            price: quote.subtotal,
            productName: `Keranjang (${quote.lines.length} produk)`,
            cartLines: quote.lines.map(line => `• ${checkout.label(line)} × ${line.quantity} = ${formatMoney(line.price * line.quantity)}`).join('\n'),
            voucherCode: quote.voucherCode,
            voucherDiscount: quote.voucherDiscount,
            gatewayType
        });

        const image = typeof payment.qrisImage === 'string' && !/^https?:\/\//i.test(payment.qrisImage)
            ? Buffer.from(payment.qrisImage.split(',').pop(), 'base64')
            : payment.qrisImage;
        const caption = `${htmlToWhatsApp(payment.messageText)}\n\n_Ketik *batal* untuk membatalkan pesanan_`;
        const sent = image ? await ctx.sendImage(image, caption) : await ctx.reply(caption);
        const messageId = sent?.key?.id || '0';

        const { items, ...record } = checkout.describe(quote, claimed, { paymentFee: payment.gatewayFee, feePaidBy: payment.feePaidBy });
        await transactionService.createTransaction(ctx, {
            ...record,
            transactionId: payment.transactionId,
            user_id: ctx.from,
            formattedDate: payment.formattedDate,
            payment_fee: payment.gatewayFee,
            totalPrice: payment.finalAmount,
            chatId: ctx.chat,
            messageId,
            transaction_type: 'product',
            payment_method_code: payment.paymentMethodCode,
            orderChannel: 'whatsapp',
            isDelivered: false,
            voucherCode: quote.voucherCode,
            voucherDiscount: quote.voucherDiscount,
            gateway_reference: payment.gatewayReference,
            expires_at: payment.expiresAt,
            buyer_notes: buyerNotes || null
        });
        await orderTransactionItemService.createTransactionItems(ctx, payment.transactionId, items);
        claimed = null;
        screenState.clear(ctx.from);
        if (buyerNotes) await buyerNotesState.clearBuyerNotes(ctx.from);

        if (ownerPays) {
            try {
                await takeWholesale(ctx, quote, payment.transactionId);
                await transactionRepository.updateOne(ctx, { transactionId: payment.transactionId }, { $set: { balance_deducted: true } });
            } catch (err) {
                // The order exists: cancel it the normal way so its stock comes back
                const pending = await transactionService.getPendingTransaction(ctx, ctx.from, 'product');
                await deleteQrisMessage(ctx.sock, pending);
                await transactionService.cancelTransaction(ctx, pending);
                throw err;
            }
        }
    } catch (err) {
        if (claimed) await checkout.release(ctx, claimed).catch(releaseErr => logError('cart release', releaseErr));
        await reportFailure(ctx, 'cart payment', err);
    }
}

async function affordable(ctx, ready) {
    if (ready.settings.saldoEnabled === false) {
        await ctx.reply('Fitur saldo sedang tidak tersedia.');
        return null;
    }
    const balance = await transactionService.getUserBalance(ctx, ctx.from);
    if (balance < ready.quote.total) {
        await ctx.reply(`Saldo tidak cukup. Saldo: ${formatMoney(balance)}, Diperlukan: ${formatMoney(ready.quote.total)}`);
        return null;
    }
    return { balance };
}

/** Balance step one: show what will be taken before taking it. */
async function reviewBalance(ctx) {
    try {
        const ready = await payableQuote(ctx);
        const funds = ready && await affordable(ctx, ready);
        if (!funds) return;

        const { quote } = ready;
        const text = waMessageFormatter.formatCartConfirmation({
            lines: quote.lines,
            total: quote.total,
            voucherCode: quote.voucherCode,
            voucherDiscount: quote.voucherDiscount,
            buyerNotes: await buyerNotesState.getAppliedNotes(ctx.from),
            confirmationQuestion: 'Lanjutkan pembelian ini menggunakan saldo Anda?'
        }) + `\n\nSaldo: ${formatMoney(funds.balance)}`;
        screenState.setScreen(ctx.from, 'CART_BALANCE', { shownSubtotal: quote.subtotal });

        const typed = () => ctx.reply(`${text}\n\n*1.* Ya, Bayar\n*2.* Batal\n\n_Ketik nomor untuk memilih_`);
        if (!await ctx.canUseInteractive?.()) return await typed();
        await ctx.replyWithButtons(
            text,
            buildPayConfirmButtons().map((button, index) => ({ ...button, id: numberedPickId('CART_BALANCE', index + 1) })),
            { onFallback: typed }
        );
    } catch (err) {
        await reportFailure(ctx, 'cart balance review', err);
    }
}

async function confirmBalance(ctx) {
    let claimed = null;
    let charged = null;
    try {
        const ready = await payableQuote(ctx);
        if (!ready || !await affordable(ctx, ready)) return;
        const { quote } = ready;
        const userId = ctx.from;
        if (quote.resellerCost > 0 && !await ownerCanCover(ctx, quote)) return;

        const transactionId = await transactionService.generateTransactionId('product', ctx);
        const held = await checkout.claim(ctx, quote, {
            token: randomUUID(), transactionId, orderItemId: null, expiresAt: new Date(Date.now() + HOLD_MS)
        });
        if (!held.ok) return await ctx.reply(held.message);
        claimed = held.claimed;
        // Leaving the confirmation screen first stops a second "1" paying twice
        screenState.clear(userId);
        const buyerNotes = await buyerNotesState.getAppliedNotes(userId);
        await ctx.reply('Memproses pesanan...');

        const newBalance = await transactionService.deductBalance(ctx, userId, quote.total);
        charged = { userId, amount: quote.total, transactionId };
        if (quote.resellerCost > 0) {
            await takeWholesale(ctx, quote, transactionId);
            charged.wholesale = quote.resellerCost;
        }

        const { items, ...record } = checkout.describe(quote, claimed);
        const paidAt = new Date();
        const formattedDate = moment().tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss');
        const created = await transactionService.createTransaction(ctx, {
            ...record,
            transactionId,
            user_id: userId,
            transaction_type: 'product',
            payment_method_code: 'balance',
            payment_status: 'paid',
            orderChannel: 'whatsapp',
            formattedDate,
            payment_fee: 0,
            totalPrice: quote.total,
            chatId: ctx.chat,
            messageId: '0',
            isSuccess: true,
            // Marked undelivered only once the items exist (see fulfilNow)
            isDelivered: true,
            voucherCode: quote.voucherCode,
            voucherDiscount: quote.voucherDiscount,
            balance_deducted: Boolean(charged.wholesale),
            buyer_notes: buyerNotes || null,
            ...(modeService.isMultiMode() ? { paid_at: paidAt, is_settled: true, settled_at: paidAt } : {})
        });
        await orderTransactionItemService.createTransactionItems(ctx, transactionId, items);

        // Recorded: from here the order owns the stock and the money
        claimed = null;
        charged = null;
        if (buyerNotes) await buyerNotesState.clearBuyerNotes(userId);

        const context = ctx.repositoryContext;
        const transaction = created?.toObject?.() || created || { transactionId };
        await cartStockService.settle(context, transaction, await orderTransactionItemService.getTransactionItems(context, transactionId));
        await transactionItemsHelper.markFlashSoldCompat(context, transaction)
            .catch(err => logError('cart markFlashSold', err));
        await cartDeliveryService.fulfilNow(ctx.sock, context, { transactionId }, formattedDate, { newBalance });
    } catch (err) {
        if (charged?.wholesale) {
            await ownerBalanceService.refundForCancelledOrder(ownerOf(ctx), charged.wholesale, {
                transactionId: charged.transactionId,
                description: `Refund pesanan gagal ${charged.transactionId}`
            }).catch(refundErr => logError(`cart owner refund ${charged.transactionId}`, refundErr));
        }
        if (charged) {
            await transactionService.topUpBalance(ctx, charged.userId, charged.amount)
                .catch(refundErr => logError(`cart refund ${charged.transactionId}`, refundErr));
        }
        if (claimed) await checkout.release(ctx, claimed).catch(releaseErr => logError('cart release', releaseErr));
        await reportFailure(ctx, 'cart balance payment', err);
    }
}

module.exports = {
    payQris: ctx => payWithGateway(ctx, null),
    payCrypto: ctx => payWithGateway(ctx, 'wolvpay'),
    reviewBalance,
    confirmBalance
};
