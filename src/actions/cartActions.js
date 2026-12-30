const moment = require('moment-timezone');
const cartService = require('../services/cartService');
const cartPricingService = require('../services/cartPricingService');
const checkout = require('../services/cartCheckoutService');
const settingsService = require('../services/settingsService');
const cryptoAvailabilityService = require('../services/payment/cryptoAvailabilityService');
const screenState = require('../state/screenState');
const voucherState = require('../state/voucherState');
const buyerNotesState = require('../state/buyerNotesState');
const waMessageFormatter = require('../utils/waMessageFormatter');
const { formatMoney } = require('../database/models/money');
const { replyMaybeButtons } = require('../utils/replyMaybeButtons');
const { numberedPickId } = require('../utils/callbackIds');
const { sanitizeErrorMessage } = require('../utils/errorSanitizer');
const cartCheckout = require('./cartCheckout');

/** Carts exist only in private chats of shops that turned them on. */
function guarded(handler) {
    return async (ctx, ...args) => {
        try {
            const settings = await settingsService.getSettings(ctx);
            if (settings?.cartEnabled !== true || ctx.isGroup) return await ctx.reply('Keranjang tidak tersedia.');
            return await handler(ctx, ...args);
        } catch (err) {
            console.error(`[ ERROR ] [${moment().format('YYYY-MM-DD HH:mm:ss')}]: cart: ${err.message}`);
            await ctx.reply(`*Terjadi kesalahan:* ${sanitizeErrorMessage(err)}`).catch(() => {});
        }
    };
}

/** Actions of the cart screen, numbered like the order menu. */
function cartMenu({ payable, saldoEnabled, cryptoEnabled, voucherCode, buyerNotes }) {
    const actions = [];
    if (payable) {
        actions.push({ label: 'Bayar QRIS', action: 'qris' });
        if (saldoEnabled) actions.push({ label: 'Bayar Saldo', action: 'balance' });
        if (cryptoEnabled) actions.push({ label: 'Bayar Crypto', action: 'crypto' });
        actions.push(voucherCode ? { label: 'Hapus Voucher', action: 'remove-voucher' } : { label: 'Voucher', action: 'voucher' });
        if (buyerNotes) {
            actions.push({ label: 'Ubah Catatan', action: 'notes' }, { label: 'Hapus Catatan', action: 'remove-notes' });
        } else {
            actions.push({ label: 'Catatan Seller', action: 'notes' });
        }
    }
    actions.push({ label: 'Kosongkan Keranjang', action: 'clear' });
    return actions;
}

async function render(ctx) {
    const items = await cartService.items(ctx);
    if (items.length === 0) {
        screenState.clear(ctx.from);
        return replyMaybeButtons(ctx, '🛒 Keranjangmu masih kosong.', [{ id: 'menu:main', text: 'Lihat Produk' }]);
    }

    const { lines, total } = await cartPricingService.priceCart(ctx, items);
    const [voucher, settings, cryptoEnabled, buyerNotes] = await Promise.all([
        checkout.applyVoucher(ctx, lines.filter(line => line.available), total),
        settingsService.getSettings(ctx),
        cryptoAvailabilityService.isEnabledForOwner(ctx.repositoryContext?.ownerId),
        buyerNotesState.getAppliedNotes(ctx.from)
    ]);
    const menu = cartMenu({
        payable: total > 0 && lines.every(line => line.available),
        saldoEnabled: settings?.saldoEnabled !== false,
        voucherCode: voucher.voucherCode,
        cryptoEnabled,
        buyerNotes
    });
    const text = waMessageFormatter.formatCartConfirmation({
        title: 'Keranjang Kamu',
        lines,
        total: voucher.total,
        voucherCode: voucher.voucherCode,
        voucherDiscount: voucher.voucherDiscount,
        buyerNotes
    });

    screenState.setScreen(ctx.from, 'CART', {
        variantCode: null,
        productCode: null,
        cartCodes: lines.map(line => line.codeVariant),
        actionMap: Object.fromEntries(menu.map((item, index) => [index + 1, item.action])),
        // Checkout refuses to charge more than the buyer was shown
        shownSubtotal: total
    });

    const numbered = menu.map((item, index) => `*${index + 1}.* ${item.label}`).join('\n');
    const typed = () => ctx.reply(
        `${text}\n\n${numbered}\n*0.* Kembali\n\n_Ubah jumlah: \`ubah 1 3\`. Hapus item: \`hapus 1\`._`
    );
    if (!await ctx.canUseInteractive?.()) return typed();

    const rows = [
        ...menu.map((item, index) => ({ rowId: numberedPickId('CART', index + 1), title: item.label, description: '' })),
        { rowId: 'nav:back', title: 'Kembali', description: '' }
    ];
    const itemRows = lines.flatMap((line, index) => [
        { rowId: `cart:${index + 1}:${line.quantity + 1}`, title: `➕ Item ${index + 1}`, description: line.variantName },
        ...(line.quantity > 1 ? [{ rowId: `cart:${index + 1}:${line.quantity - 1}`, title: `➖ Item ${index + 1}`, description: line.variantName }] : []),
        { rowId: `cart:${index + 1}:0`, title: `🗑 Hapus item ${index + 1}`, description: line.variantName }
    ]);
    return ctx.replyWithList(
        `${text}\n\n_Pilih aksi lewat tombol di bawah._`,
        'Pilih Aksi',
        [{ title: 'Keranjang', rows }, { title: 'Ubah Item', rows: itemRows }],
        { onFallback: typed }
    );
}

async function addToCart(ctx, { variantCode, orderQuantity }) {
    const quantity = orderQuantity || 1;
    const line = await cartPricingService.resolveLine(ctx, { codeVariant: variantCode, quantity });
    if (!line) return ctx.reply('⚠️ Sudah tidak tersedia.');

    const result = await cartService.add(ctx, { codeVariant: variantCode, productCode: line.product.code, quantity }, line.stock);
    if (!result.ok) {
        return ctx.reply(result.reason === 'full' ? 'Keranjang penuh (maksimal 10 varian).' : 'Stok tidak cukup.');
    }
    return replyMaybeButtons(ctx, `✅ Masuk keranjang: ${line.productName} ${line.variantName} × ${quantity}\n\nKetik \`keranjang\` untuk melihat dan membayar.`, [
        { id: 'menu:cart', text: 'Lihat Keranjang' },
        { id: 'menu:main', text: 'Lihat Produk' }
    ]);
}

/** `ubah <item> <jumlah>` and `hapus <item>` on the cart screen. */
async function changeLine(ctx, number, quantity) {
    const codeVariant = screenState.getScreen(ctx.from)?.cartCodes?.[number - 1];
    if (!codeVariant) return ctx.reply('Nomor item tidak ada di keranjang.');

    const line = quantity > 0 ? await cartPricingService.resolveLine(ctx, { codeVariant, quantity }) : null;
    const result = await cartService.set(ctx, codeVariant, quantity, line?.stock || 0);
    if (!result.ok) return ctx.reply('Stok tidak cukup.');
    return render(ctx);
}

/** Ask for a voucher code, or apply the one given. */
async function voucher(ctx, code) {
    const quote = await checkout.quote(ctx);
    if (!quote.ok) return ctx.reply(quote.message);

    await voucherState.updateUserVoucherState(ctx.from, {
        awaitingVoucherCode: true, forCart: true, variantCode: null, orderAmount: quote.subtotal
    });
    if (!code) {
        return replyMaybeButtons(ctx, '*Masukkan Kode Voucher*\n\nKetik kode voucher yang ingin Anda gunakan.', [{ id: 'nav:cancel', text: 'Batal' }]);
    }
    const handleVoucherCodeInput = require('./voucherCodeInput');
    return handleVoucherCodeInput(ctx, code);
}

async function select(ctx, number) {
    switch (screenState.getScreen(ctx.from)?.actionMap?.[number]) {
        case 'qris': return cartCheckout.payQris(ctx);
        case 'balance': return cartCheckout.reviewBalance(ctx);
        case 'crypto': return cartCheckout.payCrypto(ctx);
        case 'voucher': return voucher(ctx);
        case 'remove-voucher':
            await voucherState.clearUserVoucherState(ctx.from);
            return render(ctx);
        case 'notes': return require('./handleBuyerNotes').handleAddBuyerNotes(ctx, null, 'cart');
        case 'remove-notes':
            await buyerNotesState.clearBuyerNotes(ctx.from);
            return render(ctx);
        case 'clear':
            await cartService.clear(ctx);
            return render(ctx);
        default: return ctx.reply('Pilih nomor yang tersedia, atau ketik `0` untuk kembali.');
    }
}

async function confirmSelect(ctx, number) {
    if (number === 1) return cartCheckout.confirmBalance(ctx);
    if (number === 2) return render(ctx);
    return ctx.reply('Ketik `1` untuk konfirmasi, `2` untuk batal.');
}

module.exports = {
    show: guarded(render),
    addToCart: guarded(addToCart),
    changeLine: guarded(changeLine),
    voucher: guarded(voucher),
    select: guarded(select),
    confirmSelect: guarded(confirmSelect)
};
