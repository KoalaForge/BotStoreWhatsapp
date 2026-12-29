const moment = require('moment-timezone');
const flashSaleService = require('./flashSaleService');
const voucherService = require('./voucherService');
const { formatMoney } = require('../database/models/money');

/**
 * The short promo lines on the welcome screen. A line exists only while the
 * promo can actually be used.
 */

/** "s/d" figure for a set of discounts, or null when they cannot be compared. */
function biggestDiscount(discounts) {
    const types = new Set(discounts.map(discount => discount.discount_type));
    if (types.size !== 1) return null;

    const best = discounts.reduce((a, b) => (b.discount_value > a.discount_value ? b : a));
    const label = best.discount_type === 'percentage' ? `${best.discount_value}%` : formatMoney(best.discount_value);
    return { best, label };
}

async function flashLine(ctx) {
    const ownerId = ctx.repositoryContext?.ownerId ?? null;
    const entries = (await flashSaleService.listEligibleItems(ctx, { ownerId }))
        .filter(entry => new Date(entry.campaign.ends_at).getTime() > Date.now());
    if (entries.length === 0) return null;

    const top = biggestDiscount(entries.map(entry => entry.item));
    const endsAt = top
        ? entries.find(entry => entry.item === top.best).campaign.ends_at
        : Math.max(...entries.map(entry => new Date(entry.campaign.ends_at).getTime()));
    const offer = top ? `diskon s/d ${top.label}` : 'sedang berlangsung';

    return `🔥 *Flash Sale* ${offer}, sampai ${moment(endsAt).tz('Asia/Jakarta').format('DD/MM HH:mm')} WIB`;
}

async function voucherLine(ctx) {
    const usable = (await voucherService.getAllVouchers(ctx, true)).filter(voucher => voucher.isValid());
    if (usable.length === 0) return null;

    const top = biggestDiscount(usable);
    return `🎟️ Ada *voucher* diskon ${top ? `s/d ${top.label} ` : ''}buat kamu`;
}

/** @returns {Promise<{flash: string|null, voucher: string|null}>} */
async function getPromoTeaser(ctx) {
    const [flash, voucher] = await Promise.all([
        flashLine(ctx).catch(() => null),
        voucherLine(ctx).catch(() => null)
    ]);
    return { flash, voucher };
}

module.exports = { getPromoTeaser };
