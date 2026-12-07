process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/middleware/waAuth', () => ({ requireAdmin: jest.fn().mockResolvedValue(true) }));
jest.mock('../src/utils/featureFlags', () => ({
    isFeatureEnabled: jest.fn().mockResolvedValue(true),
    isFlashSaleEnabled: jest.fn().mockResolvedValue(true)
}));
jest.mock('../src/services/modeService', () => ({ isSingleMode: () => false, isMultiMode: () => true }));
jest.mock('../src/repositories/FlashSaleRepository', () => ({
    claimQuota: jest.fn(),
    releaseQuota: jest.fn(),
    markSold: jest.fn()
}));

const flashSaleRepository = require('../src/repositories/FlashSaleRepository');
const flashSaleService = require('../src/services/flashSaleService');
const transactionService = require('../src/services/transactionService');
const qrisService = require('../src/services/qrisService');
const orderService = require('../src/services/orderService');
const orderTransactionItemService = require('../src/services/orderTransactionItemService');
const ownerBalanceService = require('../src/services/ownerBalanceService');
const resellerState = require('../src/state/resellerState');
const buyerNotesState = require('../src/state/buyerNotesState');
const voucherState = require('../src/state/voucherState');
const screenState = require('../src/state/screenState');
const variantAccessGuard = require('../src/services/variantAccessGuard');
const cycleService = require('../src/services/cycleService');
const gatewayResolverService = require('../src/services/payment/GatewayResolverService');
const transactionItemsHelper = require('../src/utils/transactionItemsHelper');
const productVariantSnkModel = require('../src/database/models/productVariantSnkModels');
const botUserModel = require('../src/database/models/botUserModels');
const waProductDeliveryService = require('../src/services/waProductDeliveryService');
const payWithQris = require('../src/actions/payWithQris');
const confirmPayBalance = require('../src/actions/confirmPayBalance');

const FLASH = {
    itemId: 'i1',
    campaignId: 'c1',
    unitPrice: 40000,
    originalPrice: 50000,
    savings: 10000,
    savingsPercentage: 20,
    discountType: 'percentage',
    discountValue: 20,
    maxQtyPerUser: null,
    endsAt: new Date(Date.now() + 3600 * 1000)
};

let ctx;
let order;      // what resolveOrderContext returns
let snapshot;   // what the buyer was shown
let created;

function arrange({ isReseller = false, flashSale = FLASH, price = 40000, markupPerUnit = 0, shown = undefined } = {}) {
    created = { items: null, events: [] };
    const stockItems = [{ _id: 's1', codeVariant: 'canva-1b', dataStock: 'acc', profit: 0 }];
    const total = { voucherCode: null, voucherDiscount: 0, totalPrice: price };

    order = {
        product: { code: 'P', name: 'P' },
        variant: { codeVariant: 'canva-1b', ownerId: isReseller ? null : 'owner-1', price: 50000 },
        effectivePrice: price,
        flashSale,
        isReseller,
        markupPerUnit,
        displayVariantName: 'V'
    };
    snapshot = shown === undefined ? { shownPrice: price, flashSale } : shown;

    jest.spyOn(orderService, 'parseOrderFromMessage').mockReturnValue({ orderAmount: 1, productName: 'P', variantName: 'V', price });
    jest.spyOn(orderService, 'resolveOrderContext').mockImplementation(async () => order);
    jest.spyOn(orderService, 'calculateOrderTotal').mockResolvedValue(total);
    jest.spyOn(orderService, 'getVoucherDetails').mockResolvedValue(total);
    jest.spyOn(orderService, 'processOrderStock').mockImplementation(async () => {
        created.events.push('stock');
        return { dataStock: 'acc', profit: 0, stockItems, totalProcessed: 1 };
    });
    jest.spyOn(orderService, 'finalizeTrackedStock').mockResolvedValue();
    jest.spyOn(orderService, 'restoreClaimedStock').mockImplementation(async () => { created.events.push('restore-stock'); });
    jest.spyOn(transactionService, 'getPendingTransaction').mockResolvedValue(null);
    jest.spyOn(transactionService, 'getUserBalance').mockResolvedValue(10_000_000);
    jest.spyOn(transactionService, 'deductBalance').mockImplementation(async () => { created.events.push('deduct'); return 1; });
    jest.spyOn(transactionService, 'generateTransactionId').mockResolvedValue('INV1');
    jest.spyOn(transactionService, 'createTransaction').mockImplementation(async (_c, data) => ({ ...data, _id: 'mongo-1' }));
    jest.spyOn(transactionService, 'createPlatformRecord').mockResolvedValue(null);
    jest.spyOn(transactionService, 'updatePlatformReference').mockResolvedValue();
    jest.spyOn(orderTransactionItemService, 'createTransactionItems').mockImplementation(async (_c, _id, items) => { created.items = items; return []; });
    jest.spyOn(ownerBalanceService, 'validateResellerBalance').mockResolvedValue({ ok: true });
    jest.spyOn(ownerBalanceService, 'deductForPurchase').mockResolvedValue({ newBalance: 1 });
    jest.spyOn(resellerState, 'getResellerOrder').mockResolvedValue(null);
    jest.spyOn(resellerState, 'clearResellerOrder').mockResolvedValue();
    jest.spyOn(buyerNotesState, 'getAppliedNotes').mockResolvedValue(null);
    jest.spyOn(voucherState, 'clearUserVoucherState').mockResolvedValue();
    jest.spyOn(screenState, 'getScreen').mockReturnValue(snapshot ? { ...snapshot } : null);
    jest.spyOn(screenState, 'clear').mockReturnValue();
    jest.spyOn(variantAccessGuard, 'checkPayment').mockResolvedValue({ allowed: true });
    jest.spyOn(cycleService, 'setCycleEligibilityByTransactionId').mockResolvedValue();
    jest.spyOn(cycleService, 'setCycleEligibilityForPlatformItems').mockResolvedValue();
    jest.spyOn(gatewayResolverService, 'resolveGateway').mockResolvedValue({ useOwnCredentials: false });
    jest.spyOn(productVariantSnkModel, 'findOne').mockResolvedValue(null);
    jest.spyOn(botUserModel, 'findOne').mockResolvedValue(null);
    jest.spyOn(waProductDeliveryService, 'deliverProductToCustomer').mockResolvedValue();
    jest.spyOn(transactionItemsHelper, 'markFlashSoldCompat').mockResolvedValue();
    jest.spyOn(flashSaleService, 'checkPerUserLimit').mockResolvedValue(null);
    jest.spyOn(qrisService, 'generateProductQRIS').mockImplementation(async () => {
        created.events.push('qris');
        return {
            qrisImage: Buffer.from('x'), transactionId: 'INV1', messageText: 'm', formattedDate: 'd', formattedDateFile: 'f',
            gatewayFee: 0, finalAmount: price, paymentMethodCode: 'qris', gatewayReference: 'r', expiresAt: new Date(), feePaidBy: 'merchant'
        };
    });

    flashSaleRepository.claimQuota.mockReset().mockImplementation(async () => { created.events.push('claim'); return { _id: 'i1' }; });
    flashSaleRepository.releaseQuota.mockReset().mockImplementation(async () => { created.events.push('release'); });

    ctx = {
        from: 'u1',
        chat: 'c1',
        jid: 'u1',
        sock: {},
        session: { lastOrderMessage: 'm' },
        pricingService: {},
        repositoryContext: { botId: 'b', ownerId: 'owner-1', mode: 'MULTI' },
        reply: jest.fn().mockResolvedValue({ key: {} }),
        sendImage: jest.fn().mockResolvedValue({ key: {} }),
        deleteMessage: jest.fn()
    };
}

afterEach(() => jest.restoreAllMocks());

const flows = [
    ['QRIS', () => payWithQris(ctx), 'qris'],
    ['balance', () => confirmPayBalance(ctx), 'deduct']
];

describe.each(flows)('%s checkout', (_name, run, moneyEvent) => {
    describe.each([['normal product', false], ['resold platform variant', true]])('%s', (_label, isReseller) => {
        const markup = isReseller ? 5000 : 0;

        test('claims the flash quota after stock and before any money moves or a QRIS exists', async () => {
            arrange({ isReseller, markupPerUnit: markup });
            await run();

            expect(flashSaleRepository.claimQuota).toHaveBeenCalledWith('i1', 1);
            expect(created.events.indexOf('stock')).toBeLessThan(created.events.indexOf('claim'));
            expect(created.events.indexOf('claim')).toBeLessThan(created.events.indexOf(moneyEvent));
            expect(flashSaleRepository.releaseQuota).not.toHaveBeenCalled();
        });

        test('records the flash snapshot on the order item so the transaction owns the quota', async () => {
            arrange({ isReseller, markupPerUnit: markup });
            await run();

            expect(created.items[0].unitPrice).toBe(40000);
            expect(created.items[0].flashSale).toEqual({
                flashSaleId: 'c1', flashSaleItemId: 'i1', discountType: 'percentage', discountValue: 20
            });
        });

        test('stays out of flash sale entirely when no flash price applies', async () => {
            arrange({ isReseller, markupPerUnit: markup, flashSale: null, price: 50000 });
            await run();

            expect(flashSaleRepository.claimQuota).not.toHaveBeenCalled();
            expect(created.items[0].flashSale).toBeNull();
        });

        test('refuses to charge more than the flash price shown when the campaign ended', async () => {
            // buyer saw 40000 flash; now resolves to 50000 with no flash
            arrange({ isReseller, markupPerUnit: markup, flashSale: null, price: 50000, shown: { shownPrice: 40000, flashSale: FLASH } });
            await run();

            expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('Harga berubah'));
            expect(orderService.processOrderStock).not.toHaveBeenCalled();
            expect(flashSaleRepository.claimQuota).not.toHaveBeenCalled();
        });

        test('gives the stock back and stops when the quota ran out', async () => {
            arrange({ isReseller, markupPerUnit: markup });
            flashSaleRepository.claimQuota.mockResolvedValue(null);
            await run();

            expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('Kuota flash sale sudah habis'));
            expect(orderService.restoreClaimedStock).toHaveBeenCalledTimes(1);
            expect(created.events).not.toContain(moneyEvent);
            expect(created.items).toBeNull();
        });

        test('stops before claiming when the per-user limit is reached', async () => {
            arrange({ isReseller, markupPerUnit: markup });
            flashSaleService.checkPerUserLimit.mockResolvedValue({ exceeded: true, already: 2, max: 2 });
            await run();

            expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('Batas pembelian'));
            expect(flashSaleRepository.claimQuota).not.toHaveBeenCalled();
            expect(orderService.restoreClaimedStock).toHaveBeenCalledTimes(1);
        });

        test('releases the quota and the stock when the order fails after the claim', async () => {
            arrange({ isReseller, markupPerUnit: markup });
            orderTransactionItemService.createTransactionItems.mockRejectedValue(new Error('db down'));
            jest.spyOn(console, 'error').mockImplementation(() => {});
            await run();

            expect(flashSaleRepository.releaseQuota).toHaveBeenCalledWith('i1', 1);
            expect(orderService.restoreClaimedStock).toHaveBeenCalledTimes(1);
        });
    });
});

describe('payment timing', () => {
    test('QRIS leaves the flash sale as claimed (not sold) until the payment arrives', async () => {
        arrange();
        await payWithQris(ctx);

        expect(flashSaleRepository.markSold).not.toHaveBeenCalled();
        expect(transactionItemsHelper.markFlashSoldCompat).not.toHaveBeenCalled();
    });

    test('balance payment records the flash sale as sold right away', async () => {
        arrange();
        await confirmPayBalance(ctx);

        expect(transactionItemsHelper.markFlashSoldCompat).toHaveBeenCalledTimes(1);
        expect(flashSaleRepository.releaseQuota).not.toHaveBeenCalled();
    });

    test('a failure recording the sale never fails a paid balance order', async () => {
        arrange();
        transactionItemsHelper.markFlashSoldCompat.mockRejectedValue(new Error('boom'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await confirmPayBalance(ctx);

        expect(flashSaleRepository.releaseQuota).not.toHaveBeenCalled();
        expect(orderService.restoreClaimedStock).not.toHaveBeenCalled();
    });

    test('balance payment releases the quota when the balance deduction fails', async () => {
        arrange();
        transactionService.deductBalance.mockRejectedValue(new Error('insufficient'));
        jest.spyOn(console, 'error').mockImplementation(() => {});
        await confirmPayBalance(ctx);

        expect(flashSaleRepository.releaseQuota).toHaveBeenCalledWith('i1', 1);
        expect(orderService.restoreClaimedStock).toHaveBeenCalledTimes(1);
    });
});
