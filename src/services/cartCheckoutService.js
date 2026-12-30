const cartService = require('./cartService');
const cartPricingService = require('./cartPricingService');
const orderService = require('./orderService');
const variantAccessGuard = require('./variantAccessGuard');
const flashSaleCheckout = require('../utils/flashSaleCheckout');
const { recalculateOrderProfit } = require('./orderProfitService');

const label = line => `${line.productName} ${line.variantName}`;
const wholesaleOf = lines => lines.reduce((sum, line) => sum + (line.isReseller ? line.cost * line.quantity : 0), 0);

/**
 * The voucher is shared over the lines by value. A resold line can only give up
 * its markup: the wholesale part is owed to the platform.
 */
function shareDiscount(lines, discount) {
    const gross = lines.map(line => line.price * line.quantity);
    const subtotal = gross.reduce((sum, value) => sum + value, 0);
    let left = discount;

    return lines.map((line, index) => {
        const share = index === lines.length - 1 || !subtotal ? left : Math.round((discount * gross[index]) / subtotal);
        left -= share;
        return line.isReseller ? Math.min(share, Math.max(0, (line.price - line.cost) * line.quantity)) : share;
    });
}

async function applyVoucher(ctx, lines, subtotal) {
    const { voucherCode, voucherDiscount } = await orderService.getVoucherDetails(ctx.from, subtotal);
    const shares = shareDiscount(lines, voucherDiscount);
    const discount = shares.reduce((sum, share) => sum + share, 0);

    return { voucherCode, voucherDiscount: discount, shares, total: Math.max(0, subtotal - discount) };
}

/** What the cart costs right now, or why it cannot be bought. */
async function quote(ctx) {
    const items = await cartService.items(ctx);
    if (items.length === 0) return { ok: false, message: 'Keranjangmu masih kosong.' };

    const { lines, total: subtotal } = await cartPricingService.priceCart(ctx, items);
    if (lines.some(line => !line.available)) {
        return { ok: false, message: 'Ada item yang stoknya kurang atau sudah tidak tersedia. Perbaiki dulu di keranjang.' };
    }

    for (const line of lines) {
        const access = await variantAccessGuard.checkPayment(ctx, ctx.from, line.codeVariant, line.product.code, {
            productRequiresWhitelist: line.product.requiresWhitelist === true,
            variantRequiresWhitelist: line.variant.requiresWhitelist === true
        });
        if (!access.allowed) return { ok: false, message: access.message };
    }

    return {
        ok: true,
        lines,
        subtotal,
        ...await applyVoucher(ctx, lines, subtotal),
        quantity: lines.reduce((sum, line) => sum + line.quantity, 0),
        resellerCost: wholesaleOf(lines)
    };
}

/** Give back the stock and flash sale slots of claimed lines. */
async function release(ctx, claimed) {
    for (const { line, stockItems, flashClaimed } of claimed) {
        await orderService.restoreClaimedStock(ctx, { stockItems, isReseller: line.isReseller });
        await flashSaleCheckout.releaseClaim(flashClaimed);
    }
}

/**
 * Take the stock (and flash sale slot) of every line, or of none.
 * Stock comes first: it is scarcer and cheap to give back.
 */
async function claim(ctx, { lines }, reservation) {
    const claimed = [];
    const refuse = async message => {
        await release(ctx, claimed);
        return { ok: false, message };
    };

    try {
        for (const line of lines) {
            let stock;
            try {
                stock = await orderService.processOrderStock(ctx, {
                    isReseller: line.isReseller,
                    variant: line.variant,
                    quantity: line.quantity,
                    productInfo: { productCode: line.product.code, productName: line.productName, variantName: line.variantName },
                    reservation
                });
            } catch (err) {
                if (!orderService.isStockUnavailableError(err)) throw err;
                return refuse(`Stok ${label(line)} tidak cukup. Tidak ada yang ditagih.`);
            }

            const entry = { line, stockItems: stock.stockItems, flashClaimed: null };
            claimed.push(entry);
            const quota = await flashSaleCheckout.claimForOrder(ctx, { flashSale: line.flash, userId: ctx.from, quantity: line.quantity });
            if (!quota.ok) return refuse(quota.message);
            entry.flashClaimed = quota.claimed;
        }
    } catch (err) {
        await release(ctx, claimed);
        throw err;
    }

    return { ok: true, claimed };
}

/**
 * Transaction fields and item rows of a claimed cart. The header keeps the first
 * variant for old readers; cart_lines carries what each variant really sold.
 */
function describe(order, claimed, { paymentFee = 0, feePaidBy = null } = {}) {
    const { lines, shares } = order;
    const ownDiscount = lines.reduce((sum, line, index) => sum + (line.isReseller ? 0 : shares[index]), 0);
    const ownProfit = recalculateOrderProfit(
        { profit: 0, orderChannel: 'whatsapp', is_reseller_order: false, voucherDiscount: ownDiscount, payment_fee: paymentFee, fee_paid_by: feePaidBy },
        claimed.filter(({ line }) => !line.isReseller).map(({ line, stockItems }) => ({ unit_price: line.price, data: stockItems }))
    );
    const resoldProfit = lines.reduce((sum, line, index) =>
        sum + (line.isReseller ? (line.price - line.cost) * line.quantity - shares[index] : 0), 0);
    const resellerCost = wholesaleOf(lines);

    return {
        productCode: lines[0].codeVariant,
        orderQuantity: order.quantity,
        profit: ownProfit + resoldProfit,
        ...(resellerCost > 0 ? { reseller_cost: resellerCost } : {}),
        cart_lines: lines.map((line, index) => ({
            productCode: line.codeVariant, quantity: line.quantity, totalPrice: line.price * line.quantity - shares[index]
        })),
        item_summary: lines.map(line => `${label(line)} x${line.quantity}`).join(', '),
        items: claimed.map(({ line, stockItems }) => ({
            codeVariant: line.codeVariant,
            quantity: line.quantity,
            unitPrice: line.price,
            costPrice: line.isReseller ? line.cost : null,
            stockItems,
            productInfo: { productCode: line.product.code, productName: line.productName, variantName: line.variantName },
            flashSale: flashSaleCheckout.toItemSnapshot(line.flash)
        }))
    };
}

module.exports = { quote, claim, release, describe, label, applyVoucher };
