process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

const mockMode = { single: false };
jest.mock('../src/services/payment/cryptoAvailabilityService', () => ({ isEnabledForOwner: jest.fn(async () => false) }));
jest.mock('../src/services/modeService', () => ({
    isSingleMode: () => mockMode.single,
    isMultiMode: () => !mockMode.single
}));
jest.mock('../src/repositories/FlashSaleRepository', () => ({
    findRunningCampaigns: jest.fn(),
    findActiveItemsForCampaigns: jest.fn(),
    claimQuota: jest.fn(),
    releaseQuota: jest.fn(),
    markSold: jest.fn()
}));
jest.mock('../src/services/roleService', () => ({ getUserRole: jest.fn().mockResolvedValue('Explorer') }));

const flashSaleRepository = require('../src/repositories/FlashSaleRepository');
const settingsService = require('../src/services/settingsService');
const pricingService = require('../src/services/pricingService');
const orderService = require('../src/services/orderService');
const productVariantRepository = require('../src/repositories/ProductVariantRepository');
const productRepository = require('../src/repositories/ProductRepository');
const stockRepository = require('../src/repositories/StockRepository');
const resellerVariantConfigRepository = require('../src/repositories/ResellerVariantConfigRepository');
const resellerService = require('../src/services/resellerService');
const resellerState = require('../src/state/resellerState');
const buyerNotesState = require('../src/state/buyerNotesState');
const screenState = require('../src/state/screenState');
const showPesanan = require('../src/actions/showPesanan');
const plusMinesStockProduct = require('../src/actions/plusMinesStockProduct');
const orderTransactionItemService = require('../src/services/orderTransactionItemService');
const orderTransactionItemRepository = require('../src/repositories/OrderTransactionItemRepository');
const TransactionModel = require('../src/database/models/transactionModels');

const future = () => new Date(Date.now() + 3600 * 1000);

/** Campaign + item returned only for the given owner scope (null = platform). */
function seedCampaign(scopeOwnerId, itemOverrides = {}) {
    const campaign = { _id: 'c1', name: 'Promo', ends_at: future(), applies_to_roles: null };
    const item = {
        _id: 'i1',
        flash_sale_id: 'c1',
        codeVariant: 'netflix-1b',
        discount_type: 'fixed',
        discount_value: 5000,
        price_floor: null,
        quota: 10,
        claimed_count: 0,
        ...itemOverrides
    };
    flashSaleRepository.findRunningCampaigns.mockImplementation(async (ownerId) => ((ownerId ?? null) === scopeOwnerId ? [campaign] : []));
    flashSaleRepository.findActiveItemsForCampaigns.mockImplementation(async (ownerId) => ((ownerId ?? null) === scopeOwnerId ? [item] : []));
}

function makeCtx(ownerId) {
    return {
        from: 'u1',
        chat: 'c1',
        jid: 'u1',
        session: {},
        pricingService,
        repositoryContext: { botId: ownerId ? 'bot-1' : null, ownerId, mode: ownerId ? 'MULTI' : 'SINGLE' },
        reply: jest.fn().mockResolvedValue({ key: {} }),
        sendImage: jest.fn().mockResolvedValue({ key: {} })
    };
}

const platformVariant = { codeVariant: 'netflix-1b', code: 'NETFLIX', name: 'Netflix 1B', ownerId: null, price: 40000, isActive: true };
const resellerConfig = { markup_type: 'fixed', markup_value: 10000, tier_overrides: {}, custom_name: 'Netflix Murah' };
const resellerProduct = { code: 'MYNETFLIX', name: 'Netflix Saya' };

beforeEach(() => {
    jest.restoreAllMocks();
    mockMode.single = false;
    flashSaleRepository.findRunningCampaigns.mockReset().mockResolvedValue([]);
    flashSaleRepository.findActiveItemsForCampaigns.mockReset().mockResolvedValue([]);
    jest.spyOn(settingsService, 'getSettings').mockResolvedValue({ flashSaleEnabled: true, saldoEnabled: true, ratingEnabled: false });
});

afterEach(() => screenState.clear('u1'));

describe('resolveOrderContext: normal products', () => {
    test('SINGLE mode applies the platform campaign to the own variant', async () => {
        mockMode.single = true;
        seedCampaign(null, { codeVariant: 'canva-1b', discount_type: 'percentage', discount_value: 20 });
        const variant = { codeVariant: 'canva-1b', code: 'CANVA', name: 'Canva', ownerId: null, price: 50000 };
        jest.spyOn(orderService, 'getProductAndVariantByCode').mockResolvedValue({ product: { code: 'CANVA' }, variant });

        const result = await orderService.resolveOrderContext(makeCtx(null), { productCode: 'CANVA', variantCode: 'canva-1b', quantity: 1 });

        expect(result.effectivePrice).toBe(40000);
        expect(result.flashSale.itemId).toBe('i1');
        expect(result.isReseller).toBe(false);
    });

    test('MULTI mode applies the owner campaign to the owner own variant', async () => {
        seedCampaign('owner-1', { codeVariant: 'canva-1b', discount_type: 'percentage', discount_value: 20 });
        const variant = { codeVariant: 'canva-1b', code: 'CANVA', name: 'Canva', ownerId: 'owner-1', price: 50000 };
        jest.spyOn(orderService, 'getProductAndVariantByCode').mockResolvedValue({ product: { code: 'CANVA' }, variant });

        const result = await orderService.resolveOrderContext(makeCtx('owner-1'), { productCode: 'CANVA', variantCode: 'canva-1b', quantity: 1 });

        expect(result.effectivePrice).toBe(40000);
    });

    test('flash never stacks with a cheaper tier price: the lower one wins', async () => {
        seedCampaign('owner-1', { codeVariant: 'canva-1b', discount_type: 'percentage', discount_value: 10 });
        const variant = {
            codeVariant: 'canva-1b', code: 'CANVA', name: 'Canva', ownerId: 'owner-1', price: 50000,
            tier_pricing: [{ min_qty: 3, price: 30000 }]
        };
        jest.spyOn(orderService, 'getProductAndVariantByCode').mockResolvedValue({ product: { code: 'CANVA' }, variant });

        const result = await orderService.resolveOrderContext(makeCtx('owner-1'), { productCode: 'CANVA', variantCode: 'canva-1b', quantity: 3 });

        // flash would be 45000, tier is 30000
        expect(result.effectivePrice).toBe(30000);
        expect(result.flashSale).toBeNull();
    });
});

describe('resolveOrderContext: resold platform variants', () => {
    function arrangeReseller() {
        jest.spyOn(productVariantRepository, 'findPlatformVariant').mockResolvedValue(platformVariant);
        jest.spyOn(productRepository, 'findByCode').mockResolvedValue(resellerProduct);
        jest.spyOn(resellerVariantConfigRepository, 'findConfig').mockResolvedValue(resellerConfig);
    }
    const resellerOrder = { platformVariantCode: 'netflix-1b', resellerProductCode: 'MYNETFLIX', displayName: 'Netflix Murah' };

    test('the reseller own campaign discounts the sell price and the markup shrinks', async () => {
        arrangeReseller();
        seedCampaign('owner-1');

        const result = await orderService.resolveOrderContext(makeCtx('owner-1'), { resellerOrder, quantity: 1 });

        // cost 40000 + markup 10000 = 50000 sell, minus 5000 flash
        expect(result.isReseller).toBe(true);
        expect(result.effectivePrice).toBe(45000);
        expect(result.markupPerUnit).toBe(5000);
        expect(result.flashSale.originalPrice).toBe(50000);
        expect(flashSaleRepository.findRunningCampaigns).not.toHaveBeenCalledWith(null);
    });

    test('a deep discount stops at cost: no sale below what the platform is paid', async () => {
        arrangeReseller();
        seedCampaign('owner-1', { discount_type: 'percentage', discount_value: 60 });

        const result = await orderService.resolveOrderContext(makeCtx('owner-1'), { resellerOrder, quantity: 1 });

        expect(result.effectivePrice).toBe(40000);
        expect(result.markupPerUnit).toBe(0);
    });

    test('a platform campaign does not discount resold stock', async () => {
        arrangeReseller();
        seedCampaign(null);

        const result = await orderService.resolveOrderContext(makeCtx('owner-1'), { resellerOrder, quantity: 1 });

        expect(result.effectivePrice).toBe(50000);
        expect(result.markupPerUnit).toBe(10000);
        expect(result.flashSale).toBeNull();
    });

    test('with flash sale off the price is exactly the markup price', async () => {
        arrangeReseller();
        seedCampaign('owner-1');
        settingsService.getSettings.mockResolvedValue({ flashSaleEnabled: false });

        const result = await orderService.resolveOrderContext(makeCtx('owner-1'), { resellerOrder, quantity: 1 });

        expect(result.effectivePrice).toBe(50000);
        expect(result.flashSale).toBeNull();
    });
});

describe('order screen (showPesanan.resolveVariantContext)', () => {
    test('a resold variant shows the flash price and stores the reduced markup for the voucher cap', async () => {
        jest.spyOn(productVariantRepository, 'findByCodeVariant').mockResolvedValue(null);
        jest.spyOn(resellerService, 'resolveVariantFromCallback').mockResolvedValue({ platformVariant, config: resellerConfig, resellerProduct });
        jest.spyOn(stockRepository, 'countPlatformStock').mockResolvedValue(7);
        const setResellerOrder = jest.spyOn(resellerState, 'setResellerOrder').mockResolvedValue();
        seedCampaign('owner-1');

        const result = await showPesanan.resolveVariantContext(makeCtx('owner-1'), 'netflix-1b', 1);

        expect(result.effectivePrice).toBe(45000);
        expect(result.flashSale).not.toBeNull();
        expect(result.markupPerUnit).toBe(5000);
        expect(result.displayVariantName).toBe('Netflix Murah');
        expect(setResellerOrder).toHaveBeenCalledWith('u1', expect.objectContaining({ markupPerUnit: 5000 }));
    });

    test('an own variant shows the flash price', async () => {
        const variant = { codeVariant: 'canva-1b', code: 'CANVA', name: 'Canva', ownerId: 'owner-1', price: 50000 };
        jest.spyOn(productVariantRepository, 'findByCodeVariant').mockResolvedValue(variant);
        jest.spyOn(productRepository, 'findByCode').mockResolvedValue({ code: 'CANVA', name: 'Canva' });
        jest.spyOn(stockRepository, 'countStock').mockResolvedValue(4);
        jest.spyOn(resellerState, 'clearResellerOrder').mockResolvedValue();
        seedCampaign('owner-1', { codeVariant: 'canva-1b', discount_type: 'percentage', discount_value: 20 });

        const result = await showPesanan.resolveVariantContext(makeCtx('owner-1'), 'canva-1b', 1);

        expect(result.effectivePrice).toBe(40000);
        expect(result.flashSale.savingsPercentage).toBe(20);
    });
});

describe('quantity change (plusMinesStockProduct)', () => {
    function arrangeQuantityScreen() {
        jest.spyOn(require('../src/state/voucherState'), 'updateUserVoucherState').mockResolvedValue();
        jest.spyOn(buyerNotesState, 'getAppliedNotes').mockResolvedValue(null);
        jest.spyOn(orderService, 'getVoucherDetails').mockImplementation(async (_u, subtotal) => ({
            voucherCode: null, voucherDiscount: 0, isCapped: false, subtotal, totalPrice: subtotal, hasVoucher: false
        }));
        jest.spyOn(productRepository, 'findByCode').mockResolvedValue(resellerProduct);
    }

    test('a resold variant keeps the flash price after the quantity changes', async () => {
        arrangeQuantityScreen();
        jest.spyOn(productVariantRepository, 'findByCodeVariant').mockResolvedValue(null);
        jest.spyOn(productVariantRepository, 'findPlatformVariant').mockResolvedValue(platformVariant);
        jest.spyOn(resellerState, 'getResellerOrder').mockResolvedValue({
            platformVariantCode: 'netflix-1b', resellerProductCode: 'MYNETFLIX', displayName: 'Netflix Murah',
            markup_type: 'fixed', markup_value: 10000
        });
        const setResellerOrder = jest.spyOn(resellerState, 'setResellerOrder').mockResolvedValue();
        jest.spyOn(resellerVariantConfigRepository, 'findConfig').mockResolvedValue(resellerConfig);
        jest.spyOn(stockRepository, 'countPlatformStock').mockResolvedValue(10);
        seedCampaign('owner-1');
        const ctx = makeCtx('owner-1');

        await plusMinesStockProduct(ctx, 'netflix-1b', 3);

        const text = ctx.reply.mock.calls[0][0];
        expect(text).toContain('Flash Sale');
        // 3 x 45000, not 3 x 50000
        expect(text).toMatch(/Total:\*\s*Rp\s?135\.000/);
        expect(setResellerOrder).toHaveBeenCalledWith('u1', expect.objectContaining({ markupPerUnit: 5000 }));

        const screen = screenState.getScreen('u1');
        expect(screen.shownPrice).toBe(45000);
        expect(screen.flashSale.itemId).toBe('i1');
    });

    test('an own variant keeps the flash price after the quantity changes', async () => {
        arrangeQuantityScreen();
        const variant = { codeVariant: 'canva-1b', code: 'CANVA', name: 'Canva', ownerId: 'owner-1', price: 50000 };
        jest.spyOn(productVariantRepository, 'findByCodeVariant').mockResolvedValue(variant);
        jest.spyOn(stockRepository, 'countStock').mockResolvedValue(10);
        seedCampaign('owner-1', { codeVariant: 'canva-1b', discount_type: 'percentage', discount_value: 20 });
        const ctx = makeCtx('owner-1');

        await plusMinesStockProduct(ctx, 'canva-1b', 2);

        expect(ctx.reply.mock.calls[0][0]).toMatch(/Total:\*\s*Rp\s?80\.000/);
    });

    test('with no campaign the screen keeps no flash snapshot', async () => {
        arrangeQuantityScreen();
        const variant = { codeVariant: 'canva-1b', code: 'CANVA', name: 'Canva', ownerId: 'owner-1', price: 50000 };
        jest.spyOn(productVariantRepository, 'findByCodeVariant').mockResolvedValue(variant);
        jest.spyOn(stockRepository, 'countStock').mockResolvedValue(10);
        const ctx = makeCtx('owner-1');

        await plusMinesStockProduct(ctx, 'canva-1b', 2);

        expect(ctx.reply.mock.calls[0][0]).not.toContain('Flash Sale');
        expect(screenState.getScreen('u1').flashSale).toBeNull();
    });
});

describe('order items', () => {
    test('accept a 100%-off flash item priced at 0 and store the flash snapshot', async () => {
        jest.spyOn(TransactionModel, 'findOne').mockResolvedValue({ _id: 'mongo-1' });
        const create = jest.spyOn(orderTransactionItemRepository, 'create').mockImplementation(async (_c, data) => data);

        await orderTransactionItemService.createTransactionItems({}, 'INV1', [{
            codeVariant: 'canva-1b',
            quantity: 1,
            unitPrice: 0,
            stockItems: [{ dataStock: 'x' }],
            productInfo: { productCode: 'CANVA', productName: 'Canva', variantName: 'V' },
            flashSale: { flashSaleId: 'c1', flashSaleItemId: 'i1', discountType: 'percentage', discountValue: 100 }
        }]);

        expect(create.mock.calls[0][1]).toMatchObject({
            unit_price: 0,
            subtotal: 0,
            flash_sale_id: 'c1',
            flash_sale_item_id: 'i1',
            flash_unit_price: 0,
            flash_discount_type: 'percentage',
            flash_discount_value: 100
        });
    });

    test('leave flash fields null for a normal item', async () => {
        jest.spyOn(TransactionModel, 'findOne').mockResolvedValue({ _id: 'mongo-1' });
        const create = jest.spyOn(orderTransactionItemRepository, 'create').mockImplementation(async (_c, data) => data);

        await orderTransactionItemService.createTransactionItems({}, 'INV1', [{
            codeVariant: 'canva-1b',
            quantity: 1,
            unitPrice: 50000,
            stockItems: [{ dataStock: 'x' }],
            productInfo: { productCode: 'CANVA', productName: 'Canva', variantName: 'V' }
        }]);

        expect(create.mock.calls[0][1]).toMatchObject({ flash_sale_id: null, flash_sale_item_id: null, flash_unit_price: null });
    });

    test.each([[undefined], [null], [-1], [NaN]])('still reject an unusable unit price (%p)', async (unitPrice) => {
        jest.spyOn(TransactionModel, 'findOne').mockResolvedValue({ _id: 'mongo-1' });

        await expect(orderTransactionItemService.createTransactionItems({}, 'INV1', [{
            codeVariant: 'canva-1b',
            quantity: 1,
            unitPrice,
            stockItems: [{ dataStock: 'x' }],
            productInfo: { productCode: 'CANVA', productName: 'Canva', variantName: 'V' }
        }])).rejects.toThrow(/Missing required fields/);
    });
});
