process.env.BOT_TOKEN_ENCRYPTION_KEY = process.env.BOT_TOKEN_ENCRYPTION_KEY || 'a'.repeat(64);

jest.mock('../src/repositories/TransactionRepository', () => ({ updateOne: jest.fn(), claimDelivery: jest.fn(async () => 'token'), releaseDelivery: jest.fn(), completeDelivery: jest.fn(), findByTransactionId: jest.fn() }));
jest.mock('../src/repositories/ProductVariantSnkRepository', () => ({ findByCodeVariant: jest.fn() }));
jest.mock('../src/repositories/ProductVariantRepository', () => ({ findByCodeVariant: jest.fn(), findPlatformVariant: jest.fn() }));
jest.mock('../src/repositories/BotUserRepository', () => ({ findByWhatsappId: jest.fn(async () => ({ name: 'Budi' })) }));
jest.mock('../src/database/models/productVariantSnkModels', () => ({ findOne: jest.fn() }));
jest.mock('../src/services/orderTransactionItemService', () => ({ getTransactionItems: jest.fn() }));
jest.mock('../src/services/pricingService', () => ({ getApplicableTier: jest.fn() }));
jest.mock('../src/services/ownerBalanceService', () => ({ getAvailableBalance: jest.fn(async () => 70000) }));
jest.mock('../src/services/voucherService', () => ({ confirmVoucherUsage: jest.fn() }));
jest.mock('../src/state/voucherState', () => ({ clearUserVoucherState: jest.fn() }));
jest.mock('../src/services/cartStockService', () => ({ settle: jest.fn(), scheduleCycle: jest.fn() }));
jest.mock('../src/services/cartService', () => ({ subtract: jest.fn() }));
jest.mock('../src/services/waProductDeliveryService', () => ({ sendRatingPrompt: jest.fn() }));
jest.mock('../src/utils/waNotifications', () => ({ sendNotification: jest.fn(), sendFileNotification: jest.fn() }));

const repo = require('../src/repositories/TransactionRepository');
const items = require('../src/services/orderTransactionItemService');
const snk = require('../src/repositories/ProductVariantSnkRepository');
const platformSnk = require('../src/database/models/productVariantSnkModels');
const variants = require('../src/repositories/ProductVariantRepository');
const pricing = require('../src/services/pricingService');
const notify = require('../src/utils/waNotifications');
const delivery = require('../src/services/cartDeliveryService');

const sock = { sendMessage: jest.fn(async () => ({})) };
const item = (codeVariant, name, price, data, extra = {}) => ({
    codeVariant, product_name: name, variant_name: `${name} 1 Bulan`, unit_price: price,
    quantity: data.length, data: data.map(dataStock => ({ dataStock })), ...extra
});
const order = {
    transactionId: 'TRX-1', _id: 'db1', user_id: '628', chatId: '628@s', ownerId: 'o1',
    totalPrice: 38000, voucherCode: 'HEMAT', voucherDiscount: 2000, payment_method_code: 'balance',
    buyer_notes: 'email saya a@b.c', balance_deducted: true,
    cart_lines: [{ productCode: 'net', quantity: 2, totalPrice: 28000 }, { productCode: 'spo', quantity: 1, totalPrice: 10000 }]
};

async function deliver(rows, transaction = order, options = { newBalance: 5000 }) {
    repo.findByTransactionId.mockResolvedValue(transaction);
    items.getTransactionItems.mockResolvedValue(rows);
    await delivery.fulfil(sock, {}, transaction, '2026-01-02 10:30:00', options);
    return {
        customer: sock.sendMessage.mock.calls.map(c => c[1]),
        admin: notify.sendNotification.mock.calls[0][1]
    };
}

beforeEach(() => {
    jest.clearAllMocks();
    snk.findByCodeVariant.mockResolvedValue({ termsAndConditions: 'jangan ganti password' });
    platformSnk.findOne.mockResolvedValue({ warrantyTerms: 'garansi 30 hari' });
    variants.findByCodeVariant.mockResolvedValue({ codeVariant: 'net' });
    variants.findPlatformVariant.mockResolvedValue({ codeVariant: 'spo' });
    pricing.getApplicableTier.mockImplementation((_v, qty) => (qty >= 2 ? { min_qty: 2 } : null));
});

const rows = [
    item('net', 'Netflix', 15000, ['acc-1', 'acc-2']),
    item('spo', 'Spotify', 10000, ['acc-3'], { cost_price: 7000 })
];

test('the buyer gets the same receipt a single purchase gets, per item', async () => {
    const { customer } = await deliver(rows);

    expect(customer).toHaveLength(1);
    const { text } = customer[0];
    expect(text).toMatch(/^> \*Pembayaran Berhasil\*/);
    for (const expected of [
        '*ID:* `TRX-1`', '*Produk:* Netflix\n*Variasi:* Netflix 1 Bulan\n*Jumlah:* 2x', '*Produk:* Spotify',
        '*Subtotal:* Rp 40.000', '*Voucher (HEMAT):* -Rp 2.000', '*Total Bayar:* Rp 38.000',
        '*Metode:* Saldo', '*Saldo Sisa:* Rp 5.000', '*Tanggal:* 02 Jan 2026, 10:30 WIB',
        '*Data Pembelian*', 'acc-1', 'acc-3', 'jangan ganti password', 'garansi 30 hari',
        'bukti pembelian untuk klaim garansi'
    ]) expect(text).toContain(expected);
});

test('the admin gets every detail of a single sale', async () => {
    const { admin } = await deliver(rows);

    for (const expected of [
        '> *Transaksi Baru*', '*Reff:* `TRX-1`', 'Pembeli: Budi',
        'Produk: Netflix — Netflix 1 Bulan', 'Harga: Rp 15.000', 'grosir ≥2 pcs', 'Jumlah: 2x',
        'Voucher (HEMAT): -Rp 2.000', '*Total:* Rp 38.000', 'Metode: Saldo',
        'Modal: Rp 7.000/pcs', 'Total Modal: Rp 7.000', 'Markup: Rp 3.000/pcs', 'Total Profit: Rp 3.000',
        'Saldo Platform: Rp 70.000', 'Tanggal: 02 Jan 2026, 10:30 WIB',
        '*Catatan Pembeli*', 'email saya a@b.c', '*Data Pembelian*', 'acc-2', 'acc-3'
    ]) expect(admin).toContain(expected);
});

test('a big order goes to a file, with summaries to both', async () => {
    const big = [item('net', 'Netflix', 15000, ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])];
    const { customer, admin } = await deliver(big);

    expect(customer[0].text).toContain('dikirim dalam file terpisah');
    expect(customer[0].text).not.toContain('a1');
    expect(customer[1].document.toString()).toContain('a6');
    expect(admin).toContain('dikirim dalam file terpisah');
    expect(notify.sendFileNotification.mock.calls[0][4]).toBe('Data pembelian: `TRX-1` | Budi');
});

test('a retry does not send the buyer a second receipt', async () => {
    await deliver(rows, { ...order, customerSummaryMessageId: 1 });

    expect(sock.sendMessage).not.toHaveBeenCalled();
});
