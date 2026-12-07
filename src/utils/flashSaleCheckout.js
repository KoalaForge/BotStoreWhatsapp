const flashSaleService = require('../services/flashSaleService');
const flashSaleRepository = require('../repositories/FlashSaleRepository');
const { formatMoney } = require('../database/models/money');

/**
 * Checkout-side flash sale helpers shared by payWithQris and confirmPayBalance.
 *
 * Lifecycle of a claim: claimQuota (here) -> order items persisted (the
 * transaction now owns the slots) -> released by transactionItemsHelper on
 * cancel/expiry, or marked sold on payment. Until the items are persisted, the
 * caller holds the claim and must releaseClaim() on any failure.
 */

/**
 * What the buyer was shown, to keep on the order screen state.
 * Payment handlers must never charge more than this, even if flash sale
 * eligibility changes before the buyer confirms.
 *
 * @param {number} effectivePrice - unit price shown
 * @param {Object|null} flashSale - flash payload shown, or null
 * @returns {{shownPrice: number, flashSale: Object|null}}
 */
function buildSnapshot(effectivePrice, flashSale) {
    return { shownPrice: effectivePrice, flashSale: flashSale || null };
}

/**
 * Compare the freshly resolved price with what the buyer was shown.
 *
 * Only a flash order can be "worse than shown" (campaign ended, sold out, or
 * another item now applies), so only a snapshot that carried a flash sale is
 * enforced. A snapshot that is missing entirely (restart, expired screen) is
 * not enforced, same as before flash sale existed.
 *
 * @param {Object|null} snapshot - { shownPrice, flashSale } from screen state
 * @param {Object} resolved - { effectivePrice, flashSale } from resolveOrderContext
 * @returns {string|null} message to send the buyer when the order must be aborted, else null
 */
function checkShownPrice(snapshot, { effectivePrice, flashSale }) {
    const shown = snapshot?.flashSale;
    if (!shown) return null;

    const sameItem = flashSale && flashSale.itemId === shown.itemId;
    const priceRose = Number.isFinite(snapshot.shownPrice) && effectivePrice > snapshot.shownPrice;

    if (!sameItem || priceRose) {
        return `*Harga berubah.*\n\nPromo flash sale sudah berakhir atau habis, harga sekarang ${formatMoney(effectivePrice)}/pcs.\n_Silakan buka ulang pesanan untuk melihat harga terbaru._`;
    }
    return null;
}

/**
 * Claim flash quota for an order, AFTER stock was claimed and BEFORE any money
 * moves or a QRIS is created.
 *
 * @param {Object} ctx - WaCtx
 * @param {Object} params
 * @param {Object|null} params.flashSale - resolved flash payload of this order
 * @param {string} params.userId - buyer id as stored in transaction.user_id
 * @param {number} params.quantity
 * @returns {Promise<{ok: true, claimed: ({itemId: string, qty: number}|null)}|{ok: false, message: string}>}
 */
async function claimForOrder(ctx, { flashSale, userId, quantity }) {
    if (!flashSale) return { ok: true, claimed: null };

    const limit = await flashSaleService.checkPerUserLimit(flashSale, userId, quantity, {
        ownerId: ctx.repositoryContext?.ownerId ?? null
    });
    if (limit) {
        return {
            ok: false,
            message: `*Batas pembelian promo tercapai.*\n\nMaksimal ${limit.max} pcs per pembeli untuk promo ini, kamu sudah membeli ${limit.already} pcs.`
        };
    }

    const claimedItem = await flashSaleRepository.claimQuota(flashSale.itemId, quantity);
    if (!claimedItem) {
        return {
            ok: false,
            message: '*Kuota flash sale sudah habis.*\n_Silakan buka ulang pesanan untuk melihat harga terbaru._'
        };
    }

    return { ok: true, claimed: { itemId: flashSale.itemId, qty: quantity } };
}

/**
 * Give back a claim still held by the caller (failure before the order items
 * were persisted). Never throws: a failed release must not mask the original error.
 *
 * @param {{itemId: string, qty: number}|null} claimed
 * @returns {Promise<void>}
 */
async function releaseClaim(claimed) {
    if (!claimed) return;
    try {
        await flashSaleRepository.releaseQuota(claimed.itemId, claimed.qty);
    } catch (err) {
        console.error('[ flashSaleCheckout ] release failed:', { itemId: claimed.itemId, error: err.message });
    }
}

/**
 * Shape accepted by orderTransactionItemService.createTransactionItems.
 *
 * @param {Object|null} flashSale
 * @returns {{flashSaleId: string, flashSaleItemId: string, discountType: string, discountValue: number}|null}
 */
function toItemSnapshot(flashSale) {
    if (!flashSale) return null;
    return {
        flashSaleId: flashSale.campaignId,
        flashSaleItemId: flashSale.itemId,
        discountType: flashSale.discountType,
        discountValue: flashSale.discountValue
    };
}

module.exports = { buildSnapshot, checkShownPrice, claimForOrder, releaseClaim, toItemSnapshot };
