const Cart = require('../database/models/cartModel');

// More lines than this make the confirmation and delivery messages unreadable
const MAX_LINES = 10;

const owner = ctx => ({ botId: ctx.state?.botId || null, userId: String(ctx.from) });

async function items(ctx) {
    const cart = await Cart.findOne(owner(ctx)).lean();
    return cart?.items || [];
}

function save(ctx, lines) {
    return Cart.updateOne(owner(ctx), { $set: { items: lines } }, { upsert: true });
}

/** @returns {Promise<{ok: true}|{ok: false, reason: 'stock'|'full'}>} */
async function add(ctx, { codeVariant, productCode, quantity }, stock) {
    const lines = await items(ctx);
    const existing = lines.find(line => line.codeVariant === codeVariant);
    const total = (existing?.quantity || 0) + quantity;

    if (total > stock) return { ok: false, reason: 'stock' };
    if (!existing && lines.length >= MAX_LINES) return { ok: false, reason: 'full' };

    await save(ctx, existing
        ? lines.map(line => (line === existing ? { ...line, quantity: total } : line))
        : [...lines, { codeVariant, productCode, quantity }]);
    return { ok: true };
}

/** Set the quantity of one line; zero removes it. */
async function set(ctx, codeVariant, quantity, stock) {
    if (quantity > stock) return { ok: false, reason: 'stock' };

    const lines = await items(ctx);
    await save(ctx, lines
        .map(line => (line.codeVariant === codeVariant ? { ...line, quantity } : line))
        .filter(line => line.quantity > 0));
    return { ok: true };
}

function clear(ctx) {
    return Cart.deleteOne(owner(ctx));
}

/** Take paid units out of a cart, keeping anything added since. */
async function subtract(botId, userId, sold) {
    const query = { botId, userId };
    const cart = await Cart.findOne(query).lean();
    if (!cart) return;

    const bought = new Map((sold || []).map(line => [line.productCode, line.quantity]));
    const left = cart.items
        .map(line => ({ ...line, quantity: line.quantity - (bought.get(line.codeVariant) || 0) }))
        .filter(line => line.quantity > 0);
    await Cart.updateOne(query, { $set: { items: left } });
}

module.exports = { items, add, set, clear, subtract, MAX_LINES };
