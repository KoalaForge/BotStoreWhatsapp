process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/database/models/cartModel', () => ({ findOne: jest.fn(), updateOne: jest.fn(), deleteOne: jest.fn() }));
jest.mock('../src/database/models/orderTransactionItemsModels', () => ({ updateMany: jest.fn(), find: jest.fn() }));
jest.mock('../src/services/orderService', () => ({ getVoucherDetails: jest.fn(), processOrderStock: jest.fn(), restoreClaimedStock: jest.fn(), finalizeTrackedStock: jest.fn(), isStockUnavailableError: err => err.message === 'No stock available' }));
jest.mock('../src/services/cartPricingService', () => ({ priceCart: jest.fn() }));
jest.mock('../src/utils/flashSaleCheckout', () => ({ claimForOrder: jest.fn(async () => ({ ok: true, claimed: null })), releaseClaim: jest.fn(), toItemSnapshot: () => null }));
jest.mock('../src/services/variantAccessGuard', () => ({ checkPayment: jest.fn(async () => ({ allowed: true })) }));
jest.mock('../src/services/transactionService', () => ({ createPlatformRecord: jest.fn() }));
jest.mock('../src/services/cycleService', () => ({ setCycleEligibilityForItems: jest.fn(), setCycleEligibilityForPlatformItems: jest.fn() }));

const Cart = require('../src/database/models/cartModel');
const ItemModel = require('../src/database/models/orderTransactionItemsModels');
const orderService = require('../src/services/orderService');
const pricing = require('../src/services/cartPricingService');
const flash = require('../src/utils/flashSaleCheckout');
const tx = require('../src/services/transactionService');
const cycle = require('../src/services/cycleService');
const cartService = require('../src/services/cartService');
const checkout = require('../src/services/cartCheckoutService');
const cartStock = require('../src/services/cartStockService');
const { buildOrderMenuText } = require('../src/utils/orderMenuText');
const { resolveTap } = require('../src/utils/callbackIds');

const ctx = { from: '628', state: { botId: 'b1' } };
const stored = items => Cart.findOne.mockReturnValue({ lean: async () => ({ items }) });
const line = (codeVariant, price, extra = {}) => ({
    codeVariant, quantity: 1, price, available: true, isReseller: false, flash: null,
    productName: 'N', variantName: codeVariant, variant: { codeVariant }, product: { code: 'N' }, ...extra
});
const own = line('own', 1000);
const resold = line('res', 1000, { isReseller: true, cost: 900 });
const unit = { unitCost: 100, unitCostSource: 'entered', dataStock: 'x' };

beforeEach(() => jest.clearAllMocks());

describe('cart', () => {
    test('keeps one line per variant and never more than the stock', async () => {
        stored([{ codeVariant: 'a', productCode: 'p', quantity: 2 }]);

        expect(await cartService.add(ctx, { codeVariant: 'a', productCode: 'p', quantity: 2 }, 3)).toEqual({ ok: false, reason: 'stock' });
        expect((await cartService.add(ctx, { codeVariant: 'a', productCode: 'p', quantity: 1 }, 3)).ok).toBe(true);
        expect(Cart.updateOne).toHaveBeenCalledWith({ botId: 'b1', userId: '628' }, { $set: { items: [{ codeVariant: 'a', productCode: 'p', quantity: 3 }] } }, { upsert: true });
    });

    test('holds at most ten variants', async () => {
        stored(Array.from({ length: 10 }, (_, i) => ({ codeVariant: `v${i}`, quantity: 1 })));
        expect(await cartService.add(ctx, { codeVariant: 'new', productCode: 'p', quantity: 1 }, 5)).toEqual({ ok: false, reason: 'full' });
    });

    test('setting a line to zero removes it', async () => {
        stored([{ codeVariant: 'a', quantity: 2 }, { codeVariant: 'b', quantity: 1 }]);
        await cartService.set(ctx, 'a', 0, 9);
        expect(Cart.updateOne.mock.calls[0][1].$set.items).toEqual([{ codeVariant: 'b', quantity: 1 }]);
    });
});

describe('checkout', () => {
    beforeEach(() => {
        stored([{ codeVariant: 'own', quantity: 1 }, { codeVariant: 'res', quantity: 1 }]);
        pricing.priceCart.mockResolvedValue({ lines: [own, resold], total: 2000 });
        orderService.getVoucherDetails.mockResolvedValue({ voucherCode: 'V', voucherDiscount: 600 });
    });

    test('a voucher takes no more from a resold line than its markup', async () => {
        expect(await checkout.quote(ctx)).toMatchObject({ ok: true, voucherDiscount: 400, total: 1600, resellerCost: 900 });
    });

    test('records each variant, the wholesale cost and only the markup on resold lines', async () => {
        const order = await checkout.quote(ctx);
        const record = checkout.describe(order, [{ line: own, stockItems: [unit] }, { line: resold, stockItems: [unit] }]);

        expect(record).toMatchObject({ productCode: 'own', orderQuantity: 2, reseller_cost: 900, profit: (1000 - 100 - 300) + 0 });
        expect(record.cart_lines.map(l => l.totalPrice)).toEqual([700, 900]);
        expect(record.items.map(item => item.costPrice)).toEqual([null, 900]);
    });

    test('claims all lines or none', async () => {
        orderService.processOrderStock.mockResolvedValueOnce({ stockItems: [unit] }).mockRejectedValueOnce(new Error('No stock available'));

        const held = await checkout.claim(ctx, { lines: [own, resold] }, {});

        expect(held.ok).toBe(false);
        expect(orderService.restoreClaimedStock).toHaveBeenCalledWith(ctx, { stockItems: [unit], isReseller: false });
    });

    test('a sold out flash slot releases everything', async () => {
        orderService.processOrderStock.mockResolvedValue({ stockItems: [unit] });
        flash.claimForOrder.mockResolvedValueOnce({ ok: false, message: 'habis' });

        expect(await checkout.claim(ctx, { lines: [own] }, {})).toEqual({ ok: false, message: 'habis' });
        expect(orderService.restoreClaimedStock).toHaveBeenCalled();
    });
});

describe('resold lines after payment', () => {
    const items = [
        { _id: 'i1', codeVariant: 'own', quantity: 1, cost_price: null, data: [unit] },
        { _id: 'i2', codeVariant: 'res', quantity: 2, cost_price: 900, data: [unit, unit] }
    ];
    const transaction = { _id: 'o1', transactionId: 'TRX-1', ownerId: 'own1', cart_lines: [{}], chatId: '628', messageId: '1' };

    test('are booked as a platform order holding their stock', async () => {
        tx.createPlatformRecord.mockResolvedValue({ _id: 'p1', transactionId: 'PLT-1' });
        ItemModel.find.mockReturnValue({ lean: async () => [{ _id: 'pi2', codeVariant: 'res' }] });

        await cartStock.settle({}, transaction, items);
        await cartStock.scheduleCycle({}, transaction, items, { _id: 'p1' });

        expect(tx.createPlatformRecord.mock.calls[0][0]).toMatchObject({ transactionId: 'TRX-1', totalPrice: 1800, orderQuantity: 2, orderChannel: 'whatsapp' });
        expect(orderService.finalizeTrackedStock.mock.calls.map(c => [c[1].isReseller, c[1].transactionId, c[1].orderItemId]))
            .toEqual([[false, 'TRX-1', 'i1'], [true, 'PLT-1', 'pi2']]);
        expect(cycle.setCycleEligibilityForPlatformItems).toHaveBeenCalledWith('p1', expect.any(Date));
    });
});

describe('order screen', () => {
    test('offers the cart only when the shop turned it on', () => {
        expect(Object.values(buildOrderMenuText({}).actionMap)).not.toContain('add-to-cart');
        expect(Object.values(buildOrderMenuText({ cartEnabled: true }).actionMap)).toContain('add-to-cart');
    });

    test('cart taps become the typed input of the screen they belong to', () => {
        const { actionMap } = buildOrderMenuText({ cartEnabled: true });
        const number = Object.keys(actionMap).find(n => actionMap[n] === 'add-to-cart');

        expect(resolveTap('order:cart', 'ORDER_CONFIRM', { actionMap })).toEqual({ text: number });
        expect(resolveTap('cart:2:3', 'CART')).toEqual({ text: 'ubah 2 3' });
        expect(resolveTap('cart:2:3', null)).toEqual({ stale: true });
        expect(resolveTap('menu:cart', null)).toEqual({ text: 'keranjang' });
    });
});

describe('sales counts', () => {

    test('see every variant of a cart order', () => {
        const { soldLines } = require('../src/utils/soldLines');
        expect(soldLines({ productCode: 'res' })[0].$match.$and[0].$or).toContainEqual({ 'cart_lines.productCode': 'res' });
    });
});
