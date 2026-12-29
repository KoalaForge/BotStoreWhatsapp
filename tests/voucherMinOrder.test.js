process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/state/voucherState', () => ({ getUserVoucherState: jest.fn() }));

const voucherState = require('../src/state/voucherState');
const orderService = require('../src/services/orderService');

beforeEach(() => {
    voucherState.getUserVoucherState.mockResolvedValue({
        voucherCode: 'HEMAT', discountType: 'fixed', discountValue: 5000, minOrderAmount: 100000
    });
});

test('no discount once the order drops below the voucher minimum', async () => {
    const details = await orderService.getVoucherDetails('u1', 50000);

    expect(details).toMatchObject({ voucherCode: null, totalPrice: 50000 });
});

test('discount applies from the minimum upwards', async () => {
    const details = await orderService.getVoucherDetails('u1', 100000);

    expect(details).toMatchObject({ voucherCode: 'HEMAT', totalPrice: 95000 });
});
