const productVariantRepository = require("../repositories/ProductVariantRepository");
const { orderLadderTiers } = require('../utils/tierLadder');
const stockRepository = require("../repositories/StockRepository");
const productRepository = require("../repositories/ProductRepository");
const resellerService = require("../services/resellerService");
const resellerState = require("../state/resellerState");
const messageFormatter = require("../utils/waMessageFormatter");
const orderService = require("../services/orderService");
const voucherState = require("../state/voucherState");
const buyerNotesState = require("../state/buyerNotesState");
const { buildOrderMenuText } = require("../utils/orderMenuText");
const settingsService = require("../services/settingsService");
const cryptoAvailabilityService = require('../services/payment/cryptoAvailabilityService');
const screenState = require('../state/screenState');
const moment = require('moment-timezone');
const { sanitizeErrorMessage } = require('../utils/errorSanitizer');
const { resolveBanner } = require('../utils/bannerResolver');
const variantSearchService = require('../services/variantSearchService');
const { formatNotFoundReply } = require('../utils/notFoundReply');
const variantAccessGuard = require('../services/variantAccessGuard');
const { buildSnapshot } = require('../utils/flashSaleCheckout');
const { replyOrderScreen } = require('../utils/orderScreenReply');

async function getRatingSummaries(params) {
    try {
        const ratingApiService = require('../services/ratingApiService');
        return await ratingApiService.getSummaries(params);
    } catch {
        return null;
    }
}

function getMapValue(map, key) {
    const normalizedKey = String(key).toLowerCase();
    return map instanceof Map ? (map.get(key) ?? map.get(normalizedKey)) : (map?.[key] ?? map?.[normalizedKey]);
}

/**
 * Resolve variant context for both normal and reseller products.
 * Returns all data needed to display an order confirmation.
 *
 * @param {Object} ctx - WaCtx context
 * @param {string} variantValue - Variant code from callback data
 * @returns {Promise<Object|null>} - Resolved context or null if not found
 */
async function resolveVariantContext(ctx, variantValue, quantity = 1) {
    const ownerId = ctx.repositoryContext?.ownerId;

    // Step 1: Try own variant (normal flow)
    const ownVariant = await productVariantRepository.findByCodeVariant(ctx, variantValue);

    if (ownVariant) {
        // NORMAL product — parallel fetch: product info + stock count + price (independent)
        await resellerState.clearResellerOrder(ctx.from);
        const [product, stockCount, priceResult] = await Promise.all([
            productRepository.findByCode(ctx, ownVariant.code),
            stockRepository.countStock(ctx, variantValue),
            ctx.pricingService.calculatePriceWithFlash(ctx, ownVariant, ownerId, quantity)
        ]);
        const applicableTier = ctx.pricingService.getApplicableTier(ownVariant, quantity);
        const nextTier = ctx.pricingService.getNextTier(ownVariant, quantity);

        return {
            variant: ownVariant,
            product,
            effectivePrice: priceResult.price,
            flashSale: priceResult.flash,
            stockCount,
            displayVariantName: ownVariant.name,
            isReseller: false,
            markupPerUnit: 0,
            applicableTier,
            nextTier
        };
    }

    // RESELLER detection: variant not in owner scope — try platform
    const result = await resellerService.resolveVariantFromCallback(ctx, variantValue);
    if (!result) {
        return null;
    }

    const variant = result.platformVariant;
    const product = result.resellerProduct;
    const resellerConfig = result.config;

    // Parallel fetch: full reseller unit price (role -> markup -> own flash) + platform stock count
    const [unitPrice, stockCount] = await Promise.all([
        resellerService.resolveResellerUnitPrice(ctx, variant, resellerConfig, ownerId, quantity),
        stockRepository.countPlatformStock(variantValue)
    ]);
    const { effectivePrice, markupPerUnit, applicableTier, flashSale } = unitPrice;
    const nextTier = ctx.pricingService.getNextTier(variant, quantity);
    const displayVariantName = resellerConfig.custom_name || variant.name;

    // Store reseller state for payment handlers (includes markupPerUnit for voucher cap)
    await resellerState.setResellerOrder(ctx.from, {
        platformVariantCode: variantValue,
        resellerProductCode: product.code,
        configId: resellerConfig._id,
        markup_type: resellerConfig.markup_type,
        markup_value: resellerConfig.markup_value,
        displayName: displayVariantName,
        markupPerUnit
    });

    return {
        variant,
        product,
        effectivePrice,
        flashSale,
        stockCount,
        displayVariantName,
        isReseller: true,
        markupPerUnit,
        applicableTier,
        nextTier
    };
}

/**
 * Prepare order context: resolve variant, build order message, set all state.
 * Returns the prepared data or null if failed (sends error reply).
 * Does NOT send the order confirmation message.
 */
async function prepareOrder(ctx, quantity = 1) {
    const variantValue = ctx.match[1];

    const orderQuantity = Math.max(1, parseInt(quantity, 10) || 1);

    const variantContext = await resolveVariantContext(ctx, variantValue, orderQuantity);
    if (!variantContext) {
        const suggestions = await variantSearchService.findSimilar(ctx, variantValue, 5);
        await ctx.reply(formatNotFoundReply(suggestions));
        return null;
    }

    const { variant, product, effectivePrice, flashSale, stockCount, displayVariantName, isReseller, markupPerUnit, applicableTier, nextTier } = variantContext;

    if (!product) {
        const suggestions = await variantSearchService.findSimilar(ctx, variantValue, 5);
        await ctx.reply(formatNotFoundReply(suggestions));
        return null;
    }

    if (stockCount === 0) {
        await ctx.reply('Stok habis, tidak bisa melanjutkan.');
        return null;
    }

    if (orderQuantity > stockCount) {
        await ctx.reply(`Stok tidak cukup. Tersedia: ${stockCount} pcs, diminta: ${orderQuantity} pcs.`);
        return null;
    }
    const userId = ctx.from;

    // Per-variant access guard (ban + whitelist; both default off)
    const accessGuard = await variantAccessGuard.checkEntry(ctx, userId, variant.codeVariant, product.code, {
        productName: product.name,
        variantName: displayVariantName,
        productRequiresWhitelist: product.requiresWhitelist === true,
        variantRequiresWhitelist: variant.requiresWhitelist === true
    });
    if (!accessGuard.allowed) {
        await ctx.reply(accessGuard.message);
        return null;
    }

    const subtotal = orderQuantity * effectivePrice;
    const resellerContext = isReseller ? { markupPerUnit, quantity: orderQuantity } : null;

    const ratingKey = `${product.code}|${variant.codeVariant}`;
    const settings = await settingsService.getSettings(ctx);
    const [voucherDetails, buyerNotes, ratingSummaries] = await Promise.all([
        orderService.getVoucherDetails(userId, subtotal, resellerContext),
        buyerNotesState.getAppliedNotes(userId),
        settings?.ratingEnabled === false
            ? Promise.resolve(null)
            : getRatingSummaries({
                ownerId: ctx.repositoryContext?.ownerId,
                botId: ctx.repositoryContext?.botId ?? ctx.state?.botId ?? null,
                productCodes: [product.code],
                variants: [{ productCode: product.code, variantCode: variant.codeVariant }]
            })
    ]);
    const { voucherCode, voucherDiscount, isCapped, totalPrice } = voucherDetails;
    const saldoEnabled = settings?.saldoEnabled !== false;
    const cartEnabled = settings?.cartEnabled === true && !ctx.isGroup;
    const cryptoEnabled = await cryptoAvailabilityService.isEnabledForOwner(ctx.repositoryContext?.ownerId);

    const tierHint = (applicableTier || nextTier)
        ? { applicableTier, nextTier, allTiers: orderLadderTiers(ctx, variant, isReseller) }
        : null;

    const data = messageFormatter.formatOrderConfirmation({
        productName: product.name,
        variantName: displayVariantName,
        price: effectivePrice,
        stockAvailable: stockCount,
        orderQuantity,
        totalPrice,
        voucherCode,
        voucherDiscount,
        subtotal,
        isDiscountCapped: isCapped,
        buyerNotes,
        tierHint,
        flashSale,
        ratingSummary: getMapValue(
            (ratingSummaries?.summaries ?? ratingSummaries)?.variants,
            ratingKey
        )
    });

    const { menuText, actionMap } = buildOrderMenuText({
        saldoEnabled,
        voucherCode,
        buyerNotes,
        cartEnabled,
        cryptoEnabled
    });

    await voucherState.updateUserVoucherState(userId, {
        variantCode: variantValue,
        orderAmount: subtotal,
        forCart: false
    });

    screenState.setScreen(userId, 'ORDER_CONFIRM', {
        variantCode: variantValue,
        productCode: product.code,
        orderQuantity,
        actionMap,
        orderMessage: data,
        // What the buyer was shown: payment handlers refuse to charge more than
        // this flash price if the campaign ends before the buyer confirms.
        ...buildSnapshot(effectivePrice, flashSale),
        // Carry group-origin metadata through the multi-step confirm flow so
        // confirmPayBalance can ack the origin group after delivery. screenState
        // merges on setScreen, so subsequent screen transitions preserve these.
        ...(ctx.originGroupJid ? {
            originGroupJid: ctx.originGroupJid,
            originSenderJid: ctx.jid,
            originMessageId: ctx.rawMessage?.key?.id || null
        } : {})
    });

    // Set session for payment handlers
    if (!ctx.session) ctx.session = {};
    ctx.session.lastOrderMessage = data;

    const banner = resolveBanner(settings);

    return {
        data, menuText, variantCode: variantValue, productCode: product.code, banner,
        saldoEnabled, voucherCode, buyerNotes, cartEnabled, cryptoEnabled
    };
}

async function showPesanan(ctx, quantity) {
    try {
        const result = await prepareOrder(ctx, quantity);
        if (!result) return;
        return replyOrderScreen(ctx, result);
    } catch (err) {
        console.error(`[ ERROR ] [${moment().format('YYYY-MM-DD HH:mm:ss')}]:`, {
            userId: ctx.from,
            error: err.message,
            stack: err.stack,
        });
        ctx.reply(`*Terjadi kesalahan:* ${sanitizeErrorMessage(err)}\n_Silakan coba lagi atau hubungi admin jika masalah berlanjut._`);
    }
}

/**
 * Lightweight stock preview — resolve variant existence + stock count without
 * any state mutation (no reseller state writes, no pricing calls). Intended as
 * a group-side pre-flight so `.buy` / `.buynow` can surface "stok habis" in
 * the group itself before redirecting the user to DM.
 *
 * @returns {Promise<{ found: boolean, stockCount: number, productName: string|null }>}
 */
async function previewStock(ctx, variantValue) {
    const ownVariant = await productVariantRepository.findByCodeVariant(ctx, variantValue);
    if (ownVariant) {
        const [product, stockCount] = await Promise.all([
            productRepository.findByCode(ctx, ownVariant.code),
            stockRepository.countStock(ctx, variantValue)
        ]);
        if (!product) {
            const suggestions = await variantSearchService.findSimilar(ctx, variantValue, 5);
            return { found: false, stockCount: 0, productName: null, suggestions };
        }
        return { found: true, stockCount, productName: product.name, suggestions: [] };
    }

    const result = await resellerService.resolveVariantFromCallback(ctx, variantValue);
    if (!result) {
        const suggestions = await variantSearchService.findSimilar(ctx, variantValue, 5);
        return { found: false, stockCount: 0, productName: null, suggestions };
    }

    const stockCount = await stockRepository.countPlatformStock(variantValue);
    return { found: true, stockCount, productName: result.resellerProduct.name, suggestions: [] };
}

module.exports = showPesanan;
module.exports.prepareOrder = prepareOrder;
module.exports.previewStock = previewStock;
module.exports.resolveVariantContext = resolveVariantContext;
