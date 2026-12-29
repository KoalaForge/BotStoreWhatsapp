const clc = require('cli-color');
const moment = require('moment-timezone');
const productRepository = require('../../repositories/ProductRepository');
const botUserRepository = require('../../repositories/BotUserRepository');
const botUserBalanceRepository = require('../../repositories/BotUserBalanceRepository');
const stockRepository = require('../../repositories/StockRepository');
const settingsService = require('../../services/settingsService');
const flashSaleService = require('../../services/flashSaleService');
const groupSettingsService = require('../../services/groupSettingsService');
const { formatMoney } = require('../../database/models/money');
const screenState = require('../../state/screenState');
const groupListCache = require('../../state/groupListCache');
const { resolveBanner, sendWithBanner } = require('../../utils/bannerResolver');
const { buildCSInline } = require('./cs');
const { buildVariantItems } = require('../../utils/variantDisplayHelper');
const { buildMainMenu } = require('../../utils/choiceScreens');
const voucherService = require('../../services/voucherService');
const { isLaporanEnabled } = require('../../utils/featureFlags');
const { getStockTerjualBatch } = require('../../utils/stockUtils');
const { buildGreeting } = require('../../utils/greetingHelper');
const { getCompanyName } = require('../../utils/getCompanyName');
const { humanizeRelativeID } = require('../../utils/relativeTime');
const ratingApiService = require('../../services/ratingApiService');
const messageFormatter = require('../../utils/waMessageFormatter');
const {
    renderWelcomeHeader,
    renderPanduanBlock,
    renderPintasanBlock,
    renderVariantCard,
    renderCompactList
} = require('../../utils/menuFormatter');

function getMapValue(map, key) {
    const normalizedKey = String(key).toLowerCase();
    return map instanceof Map ? (map.get(key) ?? map.get(normalizedKey)) : (map?.[key] ?? map?.[normalizedKey]);
}

async function getRatingSummaries(ctx, setting, ownerId, products, variantsByProduct) {
    if (setting?.ratingEnabled === false) return null;

    const variants = products.flatMap((product, index) =>
        (variantsByProduct[index] || []).map(variant => ({
            productCode: product.code,
            variantCode: variant.code
        }))
    );
    return ratingApiService.getSummaries({
        ownerId,
        botId: ctx.repositoryContext?.botId ?? ctx.state?.botId ?? null,
        productCodes: products.map(product => product.code),
        variants
    });
}

const listProduct = async (ctx) => {
    try {
        const jid = ctx.from;
        const displayName = ctx.fromUser?.first_name || jid;
        const ownerId = ctx.repositoryContext?.ownerId;

        const [setting, userBalance, allProducts] = await Promise.all([
            settingsService.getSettings(ctx),
            botUserBalanceRepository.findByUserId(ctx, jid),
            productRepository.findActiveProducts(ctx, { sort: { name: 1 } })
        ]);

        botUserRepository.upsertWhatsappUser(ctx, jid, displayName).catch(() => {});

        if (!userBalance) {
            await botUserBalanceRepository.create(ctx, {
                userId: jid,
                balance: 0,
                totalTopUp: 0,
                totalSpent: 0
            }).catch(() => {});
        }

        const balance = userBalance?.balance || 0;

        if (allProducts.length === 0) {
            await ctx.reply('*Belum ada produk tersedia*');
            return;
        }

        const compactMode = ctx.isGroup
            && ctx.command === 'list'
            && await groupSettingsService.isCompactListEnabled(ctx, ctx.chat);

        if (compactMode) {
            const variantsByProductCompact = await Promise.all(
                allProducts.map(p => buildVariantItems(ctx, p, ownerId))
            );
            const ratingSummaries = await getRatingSummaries(
                ctx,
                setting,
                ownerId,
                allProducts,
                variantsByProductCompact
            );
            const summaries = ratingSummaries?.summaries ?? ratingSummaries;

            const readyProducts = [];
            const habisProducts = [];
            for (let i = 0; i < allProducts.length; i++) {
                const variants = variantsByProductCompact[i] || [];
                if (variants.length === 0) continue;
                const hasReady = variants.some(v => (v.stock || 0) > 0);
                const entry = {
                    product: {
                        name: allProducts[i].name,
                        variants: variants.map(variant => ({
                            ...variant,
                            ratingText: messageFormatter.formatRatingSummary(
                                getMapValue(summaries?.variants, `${allProducts[i].code}|${variant.code}`)
                            )
                        }))
                    },
                    map: { code: allProducts[i].code, name: allProducts[i].name }
                };
                if (hasReady) readyProducts.push(entry);
                else habisProducts.push(entry);
            }

            const ordered = [...readyProducts, ...habisProducts];
            const productsWithVariants = ordered.map(e => e.product);
            const productMap = ordered.map(e => e.map);

            const msgKey = ctx.rawMessage?.key || {};
            const senderJid = msgKey.participant || ctx.jid;
            const mentionPhone = String(senderJid).split('@')[0].split(':')[0];

            const compactText = renderCompactList(productsWithVariants, { mentionPhone });
            const sentMsg = await ctx.reply(compactText, { mentions: [senderJid] });

            screenState.setScreen(jid, 'PRODUCT_LIST', {});
            if (sentMsg?.key?.id && productMap.length > 0) {
                groupListCache.set(ctx.from, {
                    stanzaId: sentMsg.key.id,
                    groupJid: ctx.chat,
                    productMap
                });
            }
            return;
        }

        const [companyName, variantsByProduct] = await Promise.all([
            getCompanyName(setting, ctx.state?.botId),
            Promise.all(allProducts.map(p => buildVariantItems(ctx, p, ownerId)))
        ]);

        const allVariantCodes = variantsByProduct.flat().map(v => v.code);
        // Toggle scope is context-aware (matches toggleShowLastRestockCommand):
        // group → per-group setting; DM → global per-bot setting.
        const showLastRestock = ctx.isGroup
            ? await groupSettingsService.isShowLastRestockEnabled(ctx, ctx.chat)
            : (setting?.showLastRestockEnabled === true);
        const [soldMap, ownerRestock, platformRestock, ratingSummaries] = await Promise.all([
            getStockTerjualBatch(ctx, allVariantCodes),
            showLastRestock
                ? stockRepository.getLatestRestockBatch(ctx, allVariantCodes)
                : Promise.resolve(new Map()),
            showLastRestock
                ? stockRepository.getLatestRestockBatchPlatform(allVariantCodes)
                : Promise.resolve(new Map()),
            getRatingSummaries(ctx, setting, ownerId, allProducts, variantsByProduct)
        ]);
        const summaries = ratingSummaries?.summaries ?? ratingSummaries;
        // Merge: ownerscoped wins over platform when both have an entry
        // (owner-specific restock is more meaningful than the shared one).
        const restockMap = new Map(platformRestock);
        for (const [k, v] of ownerRestock) restockMap.set(k, v);

        const greeting = buildGreeting();
        const banner = resolveBanner(setting);
        const csLine = buildCSInline(setting?.csLinks);

        // Derive mention phone + JID from a single source so the @token in
        // the welcome line matches the JID in mentions[] exactly. Mirrors
        // WaCtx.reply()'s auto-mention logic — required for chip render in
        // @lid-mode groups where ctx.from and ctx.jid can diverge.
        const msgKey = ctx.rawMessage?.key || {};
        const senderJid = msgKey.participant || ctx.jid;
        const mentionPhone = String(senderJid).split('@')[0].split(':')[0];

        const lines = [];
        lines.push(renderWelcomeHeader(mentionPhone, companyName, greeting));
        lines.push('');
        lines.push(renderPanduanBlock(ctx.isGroup));
        lines.push('');
        lines.push(`💎 *Saldo* : ${formatMoney(balance)}`);
        if (csLine) {
            const csContent = csLine.replace(/^\*CS:\*\s*/, '');
            lines.push(`🛟 *CS*    : ${csContent}`);
        }
        lines.push('');
        lines.push(renderPintasanBlock(ctx.isGroup));
        lines.push('');

        allProducts.forEach((product, i) => {
            const variants = variantsByProduct[i] || [];
            if (variants.length === 0) return;
            const productIndex = i + 1;
            for (const v of variants) {
                const sold = soldMap.get(v.code) || 0;
                const lastRestockText = showLastRestock
                    ? humanizeRelativeID(restockMap.get(String(v.code).toLowerCase()))
                    : null;
                lines.push(renderVariantCard({
                    productIndex,
                    productName: product.name,
                    variant: v,
                    soldCount: sold,
                    lastRestockText,
                    ratingText: messageFormatter.formatRatingSummary(
                        getMapValue(summaries?.variants, `${product.code}|${v.code}`)
                    )
                }));
                lines.push('');
            }
        });

        if (ctx.isGroup) {
            lines.push('_Reply pesan ini dengan nomor produk untuk lihat varian di DM._');
            lines.push('_Atau ketik langsung:_ `.buy <kode> <jumlah>` _/_ `.buynow <kode> <jumlah>`');
        } else {
            lines.push('_Ketik nomor produk (mis. `1`) untuk lihat semua varian._');
            lines.push('_Atau pakai pintasan langsung:_ `buy <kode> <jumlah>` _/_ `buynow <kode> <jumlah>`');

            // Flash sale is browsed in DM only (choosing an item continues in the DM order flow).
            // Failing to check must never break the product list.
            const flashSaleActive = await flashSaleService.hasEligibleItems(ctx).catch(() => false);
            if (flashSaleActive) {
                lines.push('');
                lines.push('🔥 *Flash Sale sedang berlangsung!* Ketik `flashsale` untuk melihat promonya.');
            }
        }

        screenState.setScreen(jid, 'PRODUCT_LIST', {});

        // Button mode (DM): welcome + saldo as the body, catalog and shortcuts as
        // list rows. Failure falls back to the exact text screen below.
        const sendInteractiveMenu = async () => {
            // Show the flash sale entry whenever the feature is on; the screen itself
            // explains when nothing is running.
            const flashActive = await flashSaleService.isEnabled(ctx).catch(() => false);
            const laporanEnabled = await isLaporanEnabled(ctx);
            const voucherActive = await voucherService.getAllVouchers(ctx, true)
                .then(vouchers => vouchers.some(v => v.isValid()))
                .catch(() => false);
            const menuProducts = allProducts
                .map((product, i) => ({
                    code: product.code,
                    name: product.name,
                    index: i + 1,
                    variants: variantsByProduct[i] || []
                }))
                .filter(p => p.variants.length > 0);
            const intro = [
                `Halo ka, ${displayName}! 👋`,
                `${greeting.text} ${greeting.emoji}`,
                '',
                `Selamat datang di *${companyName}* 🚀`,
                '',
                `💎 *Saldo* : ${formatMoney(balance)}`,
                ...(csLine ? [`🛟 *CS*    : ${csLine.replace(/^\*CS:\*\s*/, '')}`] : []),
                ...(flashActive ? ['', '🔥 *Flash Sale sedang berlangsung!*'] : []),
                '',
                '_Pilih produk atau menu lewat tombol di bawah._'
            ].join('\n');

            screenState.setScreen(jid, 'PRODUCT_LIST', {});
            await ctx.replyWithList(
                intro,
                'Pilih Disini',
                buildMainMenu({ products: menuProducts, flashActive, laporanEnabled, voucherActive }).sections,
                {
                    onFallback: () => sendWithBanner(ctx, lines.join('\n'), banner, { mentions: [senderJid] })
                }
            );
        };

        if (!ctx.isGroup && await ctx.canUseInteractive?.()) {
            await sendInteractiveMenu();
            return;
        }

        const sentMsg = await sendWithBanner(ctx, lines.join('\n'), banner, { mentions: [senderJid] });

        // In groups, cache the catalog message's stanzaId so the user can quote-
        // reply with a number to get variant details delivered to their DM.
        if (ctx.isGroup && sentMsg?.key?.id) {
            groupListCache.set(ctx.from, {
                stanzaId: sentMsg.key.id,
                groupJid: ctx.chat,
                productMap: allProducts.map(p => ({ code: p.code, name: p.name }))
            });
        }

    } catch (err) {
        console.log(err);
        await ctx.reply('*Terjadi kesalahan, silakan coba lagi.*');
        console.log(clc.red.bold("[ INFO ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Something error in file command/listProduct.js  ${err.message}`));
    }
};

module.exports = listProduct;
