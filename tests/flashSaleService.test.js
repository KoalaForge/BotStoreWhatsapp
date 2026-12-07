const mockMode = { single: false };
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
jest.mock('../src/services/settingsService', () => ({ getSettings: jest.fn() }));
jest.mock('../src/services/roleService', () => ({ getUserRole: jest.fn() }));
jest.mock('../src/database/models/transactionModels', () => ({ find: jest.fn() }));
jest.mock('../src/database/models/orderTransactionItemsModels', () => ({ aggregate: jest.fn() }));

const flashSaleRepository = require('../src/repositories/FlashSaleRepository');
const settingsService = require('../src/services/settingsService');
const roleService = require('../src/services/roleService');
const TransactionModel = require('../src/database/models/transactionModels');
const OrderTransactionItemModel = require('../src/database/models/orderTransactionItemsModels');
const flashSaleService = require('../src/services/flashSaleService');

const future = () => new Date(Date.now() + 3600 * 1000);

function campaign(overrides = {}) {
    return { _id: 'c1', name: 'Promo', ends_at: future(), applies_to_roles: null, ...overrides };
}

function item(overrides = {}) {
    return {
        _id: 'i1',
        flash_sale_id: 'c1',
        codeVariant: 'Canva-1B',
        discount_type: 'percentage',
        discount_value: 20,
        price_floor: null,
        quota: 10,
        claimed_count: 0,
        max_qty_per_user: null,
        ...overrides
    };
}

/** Make the repository return these rows only for the given owner scope. */
function seed(scopeOwnerId, camp = campaign(), it = item()) {
    flashSaleRepository.findRunningCampaigns.mockImplementation(async (ownerId) =>
        (ownerId ?? null) === scopeOwnerId ? [camp] : []);
    flashSaleRepository.findActiveItemsForCampaigns.mockImplementation(async (ownerId) =>
        (ownerId ?? null) === scopeOwnerId ? [it] : []);
}

beforeEach(() => {
    jest.clearAllMocks();
    mockMode.single = false;
    settingsService.getSettings.mockResolvedValue({ flashSaleEnabled: true });
    roleService.getUserRole.mockResolvedValue('Explorer');
    flashSaleRepository.findRunningCampaigns.mockResolvedValue([]);
    flashSaleRepository.findActiveItemsForCampaigns.mockResolvedValue([]);
});

describe('applyDiscount', () => {
    test('fixed amount comes off the base price', () => {
        expect(flashSaleService.applyDiscount(item({ discount_type: 'fixed', discount_value: 5000 }), 50000)).toBe(45000);
    });

    test('percentage truncates like PHP (int) cast', () => {
        // 33333 * 10 / 100 = 3333.3 -> trunc 3333
        expect(flashSaleService.applyDiscount(item({ discount_value: 10 }), 33333)).toBe(30000);
    });

    test('never goes below zero', () => {
        expect(flashSaleService.applyDiscount(item({ discount_type: 'fixed', discount_value: 99999 }), 50000)).toBe(0);
    });

    test('respects the price floor', () => {
        expect(flashSaleService.applyDiscount(item({ discount_value: 90, price_floor: 20000 }), 50000)).toBe(20000);
    });
});

describe('isEnabled', () => {
    test('is off unless explicitly enabled', async () => {
        settingsService.getSettings.mockResolvedValue({});
        expect(await flashSaleService.isEnabled()).toBe(false);
    });

    test('fails closed when settings cannot be read', async () => {
        settingsService.getSettings.mockRejectedValue(new Error('db down'));
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
        expect(await flashSaleService.isEnabled()).toBe(false);
        spy.mockRestore();
    });
});

describe('resolveForVariant scope', () => {
    test('SINGLE mode: a platform variant (no owner) resolves the platform campaign', async () => {
        mockMode.single = true;
        seed(null);
        const flash = await flashSaleService.resolveForVariant(null, { codeVariant: 'canva-1b', price: 50000, ownerId: null }, { ownerId: null });

        expect(flashSaleRepository.findRunningCampaigns).toHaveBeenCalledWith(null);
        expect(flash.unitPrice).toBe(40000);
        expect(flash.savingsPercentage).toBe(20);
    });

    test('MULTI mode: an owner own variant resolves that owner campaign only', async () => {
        seed('owner-1');
        const flash = await flashSaleService.resolveForVariant(null, { codeVariant: 'CANVA-1B', price: 50000, ownerId: 'owner-1' }, { ownerId: 'owner-1' });

        expect(flashSaleRepository.findRunningCampaigns).toHaveBeenCalledWith('owner-1');
        expect(flash.unitPrice).toBe(40000);
    });

    test('a platform campaign does not discount another owner own variant', async () => {
        seed(null);
        const flash = await flashSaleService.resolveForVariant(null, { codeVariant: 'canva-1b', price: 50000, ownerId: 'owner-1' }, { ownerId: 'owner-1' });
        expect(flash).toBeNull();
    });

    test('returns null when the item is sold out', async () => {
        seed('owner-1', campaign(), item({ quota: 5, claimed_count: 5 }));
        const flash = await flashSaleService.resolveForVariant(null, { codeVariant: 'canva-1b', price: 50000, ownerId: 'owner-1' }, { ownerId: 'owner-1' });
        expect(flash).toBeNull();
    });

    test('applies_to_roles gates on the bot owner role', async () => {
        seed('owner-1', campaign({ applies_to_roles: ['Provider'] }));
        roleService.getUserRole.mockResolvedValue('Explorer');
        const variant = { codeVariant: 'canva-1b', price: 50000, ownerId: 'owner-1' };

        expect(await flashSaleService.resolveForVariant(null, variant, { ownerId: 'owner-1' })).toBeNull();

        roleService.getUserRole.mockResolvedValue('Provider');
        expect(await flashSaleService.resolveForVariant(null, variant, { ownerId: 'owner-1' })).not.toBeNull();
    });

    test('is null while the feature is off, without touching the database', async () => {
        settingsService.getSettings.mockResolvedValue({ flashSaleEnabled: false });
        const flash = await flashSaleService.resolveForVariant(null, { codeVariant: 'canva-1b', price: 50000, ownerId: null }, {});
        expect(flash).toBeNull();
        expect(flashSaleRepository.findRunningCampaigns).not.toHaveBeenCalled();
    });
});

describe('applyToResellerPrice (resold platform variant)', () => {
    const platformVariant = { codeVariant: 'netflix-1b', ownerId: null, price: 40000 };

    test('reads only the reseller own campaigns, never the platform scope', async () => {
        seed('owner-1', campaign(), item({ codeVariant: 'netflix-1b', discount_type: 'fixed', discount_value: 5000 }));

        await flashSaleService.applyToResellerPrice(null, platformVariant, { ownerId: 'owner-1', sellPrice: 50000, costPrice: 40000 });

        expect(flashSaleRepository.findRunningCampaigns).toHaveBeenCalledWith('owner-1');
        expect(flashSaleRepository.findRunningCampaigns).not.toHaveBeenCalledWith(null);
    });

    test('a platform campaign never discounts resold stock', async () => {
        seed(null, campaign(), item({ codeVariant: 'netflix-1b' }));

        const result = await flashSaleService.applyToResellerPrice(null, platformVariant, { ownerId: 'owner-1', sellPrice: 50000, costPrice: 40000 });

        expect(result).toEqual({ price: 50000, flash: null });
    });

    test('discounts the sell price and keeps the markup that is left', async () => {
        seed('owner-1', campaign(), item({ codeVariant: 'netflix-1b', discount_type: 'fixed', discount_value: 5000 }));

        const result = await flashSaleService.applyToResellerPrice(null, platformVariant, { ownerId: 'owner-1', sellPrice: 50000, costPrice: 40000 });

        expect(result.price).toBe(45000);
        expect(result.flash.originalPrice).toBe(50000);
        expect(result.flash.savings).toBe(5000);
    });

    test('never sells below the cost the reseller pays the platform', async () => {
        seed('owner-1', campaign(), item({ codeVariant: 'netflix-1b', discount_value: 50 }));

        const result = await flashSaleService.applyToResellerPrice(null, platformVariant, { ownerId: 'owner-1', sellPrice: 50000, costPrice: 40000 });

        // 50% off would be 25000; cost is the hard floor
        expect(result.price).toBe(40000);
    });

    test('no discount when the floor leaves it no cheaper than the sell price', async () => {
        seed('owner-1', campaign(), item({ codeVariant: 'netflix-1b', discount_value: 10 }));

        const result = await flashSaleService.applyToResellerPrice(null, platformVariant, { ownerId: 'owner-1', sellPrice: 40000, costPrice: 40000 });

        expect(result).toEqual({ price: 40000, flash: null });
    });

    test('is unchanged with no owner, with the feature off, or with a sold-out item', async () => {
        seed('owner-1', campaign(), item({ codeVariant: 'netflix-1b' }));
        const args = { ownerId: 'owner-1', sellPrice: 50000, costPrice: 40000 };

        expect((await flashSaleService.applyToResellerPrice(null, platformVariant, { ...args, ownerId: null })).flash).toBeNull();

        settingsService.getSettings.mockResolvedValue({ flashSaleEnabled: false });
        expect((await flashSaleService.applyToResellerPrice(null, platformVariant, args)).flash).toBeNull();

        settingsService.getSettings.mockResolvedValue({ flashSaleEnabled: true });
        seed('owner-1', campaign(), item({ codeVariant: 'netflix-1b', quota: 1, claimed_count: 1 }));
        expect((await flashSaleService.applyToResellerPrice(null, platformVariant, args)).flash).toBeNull();
    });

    test('gates on the reseller role', async () => {
        seed('owner-1', campaign({ applies_to_roles: ['Provider'] }), item({ codeVariant: 'netflix-1b' }));
        roleService.getUserRole.mockResolvedValue('Explorer');

        const result = await flashSaleService.applyToResellerPrice(null, platformVariant, { ownerId: 'owner-1', sellPrice: 50000, costPrice: 40000 });

        expect(result.flash).toBeNull();
        expect(roleService.getUserRole).toHaveBeenCalledWith('owner-1');
    });
});

describe('checkPerUserLimit', () => {
    const flash = { itemId: 'i1', maxQtyPerUser: 2 };

    function mockOrders(ids) {
        TransactionModel.find.mockReturnValue({ select: () => ({ lean: async () => ids.map((id) => ({ _id: id })) }) });
    }

    test('is unlimited without a per-user max', async () => {
        expect(await flashSaleService.checkPerUserLimit({ itemId: 'i1', maxQtyPerUser: null }, 'u1', 5)).toBeNull();
        expect(TransactionModel.find).not.toHaveBeenCalled();
    });

    test('counts only the buyer, scoped to the bot owner, ignoring cancelled and expired orders', async () => {
        mockOrders([]);
        await flashSaleService.checkPerUserLimit(flash, 'u1', 1, { ownerId: 'owner-1' });

        const query = TransactionModel.find.mock.calls[0][0];
        expect(query.user_id).toBe('u1');
        expect(query.ownerId).toBe('owner-1');
        expect(query.isCanceled).toBe(false);
        expect(query.$or).toEqual([{ isSuccess: true }, { expires_at: { $gt: expect.any(Date) } }]);
    });

    test('SINGLE mode scopes to the platform (null owner)', async () => {
        mockOrders([]);
        await flashSaleService.checkPerUserLimit(flash, 'u1', 1);
        expect(TransactionModel.find.mock.calls[0][0].ownerId).toBeNull();
    });

    test('flags an order that would exceed the max', async () => {
        mockOrders(['t1']);
        OrderTransactionItemModel.aggregate.mockResolvedValue([{ total: 2 }]);

        expect(await flashSaleService.checkPerUserLimit(flash, 'u1', 1)).toEqual({ exceeded: true, already: 2, max: 2 });
    });

    test('allows an order that stays within the max', async () => {
        mockOrders(['t1']);
        OrderTransactionItemModel.aggregate.mockResolvedValue([{ total: 1 }]);

        expect(await flashSaleService.checkPerUserLimit(flash, 'u1', 1)).toBeNull();
    });
});
