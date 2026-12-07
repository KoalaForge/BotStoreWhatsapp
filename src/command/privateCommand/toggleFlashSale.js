const clc = require('cli-color');
const moment = require('moment-timezone');
const settingsService = require('../../services/settingsService');
const { requireAdmin } = require('../../middleware/waAuth');

const VALID_VALUES = ['on', 'off'];

function _statusLabel(enabled) {
    return enabled ? '✅ Aktif' : '❌ Nonaktif';
}

/**
 * Toggle flash sale on/off for this bot.
 * Usage: .toggleflashsale on | .toggleflashsale off
 *
 * Strict opt-in: a missing setting counts as OFF (unlike the other toggles,
 * which default to on), because flash sale touches quota shared with the web.
 */
const toggleFlashSale = async (ctx) => {
    if (!await requireAdmin(ctx)) return;

    try {
        const args = ctx.commandArgs || [];
        const settings = await settingsService.getSettings(ctx);
        const current = settings?.flashSaleEnabled === true;

        if (args.length === 0) {
            return ctx.reply(
                `*Pengaturan Flash Sale*\n\n` +
                `*Status saat ini:* ${_statusLabel(current)}\n\n` +
                `.toggleflashsale on - Aktifkan flash sale\n` +
                `.toggleflashsale off - Nonaktifkan flash sale\n\n` +
                `Tutorial: .caraflashsale`
            );
        }

        const value = args[0].toLowerCase().trim();
        if (args.length !== 1 || !VALID_VALUES.includes(value)) {
            return ctx.reply('*Nilai tidak valid!*\n\nGunakan on atau off.\nContoh: .toggleflashsale on');
        }

        const enabled = value === 'on';
        if (enabled === current) {
            return ctx.reply(
                `*Tidak ada perubahan*\n\nFlash Sale sudah dalam status *${enabled ? 'Aktif' : 'Nonaktif'}*.`
            );
        }

        await settingsService.updateSettings(ctx, { flashSaleEnabled: enabled });
        await ctx.reply(
            `*Flash Sale berhasil ${enabled ? 'diaktifkan' : 'dinonaktifkan'}*\n\n` +
            `*Status baru:* ${_statusLabel(enabled)}\n\n` +
            (enabled
                ? `Campaign yang sedang berjalan akan memotong harga produk. Pembeli bisa melihat daftar lewat \`.flashsale\`.`
                : `Semua produk kembali ke harga normal. Pesanan flash sale yang sudah dibuat tetap diproses.`)
        );
        console.log(
            clc.green.bold('[ SUCCESS ]') +
            ` [${moment().format('HH:mm:ss')}]: ` +
            clc.blueBright(`flashSaleEnabled set to '${enabled}' by user ${ctx.from}`)
        );
    } catch (err) {
        await ctx.reply('*Terjadi kesalahan, silakan coba lagi.*');
        console.log(
            clc.red.bold('[ ERROR ]') +
            ` [${moment().format('HH:mm:ss')}]: ` +
            clc.redBright(`Error in toggleFlashSale: ${err.message}`)
        );
    }
};

module.exports = toggleFlashSale;
