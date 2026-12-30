process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/services/payment/cryptoAvailabilityService', () => ({ isEnabledForOwner: jest.fn(async () => false) }));
jest.mock('../src/services/voucherService', () => ({ validateAndApplyVoucher: jest.fn() }));
jest.mock('../src/state/voucherState', () => ({
    getUserVoucherState: jest.fn(),
    setUserVoucherState: jest.fn(async () => {}),
    updateUserVoucherState: jest.fn(async () => {}),
    clearUserVoucherState: jest.fn(async () => {})
}));
jest.mock('../src/actions/showPesanan', () => jest.fn(async () => {}));

const voucherService = require('../src/services/voucherService');
const voucherState = require('../src/state/voucherState');
const screenState = require('../src/state/screenState');
const showPesanan = require('../src/actions/showPesanan');
const handleVoucherCodeInput = require('../src/actions/voucherCodeInput');
const handleRemoveVoucher = require('../src/actions/removeVoucher');

const USER = '6281234567890';
const newCtx = () => ({ from: USER, reply: jest.fn(async () => {}) });

beforeEach(() => {
    jest.clearAllMocks();
    screenState.clear(USER);
    screenState.setScreen(USER, 'ORDER_CONFIRM', { variantCode: 'V-A', orderQuantity: 3 });
});

test('applying a voucher keeps the chosen quantity', async () => {
    voucherState.getUserVoucherState.mockResolvedValue({
        awaitingVoucherCode: true, variantCode: 'V-A', orderAmount: 150000
    });
    voucherService.validateAndApplyVoucher.mockResolvedValue({
        isValid: true, voucherCode: 'HEMAT', discountAmount: 5000, discountType: 'fixed', discountValue: 5000
    });

    await handleVoucherCodeInput(newCtx(), 'HEMAT');

    expect(voucherService.validateAndApplyVoucher).toHaveBeenCalledWith(expect.anything(), 'HEMAT', 150000);
    expect(showPesanan).toHaveBeenCalledWith(expect.anything(), 3);
});

test('removing a voucher keeps the chosen quantity', async () => {
    voucherState.getUserVoucherState.mockResolvedValue({ voucherCode: 'HEMAT', variantCode: 'V-A' });

    await handleRemoveVoucher(newCtx());

    expect(showPesanan).toHaveBeenCalledWith(expect.anything(), 3);
});
