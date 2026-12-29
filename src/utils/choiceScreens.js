'use strict';

/**
 * Pure builders for the interactive version of each screen: they turn screen
 * data into list sections / buttons. Row ids are understood by
 * callbackIds.resolveTap, so every tap maps to the typed input it replaces.
 *
 * No I/O here — the handlers fetch the data and call ctx.replyWithList /
 * ctx.replyWithButtons with these shapes (plus the existing text as fallback).
 */

const { formatCurrency } = require('./waFormatter');
const { flashPriceLabel } = require('./flashPriceLabel');
const { itemTiers, cheapestTierLabel } = require('./tierLadder');
const { buildOrderConfirmationButtons } = require('./orderMenuText');

const ROWS_PER_SECTION = 10;
const TOPUP_PRESETS = [10000, 25000, 50000, 100000];

function chunk(rows, size = ROWS_PER_SECTION) {
    const out = [];
    for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
    return out;
}

/** Split rows into titled sections of at most ROWS_PER_SECTION rows. */
function toSections(rows, title) {
    const parts = chunk(rows);
    return parts.map((part, i) => ({
        title: parts.length > 1 ? `${title} ${i * ROWS_PER_SECTION + 1}-${i * ROWS_PER_SECTION + part.length}` : title,
        rows: part
    }));
}

/**
 * Main menu: the catalog (one row per product) plus the shortcut menu.
 * @param {{products: Array<{code, name, index, variants: Array<{price, stock}>}>, flashActive: boolean, voucherActive?: boolean}} p
 */
function buildMainMenu({ products, flashActive, laporanEnabled = false, voucherActive = false }) {
    const productRows = products.map(p => {
        const prices = p.variants.map(v => v.price);
        const stock = p.variants.reduce((sum, v) => sum + (v.stock || 0), 0);
        return {
            rowId: `prod:${p.code}`,
            title: `${p.index}. ${p.name}`,
            description: `Mulai ${formatCurrency(Math.min(...prices))} | 📦 Stok: ${stock}`
        };
    });

    const menuRows = [
        { rowId: 'menu:saldo', title: '💎 Saldo & Top Up', description: 'Cek saldo dan isi ulang' },
        { rowId: 'menu:riwayat', title: '🧾 Riwayat Transaksi', description: 'Pembelian dan deposit' },
        { rowId: 'menu:cara', title: '📖 Cara Order', description: 'Panduan lengkap' }
    ];
    if (laporanEnabled) {
        menuRows.push({ rowId: 'menu:lapor', title: '🛟 Lapor Masalah', description: 'Ada kendala dengan pesanan?' });
    }
    if (voucherActive) {
        menuRows.unshift({ rowId: 'menu:voucher', title: '🎟️ Voucher', description: 'Kode diskon yang tersedia' });
    }
    if (flashActive) {
        menuRows.unshift({ rowId: 'menu:flash', title: '🔥 Flash Sale', description: 'Promo yang sedang berjalan' });
    }

    return {
        // Menu first: if a client caps the number of rows, the products are what
        // gets cut, never flash sale / saldo / riwayat.
        sections: [
            { title: 'Menu', rows: menuRows },
            ...(productRows.length ? toSections(productRows, 'Produk') : [])
        ]
    };
}

/** Variant picker for one product. Rows are tied to the stored variant list by code. */
function buildVariantMenu(items) {
    const rows = items.map((item, i) => ({
        rowId: `var:${item.code}`,
        title: `${i + 1}. ${item.name}`,
        description: [
            `${flashPriceLabel(item, formatCurrency)} | 📦 Stok: ${item.stock}`,
            cheapestTierLabel(itemTiers(item))
        ].filter(Boolean).join(' | ')
    }));
    return {
        sections: [
            ...toSections(rows, 'Varian'),
            { title: 'Navigasi', rows: [{ rowId: 'nav:back', title: '⬅️ Kembali', description: 'Ke daftar produk' }] }
        ]
    };
}

/** Order confirmation actions (same actions as the numbered menu, plus back). */
function buildOrderMenu(opts = {}) {
    const rows = buildOrderConfirmationButtons(opts).map(b => ({
        rowId: b.id,
        title: b.text,
        description: ''
    }));
    return { sections: [{ title: 'Pesanan', rows }] };
}

function buildPayConfirmButtons() {
    return [
        { id: 'pay:confirm', text: 'Ya, Bayar' },
        { id: 'pay:cancel', text: 'Batal' }
    ];
}

function buildHistoryTypeButtons() {
    return [
        { id: 'hist:pembelian', text: 'Pembelian' },
        { id: 'hist:deposit', text: 'Deposit' }
    ];
}

/** @param {'pembelian'|'deposit'} kind */
function buildHistoryExportButtons(kind) {
    return [{ id: `hist:${kind}-all`, text: 'Export semua' }];
}

const RATING_LABELS = { 5: 'Sangat baik', 4: 'Baik', 3: 'Cukup', 2: 'Buruk', 1: 'Sangat buruk' };

/** Star rating as one list: 5..1 then skip. Tap ids are `rate:N` / `rate:skip`. */
function buildRatingMenu() {
    const rows = [5, 4, 3, 2, 1].map(n => ({
        rowId: `rate:${n}`,
        title: `${'⭐'.repeat(n)} ${n}`,
        description: RATING_LABELS[n]
    }));
    rows.push({ rowId: 'rate:skip', title: 'Lewati', description: 'Tidak memberi rating' });
    return { sections: [{ title: 'Beri Rating', rows }] };
}

/** Shortcuts shown under the help text. */
function buildHelpShortcuts() {
    return [
        { id: 'menu:main', text: 'Lihat Produk' },
        { id: 'menu:saldo', text: 'Saldo' },
        { id: 'menu:riwayat', text: 'Riwayat' }
    ];
}

const QUANTITY_PRESETS = [1, 2, 3, 5, 10];

function buildQuantityMenu() {
    const rows = QUANTITY_PRESETS.map(n => ({ rowId: `qty:${n}`, title: `${n} pcs`, description: '' }));
    rows.push({ rowId: 'nav:back', title: '⬅️ Kembali', description: '' });
    return { sections: [{ title: 'Jumlah Pesanan', rows }] };
}

const REPORT_PAGE_SIZE = 8;

/** Transaction picker for a report: one row per transaction + id entry, paging, my reports. */
function buildReportPickMenu({ items, page, totalPages }) {
    const rows = items.map((it, i) => ({
        rowId: `n:REPORT_PICK:${i + 1}`,
        title: `${i + 1}. ${it.product}`,
        description: `${it.date} | ${it.price}`
    }));
    const nav = [{ rowId: 'lapor:byid', title: 'Masukkan ID transaksi', description: 'Cari dengan ID' }];
    if (page > 0) nav.push({ rowId: 'page:prev', title: '⬅️ Sebelumnya', description: '' });
    if (page + 1 < totalPages) nav.push({ rowId: 'page:next', title: 'Berikutnya ➡️', description: '' });
    nav.push({ rowId: 'menu:laporsaya', title: 'Laporan Saya', description: 'Status laporan aktif' });
    nav.push({ rowId: 'lapor:cancel', title: 'Batal', description: '' });
    return { sections: [{ title: 'Transaksi', rows }, { title: 'Lainnya', rows: nav }] };
}

function buildReportCategoryMenu() {
    const { CATEGORY_KEYS, getCategory } = require('./reportCategories');
    const rows = CATEGORY_KEYS.map((k, i) => ({
        rowId: `n:REPORT_CATEGORY:${i + 1}`,
        title: getCategory(k).label,
        description: ''
    }));
    rows.push({ rowId: 'lapor:cancel', title: 'Batal', description: '' });
    return { sections: [{ title: 'Kategori masalah', rows }] };
}

function buildReportConfirmButtons() {
    return [
        { id: 'lapor:send', text: 'Kirim Laporan' },
        { id: 'lapor:cancel', text: 'Batal' }
    ];
}

function buildTopupMenu() {
    const rows = TOPUP_PRESETS.map(n => ({
        rowId: `topup:${n}`,
        title: formatCurrency(n),
        description: 'Top up saldo'
    }));
    rows.push({ rowId: 'topup:custom', title: 'Nominal lain', description: 'Ketik jumlah sendiri (min. Rp 5.000)' });
    rows.push({ rowId: 'nav:back', title: '⬅️ Kembali', description: '' });
    return { sections: [{ title: 'Nominal Top Up', rows }] };
}

/**
 * One page of the flash sale screen.
 * @param {{items: Array<{num, title, description}>, page: number, totalPages: number}} p
 */
function buildFlashMenu({ items, page, totalPages }) {
    const rows = items.map(it => ({
        rowId: `n:FLASH_SALE_LIST:${it.num}`,
        title: `${it.num}. ${it.title}`,
        description: it.description
    }));
    const nav = [];
    if (page < totalPages) nav.push({ rowId: 'page:next', title: '➡️ Halaman berikutnya', description: `Halaman ${page + 1}/${totalPages}` });
    if (page > 1) nav.push({ rowId: 'page:prev', title: '⬅️ Halaman sebelumnya', description: `Halaman ${page - 1}/${totalPages}` });
    nav.push({ rowId: 'nav:back', title: '🏠 Kembali', description: '' });
    return { sections: [{ title: 'Flash Sale', rows }, { title: 'Navigasi', rows: nav }] };
}

module.exports = {
    TOPUP_PRESETS,
    buildMainMenu,
    buildVariantMenu,
    buildOrderMenu,
    buildPayConfirmButtons,
    buildReportPickMenu,
    buildReportCategoryMenu,
    buildReportConfirmButtons,
    REPORT_PAGE_SIZE,
    buildQuantityMenu,
    buildHelpShortcuts,
    buildRatingMenu,
    buildHistoryTypeButtons,
    buildHistoryExportButtons,
    buildTopupMenu,
    buildFlashMenu
};
