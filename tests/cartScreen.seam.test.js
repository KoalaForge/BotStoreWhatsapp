process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/utils/redisClient', () => ({ getRedisClient: async () => null }));
jest.mock('../src/database/models/appStateModel', () => ({ findOne: jest.fn(() => ({ lean: async () => null })), findOneAndUpdate: jest.fn(), deleteOne: jest.fn() }));
jest.mock('../src/services/payment/cryptoAvailabilityService', () => ({ isEnabledForOwner: jest.fn(async () => false) }));
jest.mock('../src/services/cartService', () => ({ items: jest.fn(), set: jest.fn(async () => ({ ok: true })), clear: jest.fn(), add: jest.fn() }));
jest.mock('../src/services/cartPricingService', () => ({ priceCart: jest.fn(), resolveLine: jest.fn() }));
jest.mock('../src/services/cartCheckoutService', () => ({ applyVoucher: jest.fn(), quote: jest.fn() }));
jest.mock('../src/actions/cartCheckout', () => ({ payQris: jest.fn(), payCrypto: jest.fn(), reviewBalance: jest.fn(), confirmBalance: jest.fn() }));
jest.mock('../src/services/settingsService', () => ({ getSettings: jest.fn() }));
jest.mock('../src/state/voucherState', () => ({ clearUserVoucherState: jest.fn(), updateUserVoucherState: jest.fn() }));
jest.mock('../src/utils/replyMaybeButtons', () => ({ replyMaybeButtons: jest.fn(async (ctx, text) => ctx.reply(text)) }));

const cartService = require('../src/services/cartService');
const pricing = require('../src/services/cartPricingService');
const checkout = require('../src/services/cartCheckoutService');
const pay = require('../src/actions/cartCheckout');
const settings = require('../src/services/settingsService');
const cart = require('../src/actions/cartActions');
const screenState = require('../src/state/screenState');

const context = () => ({ from: '628', isGroup: false, reply: jest.fn(async () => {}), canUseInteractive: async () => false });
const line = { codeVariant: 'a', productName: 'Netflix', variantName: '1 Bulan', quantity: 2, price: 1000, available: true, product: { code: 'net' } };

beforeEach(() => {
    jest.clearAllMocks();
    screenState.clear('628');
    settings.getSettings.mockResolvedValue({ cartEnabled: true });
    cartService.items.mockResolvedValue([line]);
    pricing.priceCart.mockResolvedValue({ lines: [line], total: 2000 });
    checkout.applyVoucher.mockResolvedValue({ voucherCode: null, voucherDiscount: 0, total: 2000 });
});

test('numbers the actions and remembers what was shown', async () => {
    const ctx = context();
    await cart.show(ctx);

    expect(ctx.reply.mock.calls[0][0]).toContain('> *Keranjang Kamu*');
    expect(ctx.reply.mock.calls[0][0]).toContain('*1. Produk:* Netflix\n*Variasi:* 1 Bulan');
    await cart.select(ctx, 1);
    await cart.select(ctx, 2);
    expect(pay.payQris).toHaveBeenCalled();
    expect(pay.reviewBalance).toHaveBeenCalled();
    expect(screenState.getScreen('628')).toMatchObject({ screen: 'CART', shownSubtotal: 2000 });
});

test('changes a line by its number', async () => {
    const ctx = context();
    await cart.show(ctx);
    pricing.resolveLine.mockResolvedValue({ stock: 5 });

    await cart.changeLine(ctx, 1, 3);

    expect(cartService.set).toHaveBeenCalledWith(ctx, 'a', 3, 5);
});

test('stays closed while the shop has it off', async () => {
    settings.getSettings.mockResolvedValue({ cartEnabled: false });
    const ctx = context();

    await cart.show(ctx);

    expect(ctx.reply).toHaveBeenCalledWith('Keranjang tidak tersedia.');
    expect(cartService.items).not.toHaveBeenCalled();
});

test('the cart offers crypto when the shop has it on', async () => {
    require('../src/services/payment/cryptoAvailabilityService').isEnabledForOwner.mockResolvedValueOnce(true);
    const ctx = context();
    await cart.show(ctx);

    expect(ctx.reply.mock.calls.at(-1)[0]).toContain('Bayar Crypto');
});

test('seller notes can be written from the cart and show on it', async () => {
    const notes = require('../src/state/buyerNotesState');
    const handler = require('../src/actions/handleBuyerNotes');
    checkout.applyVoucher.mockResolvedValue({ voucherCode: null, voucherDiscount: 0, total: 2000 });
    const ctx = context();
    await cart.show(ctx);
    const number = Object.entries(screenState.getScreen('628').actionMap).find(([, action]) => action === 'notes')[0];

    await cart.select(ctx, Number(number));
    expect(await notes.isAwaitingNotes('628')).toBe(true);
    ctx.message = 'email: a@b.c';
    await handler.handleBuyerNotesInput(ctx);

    expect(ctx.reply.mock.calls.at(-1)[0]).toContain('_"email: a@b.c"_');
    await notes.clearBuyerNotes('628');
});
