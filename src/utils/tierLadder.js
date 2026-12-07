'use strict';

/**
 * Wholesale ("grosir") price ladder shown to buyers, same layout as the
 * Telegram bot's product page and order screen.
 */

const { formatMoney } = require('../database/models/money');

/** The tier rows only (no header) — used under each variant in a list. */
function renderTierLines(tiers, activeMinQty = null) {
    if (!Array.isArray(tiers) || tiers.length === 0) return '';
    let text = '';
    tiers.forEach((t, i) => {
        const pipe = i === tiers.length - 1 ? '└' : '├';
        const active = activeMinQty != null && t.minQty === activeMinQty ? ' ✓' : '';
        text += `   ${pipe} ${t.minQty} pcs → ${formatMoney(t.unitPrice)}${active}\n`;
    });
    return text;
}

/**
 * @param {Array<{minQty: number, unitPrice: number}>|null} tiers - ascending by minQty
 * @param {number|null} [activeMinQty] - tier that applies to the current quantity
 * @returns {string} WhatsApp-formatted block ending in a newline, '' when no tiers
 */
function renderTierLadder(tiers, activeMinQty = null) {
    if (!Array.isArray(tiers) || tiers.length === 0) return '';
    return `📦 *Grosir*\n${renderTierLines(tiers, activeMinQty)}`;
}

/** Raw `tier_pricing` rows (min_qty/price, maybe strings) → ladder tiers. */
function tiersFromDisplay(rawTiers) {
    return (rawTiers || [])
        .map(t => ({ minQty: parseInt(t.min_qty, 10), unitPrice: parseInt(t.price, 10) }))
        .filter(t => t.minQty >= 2 && t.unitPrice >= 1)
        .sort((a, b) => a.minQty - b.minQty);
}

/** A variant item from buildVariantItems → ladder tiers. */
function itemTiers(item) {
    return (item?.tiers || []).map(t => ({ minQty: t.minQty, unitPrice: t.tierUnitPrice }));
}

/** Short hint for a list row, e.g. "Grosir ≥5 pcs". */
function cheapestTierLabel(tiers) {
    if (!Array.isArray(tiers) || tiers.length === 0) return '';
    return `Grosir ≥${tiers[0].minQty} pcs`;
}

/**
 * Tiers for the order screen ladder. Own variants only: for a resold platform
 * variant the raw tier price is not what the buyer pays, so resellers keep the
 * plain "min N pcs" hint.
 */
function orderLadderTiers(ctx, variant, isReseller) {
    if (isReseller || !variant) return null;
    const tiers = tiersFromDisplay(ctx.pricingService.getDisplayTiers(variant));
    return tiers.length > 0 ? tiers : null;
}

module.exports = {
    orderLadderTiers,
    renderTierLadder,
    renderTierLines,
    tiersFromDisplay,
    itemTiers,
    cheapestTierLabel
};
