'use strict';

/**
 * Report category presets for the lapor flow. `subject` and `priority` are
 * stored on the TransactionReport (same canonical Indonesian subjects as the
 * Telegram bot, so the admin panel groups them together).
 */
const REPORT_CATEGORIES = Object.freeze({
    not_received: { label: 'Produk tidak diterima', subject: 'Produk tidak diterima', priority: 'high' },
    wrong_product: { label: 'Produk tidak sesuai pesanan', subject: 'Produk tidak sesuai pesanan', priority: 'high' },
    invalid_credentials: { label: 'Akun atau kode tidak valid', subject: 'Akun atau kode tidak valid', priority: 'high' },
    payment_no_delivery: { label: 'Sudah bayar, belum diproses', subject: 'Sudah bayar tapi belum diproses', priority: 'urgent' },
    duplicate_charge: { label: 'Saldo terpotong lebih dari 1x', subject: 'Saldo terpotong lebih dari 1x', priority: 'urgent' },
    other: { label: 'Lainnya', subject: null, priority: 'medium' }
});

const CATEGORY_KEYS = Object.freeze(Object.keys(REPORT_CATEGORIES));

const getCategory = (key) => REPORT_CATEGORIES[key] || null;
const isValidCategory = (key) => Object.prototype.hasOwnProperty.call(REPORT_CATEGORIES, key);

module.exports = { REPORT_CATEGORIES, CATEGORY_KEYS, getCategory, isValidCategory };
