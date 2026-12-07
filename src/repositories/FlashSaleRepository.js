const FlashSaleModel = require('../database/models/flashSaleModels');
const FlashSaleItemModel = require('../database/models/flashSaleItemModels');

/**
 * Flash Sale Repository
 *
 * Deliberately does NOT extend BaseRepository. BaseRepository._buildFilter
 * forces `ownerId: null` (exact match) in SINGLE mode and *throws* in MULTI
 * mode when ownerId is absent for an OwnerScoped model — neither behavior
 * fits here. Laravel's PlatformScope treats a platform-owned row as
 * `ownerId` being null OR an empty string, and this repository must be able
 * to query platform campaigns (ownerId null) even when called from a MULTI
 * mode context (a reseller's own products can still be discounted only by
 * that reseller's own campaigns, while the bot's own SINGLE-mode catalog
 * intentionally resolves platform campaigns). Hand-rolling the filter keeps
 * that distinction explicit instead of hiding it inside a generic helper.
 */
class FlashSaleRepository {
    /**
     * @param {string|null} ownerId - null/empty = platform-owned rows.
     * @returns {Object} Mongo filter fragment
     * @private
     */
    _ownerFilter(ownerId) {
        return ownerId ? { ownerId } : { ownerId: { $in: [null, ''] } };
    }

    /**
     * Campaigns currently running for this owner scope.
     * Mirrors Laravel's `FlashSale::running()` scope exactly:
     * is_active AND starts_at <= now AND ends_at > now.
     *
     * @param {string|null} ownerId
     * @returns {Promise<Array<Object>>}
     */
    async findRunningCampaigns(ownerId) {
        const now = new Date();
        return FlashSaleModel.find({
            ...this._ownerFilter(ownerId),
            is_active: true,
            starts_at: { $lte: now },
            ends_at: { $gt: now },
        }).lean();
    }

    /**
     * Active items belonging to the given campaign ids, scoped to the same
     * owner. `flash_sale_id` on items is stored as a string by Laravel
     * (`@property string $flash_sale_id`) — callers must pass string ids.
     *
     * @param {string|null} ownerId
     * @param {Array<string>} campaignIds
     * @returns {Promise<Array<Object>>}
     */
    async findActiveItemsForCampaigns(ownerId, campaignIds) {
        if (!campaignIds || campaignIds.length === 0) return [];

        return FlashSaleItemModel.find({
            ...this._ownerFilter(ownerId),
            is_active: true,
            flash_sale_id: { $in: campaignIds },
        }).lean();
    }

    /**
     * Atomically claim `qty` slots. Succeeds only when
     * claimed_count + qty <= quota — a single findOneAndUpdate guard, so
     * concurrent checkouts can never oversell a campaign without needing a
     * multi-document transaction. Mirrors Laravel's FlashSaleQuotaService::claim
     * exactly, with one deliberate, strictly-safer divergence: `$ifNull` on
     * claimed_count. Laravel omits it, so a legacy row missing claimed_count
     * would evaluate `$add` to null, `$lte` to false, and become permanently
     * unclaimable — the $ifNull variant treats a missing counter as 0 instead,
     * and still cannot oversell.
     *
     * @param {string} itemId
     * @param {number} qty
     * @returns {Promise<Object|null>} the updated item on success, or null
     *   when there weren't enough slots left (or the item is inactive /
     *   doesn't exist) — callers treat null as "sold out".
     */
    async claimQuota(itemId, qty) {
        if (!itemId || !(qty > 0)) return null;

        return FlashSaleItemModel.findOneAndUpdate(
            {
                _id: itemId,
                is_active: true,
                $expr: { $lte: [{ $add: [{ $ifNull: ['$claimed_count', 0] }, qty] }, '$quota'] },
            },
            { $inc: { claimed_count: qty } },
            { new: true }
        ).lean();
    }

    /**
     * Release `qty` previously claimed slots (order cancelled/expired/failed).
     * No `is_active` check — an admin may have deactivated the item mid-flight
     * and an in-flight release must still succeed. Guarded so claimed_count
     * never goes negative; idempotency against a double release for the same
     * order is the caller's responsibility (see the flash_quota_released CAS
     * flag on the transaction document).
     *
     * @param {string} itemId
     * @param {number} qty
     * @returns {Promise<void>}
     */
    async releaseQuota(itemId, qty) {
        if (!itemId || !(qty > 0)) return;

        await FlashSaleItemModel.updateOne(
            { _id: itemId, claimed_count: { $gte: qty } },
            { $inc: { claimed_count: -qty } }
        );
    }

    /**
     * Record `qty` units as actually sold. Display-only — it never gates
     * availability, claimed_count does that — so a missed increment here is
     * cosmetic and safe to best-effort/log-and-continue at call sites.
     *
     * @param {string} itemId
     * @param {number} qty
     * @returns {Promise<void>}
     */
    async markSold(itemId, qty) {
        if (!itemId || !(qty > 0)) return;

        await FlashSaleItemModel.updateOne({ _id: itemId }, { $inc: { sold_count: qty } });
    }
}

module.exports = new FlashSaleRepository();
