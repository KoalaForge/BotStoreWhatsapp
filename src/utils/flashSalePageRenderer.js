const moment = require('moment-timezone');
const productVariantRepository = require('../repositories/ProductVariantRepository');
const productRepository = require('../repositories/ProductRepository');
const stockRepository = require('../repositories/StockRepository');
const flashSaleService = require('../services/flashSaleService');
const resellerService = require('../services/resellerService');
const { formatMoney } = require('../database/models/money');
const { humanizeCountdownID } = require('./relativeTime');

const ITEMS_PER_PAGE = 8;

/**
 * Build the flash sale browse screen as WhatsApp text: resolves each eligible
 * campaign item to its live variant/stock, drops anything no longer
 * purchasable, and paginates.
 *
 * Choosing an item reuses the normal order flow (showPesanan), which already
 * prices flash sales, so there is no separate buy path here.
 *
 * Called with the CURRENT bot's own ownerId, and flashSaleService scopes
 * campaigns to that exact owner (platform in SINGLE mode). A platform campaign
 * therefore never discounts a reseller's resold stock; a reseller's OWN campaign
 * can point at a platform variant they resell, and those rows are priced
 * through flashSaleService.applyToResellerPrice (see resolveResoldPlatformRow).
 *
 * @param {Object} ctx - WaCtx
 * @param {Object} [options]
 * @param {number} [options.page=1]
 * @returns {Promise<{text: string, rows: Array<{variantCode: string, productCode: string}>,
 *   page: number, totalPages: number}|null>} null when there is nothing to show.
 *   `rows` lists EVERY purchasable item (all pages) in display order, so the
 *   number a buyer types maps to rows[number - 1].
 */
async function buildFlashSalePagePayload(ctx, { page = 1 } = {}) {
    const ownerId = ctx.repositoryContext?.ownerId ?? null;
    const entries = await flashSaleService.listEligibleItems(ctx, { ownerId });

    if (entries.length === 0) return null;

    const codeVariants = entries.map((entry) => entry.item.codeVariant);
    const stockMap = await stockRepository.countStockBatch(ctx, codeVariants);

    const resolved = await Promise.all(entries.map(async (entry) => {
        const { item, campaign } = entry;
        const variant = await productVariantRepository.findByCodeVariant(ctx, item.codeVariant);
        if (!variant) return resolveResoldPlatformRow(ctx, ownerId, entry);
        if (variant.isActive === false) return null;

        const stock = stockMap.get(item.codeVariant) || stockMap.get(String(item.codeVariant).toLowerCase()) || 0;
        if (stock <= 0) return null;

        // Re-resolve rather than trust the list entry: remaining quota and role
        // eligibility can change between the list query above and now.
        const flashData = await flashSaleService.resolveForVariant(ctx, variant, { ownerId });
        if (!flashData) return null;

        const product = await productRepository.findByCode(ctx, variant.code);

        return { variant, product, campaign, flashData, stock };
    }));

    // Group same-campaign items so each campaign header prints once. Array.sort
    // is stable, so items keep their relative order within a campaign.
    const rows = resolved.filter(Boolean)
        .sort((a, b) => String(a.campaign._id).localeCompare(String(b.campaign._id)));
    if (rows.length === 0) return null;

    const totalPages = Math.max(Math.ceil(rows.length / ITEMS_PER_PAGE), 1);
    const currentPage = Math.min(Math.max(parseInt(page, 10) || 1, 1), totalPages);
    const startIndex = (currentPage - 1) * ITEMS_PER_PAGE;
    const pageRows = rows.slice(startIndex, startIndex + ITEMS_PER_PAGE);

    const lines = ['🔥 *FLASH SALE*', ''];
    const items = [];
    let lastCampaignId = null;

    pageRows.forEach((row, i) => {
        const globalIndex = startIndex + i + 1;
        const { variant, product, campaign, flashData, stock, displayName } = row;

        const campaignId = String(campaign._id);
        if (campaignId !== lastCampaignId) {
            lastCampaignId = campaignId;
            lines.push(`> *${campaign.headline || campaign.name}*`);
            if (campaign.subheadline) lines.push(`> _${campaign.subheadline}_`);
            lines.push('');
        }

        lines.push(`*${globalIndex}. ${product?.name || variant.code} — ${displayName || variant.name}*`);
        items.push({
            num: globalIndex,
            title: `${product?.name || variant.code} — ${displayName || variant.name}`,
            description: `${formatMoney(flashData.originalPrice)} → ${formatMoney(flashData.unitPrice)} (-${Math.round(flashData.savingsPercentage)}%) | Stok: ${stock}`
        });
        lines.push(`~${formatMoney(flashData.originalPrice)}~ → *${formatMoney(flashData.unitPrice)}* (-${Math.round(flashData.savingsPercentage)}%)`);
        lines.push(`Sisa promo: ${flashData.remaining} | Stok: ${stock}`);
        const ends = humanizeCountdownID(flashData.endsAt);
        if (ends) lines.push(`⏳ Berakhir ${ends}`);
        lines.push('');
    });

    lines.push(`_Halaman ${currentPage}/${totalPages}_`);
    lines.push('');
    lines.push('_Ketik nomor untuk membeli._');
    const nav = [];
    if (currentPage < totalPages) nav.push('`n` = halaman berikutnya');
    if (currentPage > 1) nav.push('`p` = sebelumnya');
    nav.push('`r` = refresh', '`0` = kembali');
    lines.push(`_${nav.join(' • ')}_`);
    lines.push(`> Diperbarui pada ${moment().format('HH:mm:ss')} WIB`);

    return {
        text: lines.join('\n'),
        rows: rows.map((row) => ({
            variantCode: row.variant.codeVariant,
            productCode: row.product?.code || row.variant.code
        })),
        items,
        page: currentPage,
        totalPages
    };
}

/**
 * A campaign item that points at a platform variant this reseller resells:
 * shown under the reseller's own product and variant names, priced from the
 * reseller's sell price (markup/override applied, flash on top, floored at
 * cost), against platform stock.
 *
 * @returns {Promise<Object|null>} a row in the same shape as an own-variant row
 */
async function resolveResoldPlatformRow(ctx, ownerId, { item, campaign }) {
    const resold = await resellerService.resolveVariantFromCallback(ctx, item.codeVariant);
    if (!resold) return null;

    const { platformVariant, config, resellerProduct } = resold;

    const stock = await stockRepository.countPlatformStock(item.codeVariant);
    if (stock <= 0) return null;

    // Same resolver as the order screen at quantity 1, so the price listed here
    // is exactly the price the buyer gets after choosing the item.
    const { flashSale } = await resellerService.resolveResellerUnitPrice(ctx, platformVariant, config, ownerId, 1);
    if (!flashSale) return null;

    return {
        variant: platformVariant,
        product: resellerProduct,
        campaign,
        flashData: flashSale,
        stock,
        displayName: config.custom_name || platformVariant.name
    };
}

module.exports = { buildFlashSalePagePayload, ITEMS_PER_PAGE };
