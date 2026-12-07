const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Flash sale item — shared collection with Laravel (koalabotbe).
 *
 * Laravel owns the schema and all lifecycle writes (create/edit/delete of
 * items, and the `is_active`/`quota` fields). The bot's ONLY writes are
 * atomic `$inc` on `claimed_count` / `sold_count` via FlashSaleRepository's
 * quota claim/release/markSold methods — never a full document save.
 *
 * `strict: true` (default) is intentional here, unlike `flashSaleModels.js`
 * — the bot writes to this collection, so an unrecognized field name should
 * be dropped loudly during development rather than silently persisted.
 *
 * Indexes (`flash_sale_items_owner_variant_active_index`,
 * `flash_sale_items_flash_sale_id_index`) are owned by Laravel's migration
 * (`2026_09_18_000001_create_flash_sale_collections.php`) — do not redeclare
 * them here.
 */
const flashSaleItemSchema = new Schema(
    {
        flash_sale_id: { type: String, required: true },
        ownerId: { type: String, default: null },
        target_type: { type: String, default: null }, // 'product' | 'subscription_plan' | null (legacy = product)
        code: { type: String, default: null },
        codeVariant: { type: String, default: null },
        plan_id: { type: String, default: null },
        duration_months: { type: Number, default: null },
        discount_type: { type: String, required: true }, // 'fixed' | 'percentage'
        discount_value: { type: Number, required: true },
        price_floor: { type: Number, default: null },
        quota: { type: Number, required: true },
        claimed_count: { type: Number, default: 0 },
        sold_count: { type: Number, default: 0 },
        max_qty_per_user: { type: Number, default: null },
        is_active: { type: Boolean, default: true },
    },
    {
        collection: 'flash_sale_items',
        timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' },
        autoIndex: false,
    }
);

// Slots left to claim. Mirrors Laravel's computed `getRemainingAttribute()` —
// never persisted, never negative even if claimed_count overshot quota.
flashSaleItemSchema.virtual('remaining').get(function remaining() {
    return Math.max(0, (this.quota || 0) - (this.claimed_count || 0));
});

flashSaleItemSchema.set('toJSON', { virtuals: true });
flashSaleItemSchema.set('toObject', { virtuals: true });

module.exports = mongoose.model('FlashSaleItem', flashSaleItemSchema, 'flash_sale_items');
