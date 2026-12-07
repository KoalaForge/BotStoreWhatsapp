process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

const mockMode = { single: false };
jest.mock('../src/services/modeService', () => ({
    isSingleMode: () => mockMode.single,
    isMultiMode: () => !mockMode.single
}));
jest.mock('../src/repositories/FlashSaleRepository', () => ({
    findRunningCampaigns: jest.fn(),
    findActiveItemsForCampaigns: jest.fn()
}));
jest.mock('../src/services/roleService', () => ({ getUserRole: jest.fn().mockResolvedValue('Explorer') }));

const flashSaleRepository = require('../src/repositories/FlashSaleRepository');
const settingsService = require('../src/services/settingsService');
const pricingService = require('../src/services/pricingService');
const productVariantRepository = require('../src/repositories/ProductVariantRepository');
const stockRepository = require('../src/repositories/StockRepository');
const resellerService = require('../src/services/resellerService');
const { buildVariantItems } = require('../src/utils/variantDisplayHelper');
const { flashPriceLabel } = require('../src/utils/flashPriceLabel');
const { renderVariantCard } = require('../src/utils/menuFormatter');

const future = () => new Date(Date.now() + 3600 * 1000);

function seedCampaign(scopeOwnerId, itemOverrides = {}) {
    const campaign = { _id: 'c1', name: 'Promo', ends_at: future(), applies_to_roles: null };
    const item = {
        _id: 'i1', flash_sale_id: 'c1', codeVariant: 'canva-1b', discount_type: 'percentage', discount_value: 20,
        price_floor: null, quota: 10, claimed_count: 0, ...itemOverrides
    };
    flashSaleRepository.findRunningCampaigns.mockImplementation(async (o) => ((o ?? null) === scopeOwnerId ? [campaign] : []));
    flashSaleRepository.findActiveItemsForCampaigns.mockImplementation(async (o) => ((o ?? null) === scopeOwnerId ? [item] : []));
}

const makeCtx = (ownerId) => ({
    state: {},
    pricingService,
    repositoryContext: { ownerId, botId: ownerId ? 'bot-1' : null }
});

beforeEach(() => {
    jest.restoreAllMocks();
    mockMode.single = false;
    flashSaleRepository.findRunningCampaigns.mockReset().mockResolvedValue([]);
    flashSaleRepository.findActiveItemsForCampaigns.mockReset().mockResolvedValue([]);
    jest.spyOn(settingsService, 'getSettings').mockResolvedValue({ flashSaleEnabled: true });
});

describe('flashPriceLabel', () => {
    const fmt = (n) => `Rp${n}`;

    test('shows the struck-through original and the flash price', () => {
        expect(flashPriceLabel({ price: 40000, originalPrice: 50000 }, fmt)).toBe('~Rp50000~ Rp40000 🔥');
    });

    test('is the plain price without flash, or when flash is not cheaper', () => {
        expect(flashPriceLabel({ price: 50000, originalPrice: null }, fmt)).toBe('Rp50000');
        expect(flashPriceLabel({ price: 50000 }, fmt)).toBe('Rp50000');
        expect(flashPriceLabel({ price: 50000, originalPrice: 50000 }, fmt)).toBe('Rp50000');
    });
});

describe('buildVariantItems: own products', () => {
    const product = { code: 'CANVA', name: 'Canva' };
    const variants = [
        { codeVariant: 'canva-1b', name: 'Canva 1B', price: 50000, ownerId: 'owner-1' },
        { codeVariant: 'canva-3b', name: 'Canva 3B', price: 90000, ownerId: 'owner-1' }
    ];

    beforeEach(() => {
        jest.spyOn(productVariantRepository, 'findActiveVariantsByProduct').mockResolvedValue(variants);
        jest.spyOn(stockRepository, 'countStockBatch').mockResolvedValue(new Map([['canva-1b', 3], ['canva-3b', 3]]));
    });

    test('lists the flash price with the original, only for the variant on promo', async () => {
        seedCampaign('owner-1');

        const items = await buildVariantItems(makeCtx('owner-1'), product, 'owner-1');

        expect(items[0]).toMatchObject({ code: 'canva-1b', price: 40000, originalPrice: 50000 });
        expect(items[1]).toMatchObject({ code: 'canva-3b', price: 90000, originalPrice: null });
    });

    test('SINGLE mode lists the platform campaign price', async () => {
        mockMode.single = true;
        jest.spyOn(productVariantRepository, 'findActiveVariantsByProduct').mockResolvedValue(
            variants.map((v) => ({ ...v, ownerId: null }))
        );
        seedCampaign(null);

        const items = await buildVariantItems(makeCtx(null), product, null);

        expect(items[0]).toMatchObject({ price: 40000, originalPrice: 50000 });
    });

    test('a sold-out promo falls back to the normal price', async () => {
        seedCampaign('owner-1', { quota: 5, claimed_count: 5 });

        const items = await buildVariantItems(makeCtx('owner-1'), product, 'owner-1');

        expect(items[0]).toMatchObject({ price: 50000, originalPrice: null });
    });

    test('keeps the normal price while flash sale is off', async () => {
        seedCampaign('owner-1');
        settingsService.getSettings.mockResolvedValue({ flashSaleEnabled: false });

        const items = await buildVariantItems(makeCtx('owner-1'), product, 'owner-1');

        expect(items[0]).toMatchObject({ price: 50000, originalPrice: null });
    });

    test('a platform campaign does not touch another owner own variants', async () => {
        seedCampaign(null);

        const items = await buildVariantItems(makeCtx('owner-1'), product, 'owner-1');

        expect(items[0].price).toBe(50000);
    });
});

describe('buildVariantItems: resold platform products', () => {
    const resellerProduct = { code: 'MYNETFLIX', name: 'Netflix Saya', reseller_source_code: 'NETFLIX' };
    const platformVariant = { codeVariant: 'netflix-1b', name: 'Netflix 1B', ownerId: null, price: 40000, isActive: true };
    const config = { platform_variant_code: 'netflix-1b', markup_type: 'fixed', markup_value: 10000, custom_name: 'Netflix Murah' };

    beforeEach(() => {
        jest.spyOn(resellerService, 'getVariantConfigs').mockResolvedValue([config]);
        jest.spyOn(productVariantRepository, 'findPlatformVariants').mockResolvedValue([platformVariant]);
        jest.spyOn(stockRepository, 'countPlatformStockBatch').mockResolvedValue(new Map([['netflix-1b', 5]]));
    });

    test("lists the reseller's flash price on the sell price", async () => {
        seedCampaign('owner-1', { codeVariant: 'netflix-1b', discount_type: 'fixed', discount_value: 5000 });

        const items = await buildVariantItems(makeCtx('owner-1'), resellerProduct, 'owner-1');

        // cost 40000 + markup 10000 = 50000, flash -5000
        expect(items[0]).toMatchObject({ name: 'Netflix Murah', price: 45000, originalPrice: 50000 });
    });

    test('never lists a price below what the reseller pays the platform', async () => {
        seedCampaign('owner-1', { codeVariant: 'netflix-1b', discount_value: 60 });

        const items = await buildVariantItems(makeCtx('owner-1'), resellerProduct, 'owner-1');

        expect(items[0].price).toBe(40000);
    });

    test('a platform campaign does not discount the resold variant', async () => {
        seedCampaign(null, { codeVariant: 'netflix-1b' });

        const items = await buildVariantItems(makeCtx('owner-1'), resellerProduct, 'owner-1');

        expect(items[0]).toMatchObject({ price: 50000, originalPrice: null });
        expect(flashSaleRepository.findRunningCampaigns).not.toHaveBeenCalledWith(null);
    });

    test('the listed price equals the price on the order screen', async () => {
        seedCampaign('owner-1', { codeVariant: 'netflix-1b', discount_type: 'fixed', discount_value: 5000 });
        const ctx = makeCtx('owner-1');

        const [listed] = await buildVariantItems(ctx, resellerProduct, 'owner-1');
        const order = await resellerService.resolveResellerUnitPrice(makeCtx('owner-1'), platformVariant, config, 'owner-1', 1);

        expect(listed.price).toBe(order.effectivePrice);
    });
});

describe('renderVariantCard', () => {
    test('shows both prices for a flash variant', () => {
        const text = renderVariantCard({
            productIndex: 1, productName: 'Canva',
            variant: { name: 'Canva 1B', price: 40000, originalPrice: 50000, stock: 3, code: 'canva-1b' },
            soldCount: 0, lastRestockText: null
        });

        expect(text).toContain('~');
        expect(text).toContain('🔥');
    });

    test('is unchanged for a normal variant', () => {
        const text = renderVariantCard({
            productIndex: 1, productName: 'Canva',
            variant: { name: 'Canva 1B', price: 50000, originalPrice: null, stock: 3, code: 'canva-1b' },
            soldCount: 0, lastRestockText: null
        });

        expect(text).not.toContain('~');
    });
});
