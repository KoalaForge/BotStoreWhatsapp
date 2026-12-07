const productRepository = require("../repositories/ProductRepository");
const moment = require("moment-timezone");
const clc = require('cli-color');
const { getStockTerjualBatch } = require("../utils/stockUtils");
const { buildVariantItems } = require("../utils/variantDisplayHelper");
const { formatCurrency } = require("../utils/waFormatter");
const screenState = require('../state/screenState');
const { resolveFromCtx, sendWithBanner } = require('../utils/bannerResolver');
const variantAccessGuard = require('../services/variantAccessGuard');
const messageFormatter = require('../utils/waMessageFormatter');
const { flashPriceLabel } = require('../utils/flashPriceLabel');
const settingsService = require('../services/settingsService');
const { buildVariantMenu } = require('../utils/choiceScreens');
const { renderTierLines, itemTiers } = require('../utils/tierLadder');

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
 * Extract product selector from callback data or message text.
 * Returns { kind: 'code'|'index', value } or null.
 *   - Callback `prod:<code>` → fetch by exact product code (preferred).
 *   - Numeric text → fall back to position-based lookup.
 */
function extractProductSelector(ctx) {
    if (ctx.callbackData) {
        const codeMatch = ctx.callbackData.match(/^prod:(.+)$/);
        if (codeMatch) return { kind: 'code', value: codeMatch[1] };
        const legacy = ctx.callbackData.match(/^product_(\d+)$/);
        if (legacy) return { kind: 'index', value: legacy[1] };
    }
    if (ctx.message && /^\d+$/.test(ctx.message.trim())) {
        return { kind: 'index', value: ctx.message.trim() };
    }
    return null;
}

async function handleProductList(ctx) {
    try {
        const selector = extractProductSelector(ctx);
        if (!selector) return;

        let getProduct;
        if (selector.kind === 'code') {
            getProduct = await productRepository.findByCode(ctx, selector.value);
        } else {
            const products = await productRepository.findActiveProducts(ctx, {
                sort: { name: 1 },
                skip: parseInt(selector.value, 10) - 1,
                limit: 1
            });
            getProduct = products[0];
        }
        if (!getProduct) return;

        // Product-scope access guard: block opening the product's variant list
        // entirely when the buyer is product-banned or the product requires whitelist.
        const accessGuard = await variantAccessGuard.checkEntry(ctx, ctx.from, null, getProduct.code, {
            productName: getProduct.name,
            productRequiresWhitelist: getProduct.requiresWhitelist === true
        });
        if (!accessGuard.allowed) {
            return ctx.reply(accessGuard.message);
        }

        const ownerId = ctx.repositoryContext?.ownerId;

        const [variantItems, settings] = await Promise.all([
            buildVariantItems(ctx, getProduct, ownerId),
            settingsService.getSettings(ctx)
        ]);

        if (variantItems.length === 0) {
            return ctx.reply('*Variasi belum tersedia untuk produk ini.*\n\nKetik `list` untuk kembali ke daftar produk.');
        }

        const variantCodes = variantItems.map(item => item.code);
        const [soldMap, banner, ratingSummaries] = await Promise.all([
            getStockTerjualBatch(ctx, variantCodes),
            resolveFromCtx(ctx),
            settings?.ratingEnabled === false
                ? Promise.resolve(null)
                : getRatingSummaries({
                    ownerId,
                    botId: ctx.repositoryContext?.botId ?? ctx.state?.botId ?? null,
                    productCodes: [getProduct.code],
                    variants: variantCodes.map(variantCode => ({ productCode: getProduct.code, variantCode }))
                })
        ]);
        const totalSoldStock = variantItems.reduce((sum, item) => sum + (soldMap.get(item.code) || 0), 0);
        const summaries = ratingSummaries?.summaries ?? ratingSummaries;
        const ratingLine = messageFormatter.formatRatingSummary(
            getMapValue(summaries?.products, getProduct.code)
        );

        // Build message text with WhatsApp markdown
        let text = "";
        text += `*${getProduct.name}*\n`;
        if (getProduct.description) {
            text += `_"${getProduct.description}"_\n`;
        }
        if (ratingLine) text += `${ratingLine}\n`;
        text += `\nTerjual ${totalSoldStock} pcs\n`;
        text += `\n> Diperbarui pada ${moment().format('HH:mm:ss')} WIB\n`;

        // Numbered detail list kept inside body — backward compat for clients
        // that don't render nativeFlow lists, plus context for the picker rows.
        text += '\n';
        variantItems.forEach((item, i) => {
            text += `*${i + 1}.* ${item.name} · ${flashPriceLabel(item, formatCurrency)} · ${item.stock} stok\n`;
            text += renderTierLines(itemTiers(item));
        });

        const userId = ctx.from;
        screenState.setScreen(userId, 'VARIANT_SELECT', {
            variantItems,
            productCode: getProduct.code
        });

        const textMessage = `${text}\n_Ketik nomor variasi untuk memilih._\n_Ketik *0* atau *kembali* untuk kembali._`;
        const sendText = () => sendWithBanner(ctx, textMessage, banner);

        if (await ctx.canUseInteractive?.()) {
            // Button mode: header + rating only; the variants are the list rows.
            let intro = `*${getProduct.name}*\n`;
            if (getProduct.description) intro += `_"${getProduct.description}"_\n`;
            if (ratingLine) intro += `${ratingLine}\n`;
            intro += `\nTerjual ${totalSoldStock} pcs\n\n_Pilih varian lewat tombol di bawah._`;
            await ctx.replyWithList(intro, 'Pilih Varian', buildVariantMenu(variantItems).sections, {
                onFallback: sendText
            });
            return;
        }

        await sendText();
    } catch (err) {
        console.log(err);
        ctx.reply("*Terjadi kesalahan, silakan coba lagi.*");
        console.log(clc.red.bold("[ INFO ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Something error in handleProductList: ${err.message}`));
    }
}

module.exports = handleProductList;
