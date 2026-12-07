const moment = require('moment-timezone');
const screenState = require('../state/screenState');
const { isFlashSaleEnabled } = require('../utils/featureFlags');
const { buildFlashSalePagePayload } = require('../utils/flashSalePageRenderer');
const { sanitizeErrorMessage } = require('../utils/errorSanitizer');
const showPesanan = require('./showPesanan');
const { buildFlashMenu } = require('../utils/choiceScreens');

const SCREEN = 'FLASH_SALE_LIST';

/**
 * Show one page of the flash sale browse screen and remember, in screen state,
 * which variant each number maps to.
 *
 * @param {Object} ctx - WaCtx
 * @param {number} [page=1]
 */
async function handleFlashSaleList(ctx, page = 1) {
    try {
        if (!await isFlashSaleEnabled(ctx)) {
            return ctx.reply('Flash sale sedang tidak aktif.');
        }

        const payload = await buildFlashSalePagePayload(ctx, { page });
        if (!payload) {
            return ctx.reply('Belum ada flash sale yang berjalan saat ini.');
        }

        // Start from a clean screen: a stale order snapshot must not leak into
        // the flow that starts when the buyer picks an item.
        screenState.clear(ctx.from);
        screenState.setScreen(ctx.from, SCREEN, {
            flashRows: payload.rows,
            flashPage: payload.page,
            flashTotalPages: payload.totalPages
        });

        if (await ctx.canUseInteractive?.()) {
            await ctx.replyWithList(
                '🔥 *FLASH SALE*\n\n_Pilih promo lewat tombol, atau ketik nomornya. Navigasi: n / p / r / 0._',
                'Pilih Promo',
                buildFlashMenu({ items: payload.items, page: payload.page, totalPages: payload.totalPages }).sections,
                { onFallback: () => ctx.reply(payload.text) }
            );
            return;
        }

        await ctx.reply(payload.text);
    } catch (err) {
        console.error(`[ ERROR ] [${moment().format('YYYY-MM-DD HH:mm:ss')}]:`, {
            userId: ctx.from,
            error: err.message,
            stack: err.stack
        });
        await ctx.reply(`*Terjadi kesalahan:* ${sanitizeErrorMessage(err)}\n_Silakan coba lagi atau hubungi admin jika masalah berlanjut._`);
    }
}

/**
 * FLASH_SALE_LIST: a number picks that row and continues in the normal order
 * flow, which prices flash sales (own variants and resold platform variants).
 *
 * @returns {Promise<boolean>} true when handled
 */
async function handleFlashSaleSelect(ctx, userId, num, state) {
    const rows = state.flashRows;
    if (!Array.isArray(rows) || rows.length === 0) {
        await ctx.reply('Daftar flash sale tidak tersedia. Ketik `.flashsale` untuk membukanya lagi.');
        return true;
    }

    const row = rows[num - 1];
    if (!row) {
        await ctx.reply(`Pilih nomor 1-${rows.length}.`);
        return true;
    }

    ctx.match = [String(num), row.variantCode];
    screenState.setScreen(userId, 'ORDER_CONFIRM', {
        variantCode: row.variantCode,
        productCode: row.productCode
    });

    await showPesanan(ctx);
    return true;
}

/**
 * FLASH_SALE_LIST text navigation: n (next), p (previous), r (refresh).
 *
 * @param {string} lower - lower-cased, trimmed message text
 * @returns {Promise<boolean>} true when the text was a navigation word
 */
async function handleFlashSaleNav(ctx, userId, lower, state) {
    const page = state.flashPage || 1;
    const total = state.flashTotalPages || 1;

    if (['n', 'next', 'lanjut'].includes(lower)) {
        if (page >= total) {
            await ctx.reply('Ini halaman terakhir.');
            return true;
        }
        await handleFlashSaleList(ctx, page + 1);
        return true;
    }
    if (['p', 'prev', 'sebelumnya'].includes(lower)) {
        if (page <= 1) {
            await ctx.reply('Ini halaman pertama.');
            return true;
        }
        await handleFlashSaleList(ctx, page - 1);
        return true;
    }
    if (['r', 'refresh'].includes(lower)) {
        await handleFlashSaleList(ctx, page);
        return true;
    }
    return false;
}

module.exports = handleFlashSaleList;
module.exports.handleFlashSaleSelect = handleFlashSaleSelect;
module.exports.handleFlashSaleNav = handleFlashSaleNav;
module.exports.SCREEN = SCREEN;
