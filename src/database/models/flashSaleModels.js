const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * Flash sale campaign — shared collection with Laravel (koalabotbe).
 *
 * Laravel owns this collection. The bot reads only — campaigns are created
 * and edited exclusively from the web dashboard (admin or reseller panel).
 *
 * `strict: false` — Laravel's schema is wider (headline, subheadline, slug,
 * applies_to_roles, and future fields). Tolerate unknown fields on read.
 *
 * Indexes (`flash_sales_owner_active_window_index`,
 * `flash_sales_owner_slug_unique`) are owned by Laravel's migration
 * (`2026_09_18_000001_create_flash_sale_collections.php`) — do not redeclare
 * them here.
 */
const flashSaleSchema = new Schema(
    {
        ownerId: { type: String, default: null },
        name: { type: String },
        slug: { type: String },
        headline: { type: String, default: null },
        subheadline: { type: String, default: null },
        starts_at: { type: Date },
        ends_at: { type: Date },
        is_active: { type: Boolean, default: false },
        applies_to_roles: { type: [String], default: null },
    },
    {
        collection: 'flash_sales',
        strict: false,
        timestamps: { createdAt: 'createdAt', updatedAt: 'updatedAt' },
        autoIndex: false,
    }
);

module.exports = mongoose.model('FlashSale', flashSaleSchema, 'flash_sales');
