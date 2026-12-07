const flashSaleRepository = require('../repositories/FlashSaleRepository');
const settingsService = require('./settingsService');
const roleService = require('./roleService');
const PriceType = require('../enums/PriceType');
const TransactionModel = require('../database/models/transactionModels');
const OrderTransactionItemModel = require('../database/models/orderTransactionItemsModels');

const PRODUCT_TARGET_TYPE = 'product';
const SUBSCRIPTION_TARGET_TYPE = 'subscription_plan';

// Negative-only cache: "this owner currently has no eligible flash item".
// Never cache a positive answer — a `true` result could outlive sell-out or
// campaign end. Cleared implicitly by TTL; invalidated on process restart.
const HAS_ITEMS_NEGATIVE_CACHE_TTL_MS = 30 * 1000;
const _hasItemsNegativeCache = new Map(); // ownerKey -> expiresAt (ms)

/**
 * Flash Sale Service — bot-side port of koalabotbe's FlashSaleResolver.
 *
 * Reads the Laravel-owned `flash_sales` / `flash_sale_items` collections
 * (see FlashSaleRepository) and replicates its eligibility rules and
 * discount math exactly, so a variant's flash price on the bot matches the
 * web storefront to the rupiah.
 *
 * Deliberately does NOT cache pricing/eligibility data beyond a single
 * request-like scope — quota and price must be live. See `_loadOwnerEntries`.
 *
 * Semantic divergence from Laravel (documented for operators in the
 * `.caraflashsale` tutorial too): Laravel's `applies_to_roles` gates the END
 * CUSTOMER's role. The bot has no reliable concept of an anonymous WhatsApp
 * buyer's web role — the only role concept the bot already uses for pricing
 * is the BOT OWNER's role (see `pricingService.calculatePriceForQty`). So on
 * the bot, `applies_to_roles` gates which TENANTS get the flash price, not
 * which buyers do.
 */
class FlashSaleService {
    /**
     * @param {Object|null} ctx - WaCtx (optional)
     * @returns {Promise<boolean>}
     */
    async isEnabled(ctx = null) {
        try {
            const settings = await settingsService.getSettings(ctx);
            return settings?.flashSaleEnabled === true;
        } catch (err) {
            // Fail-closed: a transient settings read failure must never
            // silently apply a discount / claim quota the owner didn't ask
            // for. Falling back to "disabled" always degrades to normal
            // pricing, which is safe.
            console.error('[FlashSaleService] isEnabled check failed, failing closed:', err.message);
            return false;
        }
    }

    /**
     * Resolve full flash-sale pricing for a variant, for the calling owner's
     * pricing context — or null when no eligible flash sale applies.
     *
     * @param {Object|null} ctx - WaCtx (used for per-render memoization; optional)
     * @param {Object} variant - ProductVariant document (needs codeVariant, price, ownerId)
     * @param {Object} opts
     * @param {string|null} opts.ownerId - The bot-owner ownerId whose role gates `applies_to_roles`
     *   (NOT necessarily the variant's own ownerId — see `_findEntry`).
     * @returns {Promise<Object|null>} { itemId, campaignId, unitPrice, originalPrice, savings,
     *   savingsPercentage, endsAt, remaining, quota, maxQtyPerUser, discountType, discountValue }
     */
    async resolveForVariant(ctx, variant, { ownerId = null } = {}) {
        if (!(await this.isEnabled(ctx))) return null;
        if (!variant || !variant.codeVariant) return null;

        const entry = await this._findEntry(ctx, variant);
        if (!entry) return null;

        const { item, campaign } = entry;

        if (this._remaining(item) <= 0) return null;

        const role = await roleService.getUserRole(ownerId);
        if (!this._appliesToRole(campaign, role)) return null;

        const originalPrice = Number(variant.price) || 0;
        const unitPrice = this.applyDiscount(item, originalPrice);
        const savings = Math.max(0, originalPrice - unitPrice);
        const savingsPercentage = originalPrice > 0 ? Math.round((savings / originalPrice) * 100) : 0;

        return {
            itemId: String(item._id),
            campaignId: String(campaign._id),
            unitPrice,
            originalPrice,
            savings,
            savingsPercentage,
            endsAt: campaign.ends_at,
            remaining: this._remaining(item),
            quota: item.quota,
            maxQtyPerUser: item.max_qty_per_user ?? null,
            discountType: item.discount_type,
            discountValue: item.discount_value,
        };
    }

    /**
     * Thin wrapper around resolveForVariant for call sites that only need
     * the price, not the full display payload.
     *
     * @returns {Promise<number|null>}
     */
    async priceFor(ctx, variant, ownerId) {
        const data = await this.resolveForVariant(ctx, variant, { ownerId });
        return data ? data.unitPrice : null;
    }

    /**
     * Apply the reseller's OWN flash campaign to the sell price of a platform
     * variant they resell. Only the sell price is discounted: `costPrice` (what
     * the reseller pays the platform) is a hard lower bound, so a discount or a
     * missing floor can never sell below cost or leak platform revenue.
     *
     * Campaigns are read for `ownerId` only — never the platform scope — so a
     * platform sale cannot discount a reseller's resold stock.
     *
     * @param {Object|null} ctx
     * @param {Object} platformVariant - needs codeVariant
     * @param {Object} opts
     * @param {string|null} opts.ownerId - the reseller (bot owner)
     * @param {number} opts.sellPrice - price after markup/override
     * @param {number} opts.costPrice - platform price after the owner's role
     * @returns {Promise<{price: number, flash: Object|null}>} same shape as
     *   pricingService.calculatePriceWithFlash
     */
    async applyToResellerPrice(ctx, platformVariant, { ownerId, sellPrice, costPrice }) {
        const unchanged = { price: sellPrice, flash: null };

        if (!ownerId || !platformVariant?.codeVariant) return unchanged;
        if (!(await this.isEnabled(ctx))) return unchanged;

        const entries = await this._loadOwnerEntries(ctx, ownerId);
        const entry = entries.get(this._productCacheKey(platformVariant.codeVariant));
        if (!entry) return unchanged;

        const { item, campaign } = entry;
        if (this._remaining(item) <= 0) return unchanged;

        const role = await roleService.getUserRole(ownerId);
        if (!this._appliesToRole(campaign, role)) return unchanged;

        const unitPrice = Math.max(this.applyDiscount(item, sellPrice), Number(costPrice) || 0);
        if (unitPrice >= sellPrice) return unchanged;

        const savings = sellPrice - unitPrice;

        return {
            price: unitPrice,
            flash: {
                itemId: String(item._id),
                campaignId: String(campaign._id),
                unitPrice,
                originalPrice: sellPrice,
                savings,
                savingsPercentage: sellPrice > 0 ? Math.round((savings / sellPrice) * 100) : 0,
                endsAt: campaign.ends_at,
                remaining: this._remaining(item),
                quota: item.quota,
                maxQtyPerUser: item.max_qty_per_user ?? null,
                discountType: item.discount_type,
                discountValue: item.discount_value,
            },
        };
    }

    /**
     * Whether this owner currently has at least one eligible, in-stock flash
     * item — powers the product-list button gate. Negative answers are
     * cached briefly (see module-level cache); positive answers never are.
     *
     * @param {Object} ctx - WaCtx
     * @returns {Promise<boolean>}
     */
    async hasEligibleItems(ctx) {
        if (!(await this.isEnabled(ctx))) return false;

        const ownerId = this._extractOwnerId(ctx);
        const cacheKey = ownerId || '__platform__';
        const cached = _hasItemsNegativeCache.get(cacheKey);
        if (cached && cached.expiresAt > Date.now()) return false;

        const entries = await this._loadOwnerEntries(ctx, ownerId);
        const hasAny = entries.size > 0 && Array.from(entries.values()).some((entry) => this._remaining(entry.item) > 0);

        if (!hasAny) {
            _hasItemsNegativeCache.set(cacheKey, { expiresAt: Date.now() + HAS_ITEMS_NEGATIVE_CACHE_TTL_MS });
        }

        return hasAny;
    }

    /**
     * List all eligible flash items for this owner/role, joined to their
     * variant document, for the browse screen. Products only — a flash item
     * targeting a subscription plan is skipped entirely (the bot sells no
     * plans).
     *
     * @param {Object} ctx
     * @param {Object} opts
     * @param {string|null} opts.ownerId
     * @param {string} [opts.role]
     * @returns {Promise<Array<Object>>} [{ item, campaign, flash }]
     */
    async listEligibleItems(ctx, { ownerId = null } = {}) {
        if (!(await this.isEnabled(ctx))) return [];

        const entries = await this._loadOwnerEntries(ctx, ownerId);
        const role = await roleService.getUserRole(ownerId);
        const results = [];

        for (const entry of entries.values()) {
            const { item, campaign } = entry;
            if (this._remaining(item) <= 0) continue;
            if (!this._appliesToRole(campaign, role)) continue;
            results.push(entry);
        }

        return results;
    }

    /**
     * Pure discount math — mirrors FlashSaleResolver::applyDiscount exactly.
     * Uses Math.trunc (not Math.round, not Math.floor) to match PHP's
     * `(int)` cast, including for negative intermediate values.
     *
     * @param {Object} item - { discount_type, discount_value, price_floor }
     * @param {number} basePrice
     * @returns {number}
     */
    applyDiscount(item, basePrice) {
        let discounted;

        if (item.discount_type === PriceType.FIXED) {
            discounted = basePrice - item.discount_value;
        } else if (item.discount_type === PriceType.PERCENTAGE) {
            discounted = basePrice - Math.trunc((basePrice * item.discount_value) / 100);
        } else {
            discounted = basePrice;
        }

        discounted = Math.max(0, discounted);

        if (item.price_floor !== null && item.price_floor !== undefined) {
            discounted = Math.max(discounted, item.price_floor);
        }

        return discounted;
    }

    /**
     * Port of Laravel's ClaimFlashSaleQuotasForItemsAction::checkPerUserLimit.
     * Advisory, not atomic — a TOCTOU check like Laravel's, not a hard
     * guarantee (quota's atomic $expr claim is the only hard guarantee).
     *
     * Per-channel only: bot orders and web orders are counted separately
     * (the bot's order_transaction_id is stored as a string, Laravel's as an
     * ObjectId, so the two sides can never be joined into one count without
     * a type-normalization migration — out of scope for this feature).
     *
     * @param {Object} flashData - resolveForVariant's return shape (needs itemId, maxQtyPerUser)
     * @param {number|string} userId - WhatsApp user id as stored in transaction.user_id
     * @param {number} qty - quantity about to be purchased
     * @param {Object} [opts]
     * @param {string|null} [opts.ownerId] - bot owner scope (null in SINGLE mode)
     * @returns {Promise<{exceeded: true, already: number, max: number}|null>} null when within limit or unlimited
     */
    async checkPerUserLimit(flashData, userId, qty, { ownerId = null } = {}) {
        if (!flashData || flashData.maxQtyPerUser == null) return null;

        // Count paid orders plus still-live pending ones. Cancelled/expired
        // orders already released their quota, so they must not count against
        // the buyer. Scoped to the bot owner so tenants never share a count.
        const now = new Date();
        const orders = await TransactionModel.find({
            user_id: String(userId),
            ownerId: ownerId || null,
            isCanceled: false,
            $or: [
                { isSuccess: true },
                { expires_at: { $gt: now } },
            ],
        }).select('_id').lean();

        let already = 0;

        if (orders.length > 0) {
            const orderIds = orders.map((o) => String(o._id));
            const agg = await OrderTransactionItemModel.aggregate([
                { $match: { flash_sale_item_id: flashData.itemId, order_transaction_id: { $in: orderIds } } },
                { $group: { _id: null, total: { $sum: '$quantity' } } },
            ]);
            already = agg[0]?.total || 0;
        }

        if (already + qty > flashData.maxQtyPerUser) {
            return { exceeded: true, already, max: flashData.maxQtyPerUser };
        }

        return null;
    }

    /**
     * @param {Object} campaign
     * @param {string} role
     * @returns {boolean}
     * @private
     */
    _appliesToRole(campaign, role) {
        const roles = campaign.applies_to_roles;
        if (!roles || roles.length === 0) return true;
        return roles.includes(role);
    }

    /**
     * @param {Object} item
     * @returns {number}
     * @private
     */
    _remaining(item) {
        return Math.max(0, (item.quota || 0) - (item.claimed_count || 0));
    }

    /**
     * @param {Object|null} ctx
     * @returns {string|null}
     * @private
     */
    _extractOwnerId(ctx) {
        return ctx?.repositoryContext?.ownerId ?? null;
    }

    /**
     * Find the eligible flash entry for a variant, or null. Owner scoping
     * mirrors Laravel's `FlashSaleResolver::findEntry` — the cache bucket is
     * keyed by the VARIANT's own ownerId, not the buyer/caller's, so a
     * platform variant only ever resolves platform campaigns and an owner's
     * own variant only ever resolves that same owner's own campaigns.
     *
     * @param {Object|null} ctx
     * @param {Object} variant
     * @returns {Promise<{item: Object, campaign: Object}|null>}
     * @private
     */
    async _findEntry(ctx, variant) {
        const variantOwnerId = variant.ownerId || null;
        const entries = await this._loadOwnerEntries(ctx, variantOwnerId);
        const key = this._productCacheKey(variant.codeVariant);
        return entries.get(key) || null;
    }

    /**
     * @param {string} codeVariant
     * @returns {string}
     * @private
     */
    _productCacheKey(codeVariant) {
        // Lowercase is mandatory: the bot normalizes codeVariant to lowercase
        // (ProductVariantRepository's caseInsensitiveFields), while Laravel's
        // Filament flash-sale item form stores it verbatim.
        return `product:${String(codeVariant).toLowerCase()}`;
    }

    /**
     * Load + memoize running campaigns/items for one owner scope. Memoized
     * per-ctx (via ctx.state), not with a TTL — this deliberately mirrors
     * Laravel's FlashSaleResolver, which is a *scoped* (per-request)
     * container binding specifically because quota counts must be live. A
     * product list rendering N variants for the same owner then costs 2
     * queries total, not 2N, without ever risking a stale claimed_count.
     *
     * @param {Object|null} ctx
     * @param {string|null} ownerId
     * @returns {Promise<Map<string, {item: Object, campaign: Object}>>}
     * @private
     */
    async _loadOwnerEntries(ctx, ownerId) {
        const memoKey = ownerId || '__platform__';
        const memo = ctx && ctx.state ? (ctx.state.__flashEntries || (ctx.state.__flashEntries = new Map())) : null;

        if (memo && memo.has(memoKey)) {
            return memo.get(memoKey);
        }

        const campaigns = await flashSaleRepository.findRunningCampaigns(ownerId);
        const entries = new Map();

        if (campaigns.length > 0) {
            const campaignsById = new Map(campaigns.map((c) => [String(c._id), c]));
            const items = await flashSaleRepository.findActiveItemsForCampaigns(ownerId, Array.from(campaignsById.keys()));

            for (const item of items) {
                const targetType = item.target_type || PRODUCT_TARGET_TYPE; // legacy null = product
                if (targetType === SUBSCRIPTION_TARGET_TYPE) continue; // bot sells no plans
                if (!item.codeVariant) continue;

                const campaign = campaignsById.get(String(item.flash_sale_id));
                if (!campaign) continue;

                entries.set(this._productCacheKey(item.codeVariant), { item, campaign });
            }
        }

        if (memo) memo.set(memoKey, entries);

        return entries;
    }
}

module.exports = new FlashSaleService();
