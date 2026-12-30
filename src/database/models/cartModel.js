const mongoose = require('mongoose');
const { Schema } = mongoose;

/**
 * A buyer's cart on one bot. It holds choices only: prices and stock are read
 * when it is shown, and nothing is reserved. Dropped a day after its last change.
 */
const cartSchema = new Schema({
    botId: { type: String, default: null },
    userId: { type: String, required: true },
    items: [{
        _id: false,
        codeVariant: { type: String, required: true },
        productCode: { type: String, required: true },
        quantity: { type: Number, required: true, min: 1 }
    }]
}, {
    timestamps: true,
    collection: 'bot_carts'
});

cartSchema.index({ botId: 1, userId: 1 }, { unique: true });
cartSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

module.exports = mongoose.model('BotCart', cartSchema);
