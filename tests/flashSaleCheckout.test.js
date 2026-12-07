jest.mock('../src/repositories/FlashSaleRepository', () => ({
    claimQuota: jest.fn(),
    releaseQuota: jest.fn(),
    markSold: jest.fn()
}));
jest.mock('../src/services/flashSaleService', () => ({ checkPerUserLimit: jest.fn() }));
jest.mock('../src/database/models/transactionModels', () => ({ updateOne: jest.fn() }));
jest.mock('../src/services/orderTransactionItemService', () => ({ getTransactionItems: jest.fn() }));
jest.mock('../src/repositories/OrderTransactionItemRepository', () => ({ create: jest.fn() }));
jest.mock('../src/utils/addStocks', () => jest.fn());
jest.mock('../src/repositories/StockRepository', () => ({}));
jest.mock('../src/services/ownerBalanceService', () => ({}));
jest.mock('../src/services/cycleService', () => ({ clearCycleEligibilityForItems: jest.fn() }));

const flashSaleRepository = require('../src/repositories/FlashSaleRepository');
const flashSaleService = require('../src/services/flashSaleService');
const TransactionModel = require('../src/database/models/transactionModels');
const orderTransactionItemService = require('../src/services/orderTransactionItemService');
const orderTransactionItemRepository = require('../src/repositories/OrderTransactionItemRepository');
const flashSaleCheckout = require('../src/utils/flashSaleCheckout');
const transactionItemsHelper = require('../src/utils/transactionItemsHelper');

const flash = {
    itemId: 'i1',
    campaignId: 'c1',
    unitPrice: 40000,
    originalPrice: 50000,
    discountType: 'percentage',
    discountValue: 20,
    maxQtyPerUser: null
};

beforeEach(() => jest.resetAllMocks());

describe('checkShownPrice', () => {
    const snapshot = { shownPrice: 40000, flashSale: flash };

    test('passes when the same flash item still applies at the same price', () => {
        expect(flashSaleCheckout.checkShownPrice(snapshot, { effectivePrice: 40000, flashSale: flash })).toBeNull();
    });

    test('passes when it got cheaper', () => {
        expect(flashSaleCheckout.checkShownPrice(snapshot, { effectivePrice: 35000, flashSale: { ...flash } })).toBeNull();
    });

    test('aborts when the campaign ended (no flash any more, price rose)', () => {
        const message = flashSaleCheckout.checkShownPrice(snapshot, { effectivePrice: 50000, flashSale: null });
        expect(message).toContain('Harga berubah');
    });

    test('aborts when another flash item now applies', () => {
        expect(flashSaleCheckout.checkShownPrice(snapshot, { effectivePrice: 40000, flashSale: { ...flash, itemId: 'other' } })).not.toBeNull();
    });

    test('aborts when the same item is more expensive than shown', () => {
        expect(flashSaleCheckout.checkShownPrice(snapshot, { effectivePrice: 42000, flashSale: flash })).not.toBeNull();
    });

    test('does not enforce a snapshot that carried no flash sale, or none at all', () => {
        expect(flashSaleCheckout.checkShownPrice({ shownPrice: 50000, flashSale: null }, { effectivePrice: 60000, flashSale: null })).toBeNull();
        expect(flashSaleCheckout.checkShownPrice(null, { effectivePrice: 60000, flashSale: null })).toBeNull();
    });
});

describe('claimForOrder', () => {
    const ctx = { repositoryContext: { ownerId: 'owner-1' } };

    test('is a no-op without a flash sale', async () => {
        expect(await flashSaleCheckout.claimForOrder(ctx, { flashSale: null, userId: 'u1', quantity: 2 })).toEqual({ ok: true, claimed: null });
        expect(flashSaleRepository.claimQuota).not.toHaveBeenCalled();
    });

    test('claims the quantity and remembers what it holds', async () => {
        flashSaleService.checkPerUserLimit.mockResolvedValue(null);
        flashSaleRepository.claimQuota.mockResolvedValue({ _id: 'i1' });

        const result = await flashSaleCheckout.claimForOrder(ctx, { flashSale: flash, userId: 'u1', quantity: 2 });

        expect(flashSaleRepository.claimQuota).toHaveBeenCalledWith('i1', 2);
        expect(flashSaleService.checkPerUserLimit).toHaveBeenCalledWith(flash, 'u1', 2, { ownerId: 'owner-1' });
        expect(result).toEqual({ ok: true, claimed: { itemId: 'i1', qty: 2 } });
    });

    test('refuses without claiming when the per-user limit is hit', async () => {
        flashSaleService.checkPerUserLimit.mockResolvedValue({ exceeded: true, already: 2, max: 2 });

        const result = await flashSaleCheckout.claimForOrder(ctx, { flashSale: flash, userId: 'u1', quantity: 1 });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('Maksimal 2');
        expect(flashSaleRepository.claimQuota).not.toHaveBeenCalled();
    });

    test('refuses when the quota ran out between display and payment', async () => {
        flashSaleService.checkPerUserLimit.mockResolvedValue(null);
        flashSaleRepository.claimQuota.mockResolvedValue(null);

        const result = await flashSaleCheckout.claimForOrder(ctx, { flashSale: flash, userId: 'u1', quantity: 1 });

        expect(result.ok).toBe(false);
        expect(result.message).toContain('Kuota flash sale sudah habis');
    });
});

describe('releaseClaim / toItemSnapshot', () => {
    test('releases a held claim and never throws', async () => {
        flashSaleRepository.releaseQuota.mockRejectedValue(new Error('boom'));
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});

        await expect(flashSaleCheckout.releaseClaim({ itemId: 'i1', qty: 3 })).resolves.toBeUndefined();
        expect(flashSaleRepository.releaseQuota).toHaveBeenCalledWith('i1', 3);
        spy.mockRestore();
    });

    test('does nothing without a claim', async () => {
        await flashSaleCheckout.releaseClaim(null);
        expect(flashSaleRepository.releaseQuota).not.toHaveBeenCalled();
    });

    test('maps the payload to the order item shape', () => {
        expect(flashSaleCheckout.toItemSnapshot(flash)).toEqual({
            flashSaleId: 'c1',
            flashSaleItemId: 'i1',
            discountType: 'percentage',
            discountValue: 20
        });
        expect(flashSaleCheckout.toItemSnapshot(null)).toBeNull();
    });
});

describe('transactionItemsHelper flash quota', () => {
    const tx = { _id: 'mongo-1', transactionId: 'INV1' };
    const flashItem = { flash_sale_item_id: 'i1', quantity: 2 };
    const plainItem = { flash_sale_item_id: null, quantity: 1 };

    test('release gives back only flash items, once, flagging the transaction first', async () => {
        orderTransactionItemService.getTransactionItems.mockResolvedValue([flashItem, plainItem]);
        TransactionModel.updateOne.mockResolvedValue({ modifiedCount: 1 });

        await transactionItemsHelper.releaseFlashQuotaCompat({}, tx);

        expect(TransactionModel.updateOne).toHaveBeenCalledWith(
            { _id: 'mongo-1', flash_quota_released: { $ne: true } },
            { $set: { flash_quota_released: true } }
        );
        expect(flashSaleRepository.releaseQuota).toHaveBeenCalledTimes(1);
        expect(flashSaleRepository.releaseQuota).toHaveBeenCalledWith('i1', 2);
    });

    test('release is idempotent: a second caller loses the flag race and does nothing', async () => {
        orderTransactionItemService.getTransactionItems.mockResolvedValue([flashItem]);
        TransactionModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

        await transactionItemsHelper.releaseFlashQuotaCompat({}, tx);

        expect(flashSaleRepository.releaseQuota).not.toHaveBeenCalled();
    });

    test('release skips the flag entirely when no item used a flash sale', async () => {
        orderTransactionItemService.getTransactionItems.mockResolvedValue([plainItem]);

        await transactionItemsHelper.releaseFlashQuotaCompat({}, tx);

        expect(TransactionModel.updateOne).not.toHaveBeenCalled();
    });

    test('one failing release does not block the next item', async () => {
        orderTransactionItemService.getTransactionItems.mockResolvedValue([
            { flash_sale_item_id: 'a', quantity: 1 },
            { flash_sale_item_id: 'b', quantity: 1 }
        ]);
        TransactionModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
        flashSaleRepository.releaseQuota.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce();
        const spy = jest.spyOn(console, 'error').mockImplementation(() => {});

        await transactionItemsHelper.releaseFlashQuotaCompat({}, tx);

        expect(flashSaleRepository.releaseQuota).toHaveBeenCalledTimes(2);
        spy.mockRestore();
    });

    test('mark sold is idempotent through its own flag', async () => {
        orderTransactionItemService.getTransactionItems.mockResolvedValue([flashItem]);
        TransactionModel.updateOne.mockResolvedValueOnce({ modifiedCount: 1 }).mockResolvedValueOnce({ modifiedCount: 0 });

        await transactionItemsHelper.markFlashSoldCompat({}, tx);
        await transactionItemsHelper.markFlashSoldCompat({}, tx);

        expect(TransactionModel.updateOne.mock.calls[0][1]).toEqual({ $set: { flash_sold_recorded: true } });
        expect(flashSaleRepository.markSold).toHaveBeenCalledTimes(1);
        expect(flashSaleRepository.markSold).toHaveBeenCalledWith('i1', 2);
    });
});
