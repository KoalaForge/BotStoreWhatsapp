process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

const mockPost = jest.fn();
jest.mock('axios', () => ({ create: () => ({ post: mockPost, get: jest.fn() }), get: jest.fn(), post: jest.fn() }));
jest.mock('../src/database/models/paymentMethodModel', () => ({ findOne: jest.fn() }));
jest.mock('../src/database/models/paymentGatewayModel', () => ({ findOne: jest.fn() }));
jest.mock('../src/database/models/userPaymentGatewayModel', () => ({ findOne: jest.fn() }));
jest.mock('../src/database/models/cryptoPaymentModel', () => ({ create: jest.fn() }));
jest.mock('../src/services/payment/utils/qrCodeGenerator', () => ({ isQrisOverlayEnabled: jest.fn(async () => false), generateQRCodeWithTemplate: jest.fn() }));
jest.mock('../src/services/modeService', () => ({ isMultiMode: () => true, isSingleMode: () => false }));
jest.mock('../src/services/transactionService', () => ({ generateTransactionId: jest.fn(async () => 'TRX-C') }));
jest.mock('../src/services/settingsService', () => ({ getSettings: jest.fn(async () => ({})) }));
jest.mock('../src/repositories/TransactionRepository', () => ({}));

const PaymentMethod = require('../src/database/models/paymentMethodModel');
const PaymentGateway = require('../src/database/models/paymentGatewayModel');
const UserPaymentGateway = require('../src/database/models/userPaymentGatewayModel');
const CryptoPayment = require('../src/database/models/cryptoPaymentModel');
const resolver = require('../src/services/payment/GatewayResolverService');
const { resolveCollectingGateway } = require('../src/services/payment/settlementGateway');
const availability = require('../src/services/payment/cryptoAvailabilityService');
const qrisService = require('../src/services/qrisService');
const { buildOrderMenuItems } = require('../src/utils/orderMenuText');
const { orderActionToCallback } = require('../src/utils/callbackIds');

const lean = value => ({ lean: async () => value });
const method = { code: 'wolvpay-usdt-bep20', min_amount: 1000, configuration: { coin: 'bep20_usdt', gateway_fee_percent: 1, platform_margin_percent: 0 } };

jest.setTimeout(30000);

beforeEach(() => {
    jest.clearAllMocks();
    availability.clearCache();
    PaymentMethod.findOne.mockReturnValue(lean(method));
    PaymentGateway.findOne.mockReturnValue(lean({ slug: 'wolvpay', credentials: { api_key: 'k' }, is_active: true }));
    UserPaymentGateway.findOne.mockReturnValue(lean({ gateway_type: 'wolvpay', use_own_credentials: false }));
});

test('crypto shows only where the platform and the shop both turned it on', async () => {
    expect(await availability.isEnabledForOwner('o1')).toBe(true);
    availability.clearCache();
    UserPaymentGateway.findOne.mockReturnValue(lean(null));
    expect(await availability.isEnabledForOwner('o1')).toBe(false);
});

test('a shop with crypto on still gets its QRIS gateway for QRIS', async () => {
    UserPaymentGateway.findOne.mockReturnValue(lean(null));
    await resolver.resolveGateway('o1').catch(() => {});

    expect(UserPaymentGateway.findOne).toHaveBeenCalledWith(expect.objectContaining({ gateway_type: { $nin: ['wolvpay'] } }));
});

test('a crypto payment is collected by the crypto gateway', async () => {
    UserPaymentGateway.findOne.mockReturnValue(lean({ gateway_type: 'wolvpay', use_own_credentials: false }));

    const resolved = await resolveCollectingGateway('o1', 'wolvpay-usdt-bep20');

    expect(resolved.paymentMethodCode).toBe('wolvpay-usdt-bep20');
    expect(resolved.useOwnCredentials).toBe(false);
});

test('writes the invoice before showing the coin amount and address', async () => {
    mockPost.mockResolvedValue({ data: { success: true, data: { invoice_id: 'inv1', coin_amount: 1.23, coin_address: '0xabc', expires_at: '2030-01-01 00:00:00' } } });

    const payment = await qrisService.generateProductQRIS({
        ctx: { from: '628', repositoryContext: { ownerId: 'o1' } },
        totalAmount: 20000, orderAmount: 1, price: 20000, productName: 'N', gatewayType: 'wolvpay'
    });

    expect(CryptoPayment.create).toHaveBeenCalledWith(expect.objectContaining({ transaction_id: 'TRX-C', invoice_id: 'inv1', base_amount: 20000 }));
    expect(payment).toMatchObject({ finalAmount: 20000, gatewayFee: 0, feePaidBy: 'customer', paymentMethodCode: 'wolvpay-usdt-bep20', gatewayReference: 'inv1' });
    for (const text of ['1.23', '0xabc', 'USDT (BEP20)', '20.203']) expect(payment.messageText).toContain(text);
    expect(payment.expiresAt.toISOString()).toBe('2030-01-01T00:00:00.000Z');
});

test('the order menu offers crypto only when it is on', () => {
    expect(buildOrderMenuItems({}).map(item => item.action)).not.toContain('pay-with-crypto');
    expect(buildOrderMenuItems({ cryptoEnabled: true }).map(item => item.action)).toContain('pay-with-crypto');
    expect(orderActionToCallback('pay-with-crypto')).toBe('order:crypto');
});
