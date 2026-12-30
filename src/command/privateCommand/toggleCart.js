const clc = require('cli-color');
const moment = require('moment-timezone');
const settingsService = require('../../services/settingsService');
const { requireAdmin } = require('../../middleware/waAuth');

const statusLabel = enabled => (enabled ? '✅ Aktif' : '❌ Nonaktif');

/**
 * Toggle the buyer cart. Usage: .togglecart on | .togglecart off
 * Default: off.
 */
const toggleCart = async (ctx) => {
    if (!await requireAdmin(ctx)) return;

    try {
        const args = ctx.commandArgs || [];
        const current = (await settingsService.getSettings(ctx))?.cartEnabled === true;

        if (args.length === 0) {
            return ctx.reply(
                `🛒 *Keranjang:* ${statusLabel(current)}\n\n.togglecart on - Aktifkan\n.togglecart off - Nonaktifkan`
            );
        }

        const value = args[0].toLowerCase();
        if (args.length !== 1 || !['on', 'off'].includes(value)) {
            return ctx.reply('*Nilai tidak valid!*\n\nContoh: .togglecart on');
        }

        const enabled = value === 'on';
        if (enabled !== current) await settingsService.updateSettings(ctx, { cartEnabled: enabled });
        await ctx.reply(`✅ Keranjang: ${statusLabel(enabled)}`);
    } catch (err) {
        await ctx.reply('*Terjadi kesalahan, silakan coba lagi.*');
        console.log(clc.red.bold('[ ERROR ]') + ` [${moment().format('HH:mm:ss')}]: ` + clc.redBright(`toggleCart: ${err.message}`));
    }
};

module.exports = toggleCart;
