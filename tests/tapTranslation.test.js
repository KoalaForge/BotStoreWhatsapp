const { resolveTap } = require('../src/utils/callbackIds');

describe('resolveTap — tap id + current screen → equivalent typed input', () => {
    test('global menu taps work from any screen', () => {
        expect(resolveTap('menu:main', null)).toEqual({ text: 'menu' });
        expect(resolveTap('menu:saldo', 'ORDER_CONFIRM')).toEqual({ text: 'saldo' });
        expect(resolveTap('menu:riwayat', null)).toEqual({ text: 'riwayat' });
        expect(resolveTap('menu:flash', null)).toEqual({ text: 'flash sale' });
        expect(resolveTap('menu:cara', null)).toEqual({ text: 'cara order' });
        expect(resolveTap('nav:back', 'VARIANT_SELECT')).toEqual({ text: '0' });
        expect(resolveTap('nav:cancel', null)).toEqual({ text: 'batal' });
    });

    test('numbered pick maps to the typed number when the screen matches', () => {
        expect(resolveTap('n:VARIANT_SELECT:3', 'VARIANT_SELECT')).toEqual({ text: '3' });
        expect(resolveTap('n:PRODUCT_LIST:2', null)).toEqual({ text: '2' });
        expect(resolveTap('n:PRODUCT_LIST:2', 'PRODUCT_LIST')).toEqual({ text: '2' });
        expect(resolveTap('n:FLASH_SALE_LIST:1', 'FLASH_SALE_LIST')).toEqual({ text: '1' });
    });

    test('numbered pick from a different screen is stale', () => {
        expect(resolveTap('n:VARIANT_SELECT:3', 'ORDER_CONFIRM')).toEqual({ stale: true });
        expect(resolveTap('n:PRODUCT_LIST:2', 'VARIANT_SELECT')).toEqual({ stale: true });
    });

    test('order actions map to the fixed numbers the ORDER_CONFIRM screen uses', () => {
        expect(resolveTap('order:qris', 'ORDER_CONFIRM')).toEqual({ text: '1' });
        expect(resolveTap('order:saldo', 'ORDER_CONFIRM')).toEqual({ text: '2' });
        expect(resolveTap('order:qty', 'ORDER_CONFIRM')).toEqual({ text: '3' });
        expect(resolveTap('order:voucher', 'ORDER_CONFIRM')).toEqual({ text: '4' });
        expect(resolveTap('order:notes', 'ORDER_CONFIRM')).toEqual({ text: '5' });
        expect(resolveTap('order:qris', 'VARIANT_SELECT')).toEqual({ stale: true });
        expect(resolveTap('order:qris', null)).toEqual({ stale: true });
    });

    test('balance payment confirm', () => {
        expect(resolveTap('pay:confirm', 'PAY_BALANCE_CONFIRM')).toEqual({ text: '1' });
        expect(resolveTap('pay:cancel', 'PAY_BALANCE_CONFIRM')).toEqual({ text: '2' });
        expect(resolveTap('pay:confirm', 'ORDER_CONFIRM')).toEqual({ stale: true });
    });

    test('top-up taps', () => {
        expect(resolveTap('topup:50000', null)).toEqual({ text: 'topup 50000' });
        expect(resolveTap('topup:custom', 'SALDO_TOPUP')).toEqual({ text: '5' });
        expect(resolveTap('topup:custom', 'ORDER_CONFIRM')).toEqual({ stale: true });
        expect(resolveTap('topup:abc', 'SALDO_TOPUP')).toBeNull();
    });

    test('flash sale paging only on the flash sale screen', () => {
        expect(resolveTap('page:next', 'FLASH_SALE_LIST')).toEqual({ text: 'n' });
        expect(resolveTap('page:prev', 'FLASH_SALE_LIST')).toEqual({ text: 'p' });
        expect(resolveTap('page:next', 'VARIANT_SELECT')).toEqual({ stale: true });
    });

    test('rating taps', () => {
        expect(resolveTap('rate:4', 'RATING_INPUT')).toEqual({ text: '4' });
        expect(resolveTap('rate:skip', 'RATING_INPUT')).toEqual({ text: 'lewati' });
        expect(resolveTap('rate:4', 'ORDER_CONFIRM')).toEqual({ stale: true });
    });

    test('history taps map to the typed riwayat commands from any screen', () => {
        expect(resolveTap('hist:pembelian', null)).toEqual({ text: 'riwayat pembelian' });
        expect(resolveTap('hist:deposit', 'ORDER_CONFIRM')).toEqual({ text: 'riwayat deposit' });
        expect(resolveTap('hist:pembelian-all', null)).toEqual({ text: 'riwayat pembelian semua' });
        expect(resolveTap('hist:deposit-all', null)).toEqual({ text: 'riwayat deposit semua' });
    });

    test('quantity presets only on the quantity screen', () => {
        expect(resolveTap('qty:5', 'QUANTITY_INPUT')).toEqual({ text: '5' });
        expect(resolveTap('qty:5', 'ORDER_CONFIRM')).toEqual({ stale: true });
        expect(resolveTap('qty:abc', 'QUANTITY_INPUT')).toBeNull();
    });

    test('lapor taps: entry from anywhere, step actions only on their screen', () => {
        expect(resolveTap('menu:lapor', null)).toEqual({ text: 'lapor' });
        expect(resolveTap('menu:laporsaya', 'ORDER_CONFIRM')).toEqual({ text: 'laporan saya' });
        expect(resolveTap('n:REPORT_PICK:2', 'REPORT_PICK')).toEqual({ text: '2' });
        expect(resolveTap('n:REPORT_CATEGORY:1', 'REPORT_PICK')).toEqual({ stale: true });
        expect(resolveTap('lapor:byid', 'REPORT_PICK')).toEqual({ text: 'id' });
        expect(resolveTap('lapor:byid', 'ORDER_CONFIRM')).toEqual({ stale: true });
        expect(resolveTap('lapor:send', 'REPORT_CONFIRM')).toEqual({ text: '1' });
        expect(resolveTap('lapor:send', 'REPORT_PICK')).toEqual({ stale: true });
        expect(resolveTap('lapor:cancel', 'REPORT_DESCRIPTION')).toEqual({ text: 'batal' });
        expect(resolveTap('lapor:cancel', 'ORDER_CONFIRM')).toEqual({ stale: true });
        expect(resolveTap('page:next', 'REPORT_PICK')).toEqual({ text: 'n' });
        expect(resolveTap('page:prev', 'REPORT_PICK')).toEqual({ text: 'p' });
    });

    test('unknown or empty ids are not translated', () => {
        expect(resolveTap('whatever:1', null)).toBeNull();
        expect(resolveTap('', null)).toBeNull();
        expect(resolveTap(null, null)).toBeNull();
    });
});
