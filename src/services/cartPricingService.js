const productVariantRepository = require('../repositories/ProductVariantRepository');
const productRepository = require('../repositories/ProductRepository');
const stockRepository = require('../repositories/StockRepository');
const resellerService = require('./resellerService');

/** Name, price and stock of one line as the buyer would get it now, or null. */
async function resolveLine(ctx, { codeVariant, quantity }) {
    const ownerId = ctx.repositoryContext?.ownerId;
    const own = await productVariantRepository.findByCodeVariant(ctx, codeVariant);

    if (own) {
        if (own.isActive === false) return null;
        const [product, stock, { price, flash }] = await Promise.all([
            productRepository.findByCode(ctx, own.code),
            stockRepository.countStock(ctx, codeVariant),
            ctx.pricingService.calculatePriceWithFlash(ctx, own, ownerId, quantity)
        ]);
        return {
            productName: product?.name || own.code, variantName: own.name, price, stock,
            flash: flash || null, isReseller: false, variant: own, product: product || { code: own.code, name: own.code }
        };
    }

    const resold = await resellerService.resolveVariantFromCallback(ctx, codeVariant);
    if (!resold) return null;

    const { platformVariant, config, resellerProduct } = resold;
    const [{ effectivePrice, markupPerUnit, flashSale }, stock] = await Promise.all([
        resellerService.resolveResellerUnitPrice(ctx, platformVariant, config, ownerId, quantity),
        stockRepository.countPlatformStock(codeVariant)
    ]);
    return {
        productName: resellerProduct.name, variantName: config.custom_name || platformVariant.name,
        price: effectivePrice, cost: effectivePrice - markupPerUnit, stock,
        flash: flashSale || null, isReseller: true, variant: platformVariant, product: resellerProduct
    };
}

/**
 * Unavailable lines are kept so the buyer can see and remove them, but add
 * nothing to the total.
 */
async function priceCart(ctx, items) {
    const lines = await Promise.all(items.map(async ({ codeVariant, quantity }) => {
        const found = await resolveLine(ctx, { codeVariant, quantity });
        if (!found) {
            return { codeVariant, productName: '', variantName: codeVariant, quantity, price: 0, stock: 0, available: false };
        }
        return { codeVariant, ...found, quantity, available: found.stock >= quantity };
    }));
    const total = lines.reduce((sum, line) => sum + (line.available ? line.price * line.quantity : 0), 0);

    return { lines, total };
}

module.exports = { priceCart, resolveLine };
