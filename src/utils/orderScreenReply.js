'use strict';

const { sendWithBanner } = require('./bannerResolver');
const { buildOrderMenu } = require('./choiceScreens');

/**
 * Send the order confirmation screen. Text mode sends the same numbered screen
 * as before (with banner when configured). Button mode sends the order detail
 * with the actions as a list; if that send fails the numbered screen is sent.
 *
 * @param {Object} ctx - WaCtx
 * @param {Object} o
 * @param {string} o.data - formatted order detail
 * @param {string} o.menuText - numbered action menu (text mode / fallback)
 * @param {boolean} [o.saldoEnabled]
 * @param {string|null} [o.voucherCode]
 * @param {string|null} [o.buyerNotes]
 * @param {string|null} [o.banner]
 */
async function replyOrderScreen(ctx, { data, menuText, saldoEnabled = true, voucherCode = null, buyerNotes = null, cartEnabled = false, cryptoEnabled = false, banner = null }) {
    const sendText = () => (banner
        ? sendWithBanner(ctx, `${data}${menuText}`, banner)
        : ctx.reply(`${data}${menuText}`));

    if (!(await ctx.canUseInteractive?.())) return sendText();

    const menu = buildOrderMenu({ saldoEnabled, voucherCode, buyerNotes, cartEnabled, cryptoEnabled });
    return ctx.replyWithList(
        `${data}\n\n_Pilih aksi lewat tombol di bawah._`,
        'Pilih Aksi',
        menu.sections,
        { onFallback: sendText }
    );
}

module.exports = { replyOrderScreen };
