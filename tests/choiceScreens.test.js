const { resolveTap } = require('../src/utils/callbackIds');
const cs = require('../src/utils/choiceScreens');

const allRows = (sections) => sections.flatMap(s => s.rows);

describe('main menu', () => {
    const products = [
        { code: 'CANVA', name: 'Canva Pro', index: 1, variants: [{ price: 1000, stock: 3 }, { price: 5000, stock: 0 }] },
        { code: 'NETFLIX', name: 'Netflix', index: 3, variants: [{ price: 30000, stock: 0 }] }
    ];

    test('products keep their catalog number and open by product code', () => {
        const { sections } = cs.buildMainMenu({ products, flashActive: false });
        const rows = sections[1].rows;
        expect(rows.map(r => r.rowId)).toEqual(['prod:CANVA', 'prod:NETFLIX']);
        expect(rows[0].title).toBe('1. Canva Pro');
        expect(rows[1].title).toBe('3. Netflix');
        expect(rows[0].description).toMatch(/Rp\s?1\.000/);
        expect(rows[0].description).toMatch(/Stok: 3/);
    });

    test('menu section lists saldo, riwayat, cara order; flash sale only when active', () => {
        const without = allRows(cs.buildMainMenu({ products, flashActive: false }).sections).map(r => r.rowId);
        expect(without).toEqual(expect.arrayContaining(['menu:saldo', 'menu:riwayat', 'menu:cara']));
        expect(without).not.toContain('menu:flash');

        const withFlash = allRows(cs.buildMainMenu({ products, flashActive: true }).sections).map(r => r.rowId);
        expect(withFlash).toContain('menu:flash');
    });

    test('every menu row id is understood by the tap translator', () => {
        const { sections } = cs.buildMainMenu({ products, flashActive: true });
        for (const r of sections[0].rows) {
            expect(resolveTap(r.rowId, null)).toEqual({ text: expect.any(String) });
        }
    });

    test('no products → only the menu section', () => {
        const { sections } = cs.buildMainMenu({ products: [], flashActive: false });
        expect(sections).toHaveLength(1);
    });

    test('long catalogs are split into sections of at most 10 rows', () => {
        const many = Array.from({ length: 25 }, (_, i) => ({
            code: `P${i}`, name: `Produk ${i}`, index: i + 1, variants: [{ price: 1000, stock: 1 }]
        }));
        const { sections } = cs.buildMainMenu({ products: many, flashActive: false });
        const productSections = sections.filter(s => s.rows[0].rowId.startsWith('prod:'));
        expect(productSections.length).toBe(3);
        expect(productSections.every(s => s.rows.length <= 10)).toBe(true);
        expect(productSections.flatMap(s => s.rows)).toHaveLength(25);
    });
});

describe('variant list', () => {
    const items = [
        { code: 'V-A', name: 'Canva 30 hari', price: 1000, stock: 5 },
        { code: 'V-B', name: 'Canva 6 bulan', price: 5000, originalPrice: 8000, stock: 0 }
    ];

    test('rows are numbered, carry price and stock, flash price shows both', () => {
        const { sections } = cs.buildVariantMenu(items);
        const rows = sections[0].rows;
        expect(rows.map(r => r.title)).toEqual(['1. Canva 30 hari', '2. Canva 6 bulan']);
        expect(rows[0].description).toMatch(/Rp\s?1\.000/);
        expect(rows[1].description).toMatch(/Rp\s?8\.000/); // original shown too
        expect(rows[1].description).toMatch(/Stok: 0/);
    });

    test('a tapped variant row resolves to the same number typed in VARIANT_SELECT', () => {
        const { sections } = cs.buildVariantMenu(items);
        const state = { variantItems: items };
        expect(resolveTap(sections[0].rows[1].rowId, 'VARIANT_SELECT', state)).toEqual({ text: '2' });
        expect(resolveTap(sections[0].rows[0].rowId, 'VARIANT_SELECT', state)).toEqual({ text: '1' });
    });

    test('a variant row from a list that is no longer current is stale', () => {
        const { sections } = cs.buildVariantMenu(items);
        expect(resolveTap(sections[0].rows[0].rowId, 'VARIANT_SELECT', { variantItems: [{ code: 'OTHER' }] }))
            .toEqual({ stale: true });
        expect(resolveTap(sections[0].rows[0].rowId, 'ORDER_CONFIRM', { variantItems: items }))
            .toEqual({ stale: true });
    });

    test('includes a back row', () => {
        const rows = allRows(cs.buildVariantMenu(items).sections);
        expect(rows.map(r => r.rowId)).toContain('nav:back');
    });
});

describe('order confirmation', () => {
    test('rows mirror the typed menu and resolve to the fixed numbers', () => {
        const { sections } = cs.buildOrderMenu({ saldoEnabled: true, voucherCode: null, buyerNotes: null });
        const rows = allRows(sections);
        expect(rows.map(r => r.title)).toEqual([
            'Bayar QRIS', 'Bayar Saldo', 'Ubah Jumlah', 'Voucher', 'Catatan Seller', 'Kembali'
        ]);
        const typed = rows.slice(0, 5).map(r => resolveTap(r.rowId, 'ORDER_CONFIRM').text);
        expect(typed).toEqual(['1', '2', '3', '4', '5']);
        expect(resolveTap('nav:back', 'ORDER_CONFIRM')).toEqual({ text: '0' });
    });

    test('saldo disabled drops Bayar Saldo', () => {
        const rows = allRows(cs.buildOrderMenu({ saldoEnabled: false }).sections);
        expect(rows.map(r => r.title)).not.toContain('Bayar Saldo');
    });
});

describe('balance payment confirm buttons', () => {
    test('two buttons with ids the translator understands', () => {
        const buttons = cs.buildPayConfirmButtons();
        expect(buttons).toEqual([
            { id: 'pay:confirm', text: 'Ya, Bayar' },
            { id: 'pay:cancel', text: 'Batal' }
        ]);
        expect(resolveTap('pay:confirm', 'PAY_BALANCE_CONFIRM')).toEqual({ text: '1' });
        expect(resolveTap('pay:cancel', 'PAY_BALANCE_CONFIRM')).toEqual({ text: '2' });
    });
});

describe('top-up', () => {
    test('presets, custom and back', () => {
        const rows = allRows(cs.buildTopupMenu().sections);
        expect(rows.map(r => r.rowId)).toEqual([
            'topup:10000', 'topup:25000', 'topup:50000', 'topup:100000', 'topup:custom', 'nav:back'
        ]);
        expect(resolveTap('topup:25000', 'SALDO_TOPUP')).toEqual({ text: 'topup 25000' });
        expect(resolveTap('topup:custom', 'SALDO_TOPUP')).toEqual({ text: '5' });
    });
});

describe('flash sale page', () => {
    const items = [
        { num: 1, title: 'Canva — 30 hari', description: '~Rp 10.000~ → Rp 5.000' },
        { num: 2, title: 'Netflix — 1u', description: '~Rp 30.000~ → Rp 20.000' }
    ];

    test('rows use their global number; paging rows only when there is another page', () => {
        const mid = allRows(cs.buildFlashMenu({ items, page: 2, totalPages: 3 }).sections).map(r => r.rowId);
        expect(mid).toEqual(expect.arrayContaining(['n:FLASH_SALE_LIST:1', 'n:FLASH_SALE_LIST:2', 'page:next', 'page:prev']));

        const only = allRows(cs.buildFlashMenu({ items, page: 1, totalPages: 1 }).sections).map(r => r.rowId);
        expect(only).not.toContain('page:next');
        expect(only).not.toContain('page:prev');
    });

    test('row ids resolve to the number typed on the flash screen', () => {
        expect(resolveTap('n:FLASH_SALE_LIST:2', 'FLASH_SALE_LIST')).toEqual({ text: '2' });
    });
});

describe('rating menu', () => {
    test('five star rows (5 down to 1) plus skip, all resolvable on RATING_INPUT', () => {
        const rows = allRows(cs.buildRatingMenu().sections);
        expect(rows.map(r => r.rowId)).toEqual(['rate:5', 'rate:4', 'rate:3', 'rate:2', 'rate:1', 'rate:skip']);
        expect(resolveTap('rate:5', 'RATING_INPUT')).toEqual({ text: '5' });
        expect(resolveTap('rate:skip', 'RATING_INPUT')).toEqual({ text: 'lewati' });
    });
});

describe('quantity menu', () => {
    test('presets resolve on QUANTITY_INPUT and offer a way back', () => {
        const rows = allRows(cs.buildQuantityMenu().sections);
        expect(rows.map(r => r.rowId)).toEqual(['qty:1', 'qty:2', 'qty:3', 'qty:5', 'qty:10', 'nav:back']);
        expect(resolveTap('qty:10', 'QUANTITY_INPUT')).toEqual({ text: '10' });
    });
});

describe('main menu order', () => {
    test('the Menu section comes before the products so flash sale is never pushed out', () => {
        const { sections } = cs.buildMainMenu({
            products: [{ code: 'A', name: 'A', index: 1, variants: [{ price: 1, stock: 1 }] }],
            flashActive: true
        });
        expect(sections[0].title).toBe('Menu');
        expect(sections[0].rows[0].rowId).toBe('menu:flash');
    });
});

describe('variant menu wholesale hint', () => {
    test('a variant with tiers shows "Grosir ≥N pcs" in its row; one without does not', () => {
        const rows = cs.buildVariantMenu([
            { code: 'A', name: 'A', price: 10000, stock: 5, tiers: [{ minQty: 5, tierUnitPrice: 9000 }] },
            { code: 'B', name: 'B', price: 10000, stock: 5, tiers: null }
        ]).sections[0].rows;
        expect(rows[0].description).toContain('Grosir ≥5 pcs');
        expect(rows[1].description).not.toContain('Grosir');
    });
});

describe('main menu lapor row', () => {
    const p = [{ code: 'A', name: 'A', index: 1, variants: [{ price: 1, stock: 1 }] }];
    test('only when laporan is enabled, and the tap resolves', () => {
        const ids = (on) => allRows(cs.buildMainMenu({ products: p, flashActive: false, laporanEnabled: on }).sections).map(r => r.rowId);
        expect(ids(false)).not.toContain('menu:lapor');
        expect(ids(true)).toContain('menu:lapor');
        expect(resolveTap('menu:lapor', null)).toEqual({ text: 'lapor' });
    });
});
