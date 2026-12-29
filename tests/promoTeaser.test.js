jest.mock('../src/services/flashSaleService', () => ({ listEligibleItems: jest.fn() }));
jest.mock('../src/services/voucherService', () => ({ getAllVouchers: jest.fn() }));

const flashSaleService = require('../src/services/flashSaleService');
const voucherService = require('../src/services/voucherService');
const { getPromoTeaser } = require('../src/services/promoTeaserService');

const ctx = { repositoryContext: { ownerId: 'o1' } };
const item = (discount_type, discount_value, ends_at = '2099-12-30T17:00:00Z') => ({
    item: { discount_type, discount_value },
    campaign: { ends_at }
});
const voucher = (discount_type, discount_value, valid = true) => ({ discount_type, discount_value, isValid: () => valid });

beforeEach(() => {
    flashSaleService.listEligibleItems.mockResolvedValue([]);
    voucherService.getAllVouchers.mockResolvedValue([]);
});

test('says nothing when nothing is running', async () => {
    flashSaleService.listEligibleItems.mockResolvedValue([item('percentage', 10, '2000-01-01T00:00:00Z')]);
    voucherService.getAllVouchers.mockResolvedValue([voucher('fixed', 5000, false)]);

    expect(await getPromoTeaser(ctx)).toEqual({ flash: null, voucher: null });
});

test('names the biggest discount and when that sale ends, in Jakarta time', async () => {
    flashSaleService.listEligibleItems.mockResolvedValue([item('percentage', 5), item('percentage', 10)]);
    voucherService.getAllVouchers.mockResolvedValue([voucher('fixed', 2000), voucher('fixed', 5000)]);

    expect(await getPromoTeaser(ctx)).toEqual({
        flash: '🔥 *Flash Sale* diskon s/d 10%, sampai 31/12 00:00 WIB',
        voucher: expect.stringMatching(/^🎟️ Ada \*voucher\* diskon s\/d Rp\s5\.000 buat kamu$/)
    });
});

test('quotes no figure when percentages and rupiah amounts are mixed', async () => {
    flashSaleService.listEligibleItems.mockResolvedValue([item('percentage', 10), item('fixed', 5000)]);
    voucherService.getAllVouchers.mockResolvedValue([voucher('percentage', 10), voucher('fixed', 5000)]);

    expect(await getPromoTeaser(ctx)).toEqual({
        flash: '🔥 *Flash Sale* sedang berlangsung, sampai 31/12 00:00 WIB',
        voucher: '🎟️ Ada *voucher* diskon buat kamu'
    });
});

test('a failed lookup never breaks the menu', async () => {
    flashSaleService.listEligibleItems.mockRejectedValue(new Error('db'));
    voucherService.getAllVouchers.mockRejectedValue(new Error('db'));

    expect(await getPromoTeaser(ctx)).toEqual({ flash: null, voucher: null });
});
