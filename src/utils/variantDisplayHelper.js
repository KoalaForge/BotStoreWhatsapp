const productVariantRepository = require('../repositories/ProductVariantRepository');
const stockRepository = require('../repositories/StockRepository');
const resellerService = require('../services/resellerService');
const flashSaleService = require('../services/flashSaleService');

/**
 * Build variant items list for product display.
 * Handles both reseller and normal products, returning a unified
 * array of { name, price, stock, code } objects.
 *
 * @param {Object} ctx - Telegraf context (must have pricingService and repositoryContext)
 * @param {Object} product - Product document (with .code and optional .reseller_source_code)
 * @param {string|null} ownerId - Owner ID for role-based pricing
 * @returns {Promise<Array<{name: string, price: number, stock: number, code: string}>>}
 */
async function buildVariantItems(ctx, product, ownerId) {
    const variantItems = [];

    if (resellerService.isResellerProduct(product)) {
        const displayList = await resellerService.buildVariantDisplayList(ctx, product, ownerId, ctx.pricingService);
        for (const item of displayList) {
            const tierHint = item.tiers && item.tiers.length > 0 ? item.tiers[0] : null;
            variantItems.push({
                tiers: item.tiers && item.tiers.length > 0 ? item.tiers : null,
                name: item.displayName,
                price: item.sellPrice,
                originalPrice: item.originalPrice ?? null,
                stock: item.platformStockCount,
                code: item.platformVariantCode,
                description: item.platformVariant?.descriptionVariant || product.description || null,
                tierHint
            });
        }
    } else {
        const variants = await productVariantRepository.findActiveVariantsByProduct(ctx, product.code);
        const codeVariants = variants.map(v => v.codeVariant);
        const [stockMap, prices, allTiers, flashes] = await Promise.all([
            stockRepository.countStockBatch(ctx, codeVariants),
            Promise.all(variants.map(v => ctx.pricingService.calculatePrice(v, ownerId))),
            Promise.all(variants.map(async (v) => {
                const displayTiers = ctx.pricingService.getDisplayTiers(v);
                if (displayTiers.length === 0) return null;
                return Promise.all(displayTiers.map(async (t) => {
                    const minQty = parseInt(t.min_qty, 10);
                    const tierUnitPrice = await ctx.pricingService.calculatePriceForQty(v, ownerId, minQty);
                    return { minQty, tierUnitPrice };
                }));
            })),
            // Cheap when flash sale is off or has no campaign: entries are memoized
            // per request and the role lookup only runs for a matching variant.
            Promise.all(variants.map(v => flashSaleService.resolveForVariant(ctx, v, { ownerId })))
        ]);
        for (let i = 0; i < variants.length; i++) {
            const data = variants[i];
            // Same rule as the order screen: flash applies only when it beats the normal price
            const flash = flashes[i] && flashes[i].unitPrice < prices[i] ? flashes[i] : null;
            variantItems.push({
                name: data.name,
                price: flash ? flash.unitPrice : prices[i],
                originalPrice: flash ? prices[i] : null,
                stock: stockMap.get(data.codeVariant) || 0,
                code: data.codeVariant,
                description: data.descriptionVariant || product.description || null,
                tiers: allTiers[i],
                tierHint: allTiers[i] ? allTiers[i][0] : null
            });
        }
    }

    return variantItems;
}

/**
 * Add a button to an inline keyboard array (max 2 buttons per row).
 *
 * @param {Array<Array<Object>>} inlineKeyboard - The keyboard rows array (mutated in place)
 * @param {string} text - Button display text
 * @param {string} callbackData - Callback data string
 * @returns {Array<Array<Object>>} The same keyboard array (for chaining)
 */
function addButton(inlineKeyboard, text, callbackData) {
    const newButton = { text, callback_data: callbackData };
    if (inlineKeyboard.length === 0 || inlineKeyboard[inlineKeyboard.length - 1].length >= 2) {
        inlineKeyboard.push([newButton]);
    } else {
        inlineKeyboard[inlineKeyboard.length - 1].push(newButton);
    }
    return inlineKeyboard;
}

module.exports = { buildVariantItems, addButton };
