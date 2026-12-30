process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/utils/redisClient', () => ({ getRedisClient: async () => null }));
jest.mock('../src/database/models/appStateModel', () => ({ findOne: jest.fn(() => ({ lean: async () => null })), findOneAndUpdate: jest.fn(), deleteOne: jest.fn() }));
jest.mock('../src/services/cartCheckoutService', () => ({ quote: jest.fn(), claim: jest.fn(), release: jest.fn(), describe: jest.fn(), label: () => 'N a' }));
jest.mock('../src/services/cartStockService', () => ({ settle: jest.fn(), scheduleCycle: jest.fn() }));
jest.mock('../src/services/cartService', () => ({ subtract: jest.fn(), items: jest.fn() }));
jest.mock('../src/services/transactionService', () => ({ getPendingTransaction: jest.fn(), getUserBalance: jest.fn(), deductBalance: jest.fn(), topUpBalance: jest.fn(), generateTransactionId: jest.fn(), createTransaction: jest.fn(), cancelTransaction: jest.fn() }));
jest.mock('../src/services/orderTransactionItemService', () => ({ createTransactionItems: jest.fn(), getTransactionItems: jest.fn() }));
jest.mock('../src/services/ownerBalanceService', () => ({ validateResellerBalance: jest.fn(), deductForPurchase: jest.fn(), refundForCancelledOrder: jest.fn() }));
jest.mock('../src/services/payment/GatewayResolverService', () => ({ resolveGateway: jest.fn(), resolveGatewayByType: jest.fn() }));
jest.mock('../src/services/settingsService', () => ({ getSettings: jest.fn() }));
jest.mock('../src/services/qrisService', () => ({ generateProductQRIS: jest.fn() }));
jest.mock('../src/services/modeService', () => ({ isMultiMode: () => true, isSingleMode: () => false }));
jest.mock('../src/services/voucherService', () => ({ confirmVoucherUsage: jest.fn() }));
jest.mock('../src/state/voucherState', () => ({ clearUserVoucherState: jest.fn() }));
jest.mock('../src/utils/transactionItemsHelper', () => ({ markFlashSoldCompat: jest.fn(async () => {}) }));
jest.mock('../src/utils/deleteQrisMessage', () => ({ deleteQrisMessage: jest.fn() }));
jest.mock('../src/repositories/TransactionRepository', () => ({ updateOne: jest.fn(), claimDelivery: jest.fn(), releaseDelivery: jest.fn(), completeDelivery: jest.fn(), findByTransactionId: jest.fn() }));
jest.mock('../src/repositories/ProductVariantSnkRepository', () => ({ findByCodeVariant: jest.fn() }));
jest.mock('../src/database/models/productVariantSnkModels', () => ({ findOne: jest.fn() }));
jest.mock('../src/repositories/ProductVariantRepository', () => ({ findByCodeVariant: jest.fn(), findPlatformVariant: jest.fn() }));
jest.mock('../src/repositories/BotUserRepository', () => ({ findByWhatsappId: jest.fn() }));
jest.mock('../src/services/waProductDeliveryService', () => ({ sendRatingPrompt: jest.fn() }));
jest.mock('../src/utils/waNotifications', () => ({ sendNotification: jest.fn(), sendFileNotification: jest.fn() }));

const checkout = require('../src/services/cartCheckoutService');
const tx = require('../src/services/transactionService');
const items = require('../src/services/orderTransactionItemService');
const owner = require('../src/services/ownerBalanceService');
const gateway = require('../src/services/payment/GatewayResolverService');
const settings = require('../src/services/settingsService');
const repo = require('../src/repositories/TransactionRepository');
const notify = require('../src/utils/waNotifications');
const rating = require('../src/services/waProductDeliveryService');
const delivery = require('../src/services/cartDeliveryService');
const pay = require('../src/actions/cartCheckout');
const screenState = require('../src/state/screenState');

const order = {
    ok: true, lines: [{ price: 1000, quantity: 1 }], subtotal: 1000, total: 1000, quantity: 1,
    voucherCode: null, voucherDiscount: 0, resellerCost: 0
};
const sock = { sendMessage: jest.fn(async () => ({ key: { id: 'm' } })) };
const context = () => ({
    from: '628', chat: '628@s.whatsapp.net', isGroup: false, state: { botId: 'b1' }, sock,
    repositoryContext: { botId: 'b1', ownerId: 'o1' },
    reply: jest.fn(async () => {}), sendImage: jest.fn(async () => ({ key: { id: 'qr' } })), canUseInteractive: async () => false
});
const paid = { transactionId: 'TRX-1', _id: 'db1', user_id: '628', chatId: '628@s.whatsapp.net', totalPrice: 3000, cart_lines: [{ productCode: 'a', quantity: 2 }] };
const row = (codeVariant, ...data) => ({ codeVariant, quantity: data.length, product_name: 'Netflix', variant_name: codeVariant, data: data.map(dataStock => ({ dataStock })) });

beforeEach(() => {
    jest.clearAllMocks();
    screenState.clear('628');
    screenState.setScreen('628', 'CART', { shownSubtotal: 1000 });
    settings.getSettings.mockResolvedValue({ cartEnabled: true });
    checkout.quote.mockResolvedValue(order);
    checkout.claim.mockResolvedValue({ ok: true, claimed: [{}] });
    checkout.describe.mockReturnValue({ items: [], cart_lines: [] });
    checkout.release.mockResolvedValue();
    tx.getUserBalance.mockResolvedValue(5000);
    tx.generateTransactionId.mockResolvedValue('TRX-2');
    tx.topUpBalance.mockResolvedValue();
    tx.getPendingTransaction.mockResolvedValue(null);
    owner.validateResellerBalance.mockResolvedValue({ ok: true });
    owner.refundForCancelledOrder.mockResolvedValue();
    gateway.resolveGateway.mockResolvedValue({ useOwnCredentials: true });
    items.getTransactionItems.mockResolvedValue([row('a', 'acc-1', 'acc-2'), row('b', 'acc-3')]);
    repo.claimDelivery.mockResolvedValue('token');
    repo.findByTransactionId.mockResolvedValue(paid);
});

describe('paying', () => {
    test('is refused when the price is above what was shown', async () => {
        checkout.quote.mockResolvedValue({ ...order, subtotal: 1500 });
        await pay.confirmBalance(context());
        expect(checkout.claim).not.toHaveBeenCalled();
    });

    test('is refused while the shop has the cart off', async () => {
        settings.getSettings.mockResolvedValue({});
        await pay.payQris(context());
        expect(checkout.claim).not.toHaveBeenCalled();
    });

    test('gives money and stock back when the order cannot be recorded', async () => {
        checkout.quote.mockResolvedValue({ ...order, resellerCost: 700 });
        tx.createTransaction.mockRejectedValue(new Error('db down'));

        await pay.confirmBalance(context());

        expect(tx.topUpBalance).toHaveBeenCalledWith(expect.anything(), '628', 1000);
        expect(owner.refundForCancelledOrder).toHaveBeenCalledWith('o1', 700, expect.anything());
        expect(checkout.release).toHaveBeenCalled();
    });

    test('refuses resold items the owner cannot cover', async () => {
        checkout.quote.mockResolvedValue({ ...order, resellerCost: 700 });
        owner.validateResellerBalance.mockResolvedValue({ ok: false, message: 'short' });
        const ctx = context();

        await pay.payQris(ctx);

        expect(ctx.reply).toHaveBeenCalledWith('short');
        expect(checkout.claim).not.toHaveBeenCalled();
    });
});

describe('delivery', () => {
    test('sends every variant and asks for one rating', async () => {
        await delivery.fulfil(sock, {}, paid, '2026-01-01 00:00:00');

        const { text } = sock.sendMessage.mock.calls[0][1];
        for (const expected of ['acc-1', 'acc-2', 'acc-3', 'Netflix — a', 'Netflix — b']) expect(text).toContain(expected);
        expect(rating.sendRatingPrompt).toHaveBeenCalledTimes(1);
        expect(repo.completeDelivery).toHaveBeenCalledWith({}, 'TRX-1', 'token');
    });

    test('a delivery someone else holds is left alone', async () => {
        repo.claimDelivery.mockResolvedValue(null);
        await delivery.fulfil(sock, {}, paid, 'now');
        expect(sock.sendMessage).not.toHaveBeenCalled();
    });

    test.each([[4, 0], [5, 1], [6, 0]])('after %i failures the admins are told %i times', async (failures, alerts) => {
        items.getTransactionItems.mockResolvedValue([]);
        repo.findByTransactionId.mockResolvedValue({ ...paid, delivery_failures: failures });

        await expect(delivery.fulfil(sock, {}, paid, 'now')).rejects.toThrow('no items');

        expect(repo.releaseDelivery).toHaveBeenCalledWith({}, 'TRX-1', 'token');
        expect(notify.sendNotification).toHaveBeenCalledTimes(alerts);
    });
});

describe('crypto', () => {
    test('holds the stock for as long as the invoice and asks the crypto gateway', async () => {
        const qris = require('../src/services/qrisService');
        checkout.quote.mockResolvedValue({ ...order, resellerCost: 700 });
        gateway.resolveGatewayByType.mockResolvedValue({ useOwnCredentials: false });
        qris.generateProductQRIS.mockResolvedValue({ qrisImage: Buffer.from('x'), messageText: 'pay', transactionId: 'TRX-C', finalAmount: 1000, paymentMethodCode: 'wolvpay-usdt-bep20' });
        const started = Date.now();

        await pay.payCrypto(context());

        expect(gateway.resolveGatewayByType).toHaveBeenCalledWith('o1', 'wolvpay');
        expect(owner.deductForPurchase).not.toHaveBeenCalled();
        expect(checkout.claim.mock.calls[0][2].expiresAt.getTime() - started).toBeGreaterThan(23 * 3600 * 1000);
        expect(qris.generateProductQRIS).toHaveBeenCalledWith(expect.objectContaining({ gatewayType: 'wolvpay' }));
    });
});
