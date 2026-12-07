jest.setTimeout(30000);
jest.mock('../src/utils/buttonMode', () => ({
    shouldUseButtons: jest.fn(async () => false),
    getFormat: jest.fn((k) => (k === 'buttons' ? 'list' : 'classicList'))
}));
jest.mock('../src/utils/featureFlags', () => ({ isLaporanEnabled: jest.fn(async () => true), isFeatureEnabled: jest.fn(async () => true) }));
jest.mock('../src/repositories/TransactionRepository', () => ({ find: jest.fn(), findOne: jest.fn(), count: jest.fn() }));
jest.mock('../src/repositories/ProductVariantRepository', () => ({ findByCodeVariant: jest.fn(async () => ({ name: 'Premium', code: 'CANVA' })) }));
jest.mock('../src/repositories/ProductRepository', () => ({ findByCode: jest.fn(async () => ({ name: 'Canva' })) }));
jest.mock('../src/repositories/TransactionReportRepository', () => ({
    createReport: jest.fn(async (ctx, p) => ({ _id: 'aaaaaaaaaaaaaaaaaaaa1234', ...p })),
    hasOpenReportForOrder: jest.fn(async () => false),
    countRecentReports: jest.fn(async () => 0),
    findActiveByReporter: jest.fn(async () => [])
}));
jest.mock('../src/services/settingsService', () => ({ getReportSlaHours: jest.fn(async () => 24), getSettings: jest.fn(async () => ({})) }));
jest.mock('../src/utils/waNotifications', () => ({ sendNotification: jest.fn(async () => {}) }));

const buttonMode = require('../src/utils/buttonMode');
const flags = require('../src/utils/featureFlags');
const txRepo = require('../src/repositories/TransactionRepository');
const reportRepo = require('../src/repositories/TransactionReportRepository');
const { sendNotification } = require('../src/utils/waNotifications');
const screenState = require('../src/state/screenState');
const lapor = require('../src/command/publicCommand/lapor');
const WaCtx = require('../src/whatsapp/WaCtx');
const { createFakeSock, makeRaw } = require('./helpers/harness');

const USER = '6281234567890';
const sock = { current: null };
const ctxFor = (raw) => { sock.current = sock.current || createFakeSock(); return new WaCtx(sock.current, raw, null); };
const say = async (text) => { const ctx = ctxFor(makeRaw.text(text)); return lapor.handleReportInput(ctx); };
const out = () => sock.current.sent.map(s => (s.content ? s.content.text : JSON.stringify(s.message))).join('\n---\n');
const tx = (i) => ({ _id: `id${i}`, transactionId: `TRX-${i}`, productCode: 'CANVA-1', totalPrice: 10000 * i, createdAt: new Date('2026-01-02T03:04:00Z') });

beforeEach(() => {
    sock.current = createFakeSock();
    screenState.clear(USER);
    jest.clearAllMocks();
    flags.isLaporanEnabled.mockResolvedValue(true);
    reportRepo.hasOpenReportForOrder.mockResolvedValue(false);
    reportRepo.countRecentReports.mockResolvedValue(0);
    reportRepo.findActiveByReporter.mockResolvedValue([]);
    buttonMode.shouldUseButtons.mockResolvedValue(false);
    txRepo.count.mockResolvedValue(2);
    txRepo.find.mockResolvedValue([tx(1), tx(2)]);
    txRepo.findOne.mockImplementation(async (c, f) => (f._id === 'id2' ? tx(2) : tx(1)));
});

describe('lapor (text mode)', () => {
    test('disabled feature: explains and does not start', async () => {
        flags.isLaporanEnabled.mockResolvedValue(false);
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor')));
        expect(out()).toMatch(/belum aktif|dinonaktifkan/i);
        expect(screenState.getScreen(USER)).toBeNull();
    });

    test('lapor lists the buyer\'s recent paid transactions and waits for a pick', async () => {
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor')));
        expect(out()).toContain('TRX-1');
        expect(out()).toContain('Canva');
        expect(screenState.getScreen(USER).screen).toBe('REPORT_PICK');
    });

    test('no transactions: says so and clears', async () => {
        txRepo.count.mockResolvedValue(0);
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor')));
        expect(out()).toMatch(/belum ada transaksi/i);
        expect(screenState.getScreen(USER)).toBeNull();
    });

    test('full flow: pick -> category -> description -> confirm creates the report and notifies admins', async () => {
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor')));
        expect(await say('2')).toBe(true);
        expect(screenState.getScreen(USER).screen).toBe('REPORT_CATEGORY');
        await say('1');
        expect(screenState.getScreen(USER).screen).toBe('REPORT_DESCRIPTION');
        await say('Produk belum masuk');                       // too short? 18 chars ok
        expect(screenState.getScreen(USER).screen).toBe('REPORT_CONFIRM');
        await say('1');
        const payload = reportRepo.createReport.mock.calls[0][1];
        expect(payload).toMatchObject({
            order_transaction_id: 'id2',
            subject: 'Produk tidak diterima',
            priority: 'high',
            status: 'todo',
            report_source: 'bot',
            reporter_whatsapp: USER,
            description: 'Produk belum masuk'
        });
        expect(payload.sla_deadline.getTime()).toBeGreaterThan(Date.now());
        expect(sendNotification).toHaveBeenCalledTimes(1);
        expect(screenState.getScreen(USER)).toBeNull();
        expect(out()).toMatch(/laporan.*terkirim/i);
    });

    test('description under 10 characters is rejected and the step stays', async () => {
        screenState.setScreen(USER, 'REPORT_DESCRIPTION', { trxId: 'id1', display: 'TRX-1', category: 'other' });
        await say('pendek');
        expect(out()).toMatch(/minimal 10/i);
        expect(screenState.getScreen(USER).screen).toBe('REPORT_DESCRIPTION');
    });

    test('an open report on the transaction blocks a second one', async () => {
        reportRepo.hasOpenReportForOrder.mockResolvedValue(true);
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor')));
        await say('1');
        expect(out()).toMatch(/sudah ada laporan/i);
        expect(screenState.getScreen(USER)).toBeNull();
    });

    test('rate limit: 3 reports in 24h', async () => {
        reportRepo.countRecentReports.mockResolvedValue(3);
        screenState.setScreen(USER, 'REPORT_CONFIRM', { trxId: 'id1', display: 'TRX-1', category: 'other', description: 'cukup panjang ya' });
        await say('1');
        expect(reportRepo.createReport).not.toHaveBeenCalled();
        expect(out()).toMatch(/batas/i);
    });

    test('batal on any report screen cancels only the report', async () => {
        screenState.setScreen(USER, 'REPORT_CATEGORY', { trxId: 'id1', display: 'TRX-1' });
        expect(await say('batal')).toBe(true);
        expect(screenState.getScreen(USER)).toBeNull();
        expect(reportRepo.createReport).not.toHaveBeenCalled();
    });

    test('lapor <TRX id> jumps straight to the category step for an owned transaction', async () => {
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor TRX-1')));
        expect(screenState.getScreen(USER).screen).toBe('REPORT_CATEGORY');
    });

    test('lapor <unknown id> says not found', async () => {
        txRepo.findOne.mockResolvedValue(null);
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor TRX-999')));
        expect(out()).toMatch(/tidak ditemukan/i);
    });

    test('input outside a report screen is not consumed', async () => {
        screenState.setScreen(USER, 'ORDER_CONFIRM', {});
        expect(await say('1')).toBe(false);
    });
});

describe('lapor (button mode)', () => {
    beforeEach(() => buttonMode.shouldUseButtons.mockResolvedValue(true));

    test('transaction picker is a native list whose rows are number picks', async () => {
        await lapor.startReportFlow(ctxFor(makeRaw.text('lapor')));
        const s = JSON.stringify(sock.current.sent[0].message);
        expect(s).toContain('n:REPORT_PICK:1');
        expect(s).toContain('n:REPORT_PICK:2');
        expect(s).toContain('lapor:byid');
    });

    test('confirm step has Kirim / Batal buttons', async () => {
        screenState.setScreen(USER, 'REPORT_DESCRIPTION', { trxId: 'id1', display: 'TRX-1', category: 'other' });
        await say('deskripsi yang cukup panjang');
        const s = JSON.stringify(sock.current.sent[0].message);
        expect(s).toContain('lapor:send');
        expect(s).toContain('lapor:cancel');
    });
});

describe('laporan saya', () => {
    test('lists active reports, or says there are none', async () => {
        await lapor.showMyReports(ctxFor(makeRaw.text('laporan saya')));
        expect(out()).toMatch(/belum ada laporan aktif/i);

        sock.current = createFakeSock();
        reportRepo.findActiveByReporter.mockResolvedValue([{ _id: 'bbbbbbbbbbbbbbbbbbbb5678', subject: 'Produk tidak diterima', status: 'todo', sla_deadline: new Date(Date.now() + 3600e3) }]);
        await lapor.showMyReports(ctxFor(makeRaw.text('laporan saya')));
        expect(out()).toContain('5678');
        expect(out()).toContain('Produk tidak diterima');
    });
});
