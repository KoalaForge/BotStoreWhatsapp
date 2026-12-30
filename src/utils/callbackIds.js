'use strict';

/**
 * Tap ids and the tap → typed-input translator.
 *
 * Every interactive choice carries an id. A tap is translated into the exact
 * text a user would have typed (a number, `menu`, `0`, `batal`...), so taps
 * and the old number/command flow share ONE handler path. Ids that only make
 * sense on one screen are rejected as stale when the user has moved on.
 */

const ORDER_CALLBACKS = {
    'pay-with-qris': 'order:qris',
    'pay-with-balance': 'order:saldo',
    'pay-with-crypto': 'order:crypto',
    'change-quantity': 'order:qty',
    'apply-voucher': 'order:voucher',
    'remove-voucher': 'order:voucher',
    'add-buyer-notes': 'order:notes',
    'edit-buyer-notes': 'order:notes',
    'add-to-cart': 'order:cart',
    back: 'nav:back'
};

/** Map an order menu action id (from buildOrderMenuItems) to a tap id. */
function orderActionToCallback(action) {
    return ORDER_CALLBACKS[action] || null;
}

// Numbers of the full order menu, used when the screen has no stored actionMap.
const ORDER_NUMBERS = { qris: '1', saldo: '2', qty: '3', voucher: '4', notes: '5', cart: '6' };

/** Number the tapped order action has on the menu that was sent. */
function orderNumber(id, key, actionMap) {
    if (!actionMap) return ORDER_NUMBERS[key];
    return Object.keys(actionMap).find(num => ORDER_CALLBACKS[actionMap[num]] === id);
}

const GLOBAL_TEXT = {
    'menu:main': 'menu',
    'menu:cart': 'keranjang',
    'menu:saldo': 'saldo',
    'menu:riwayat': 'riwayat',
    'menu:flash': 'flash sale',
    'menu:voucher': '.vouchers',
    'menu:cara': 'cara order',
    'menu:list': 'list produk',
    'menu:lapor': 'lapor',
    'menu:laporsaya': 'laporan saya',
    'hist:pembelian': 'riwayat pembelian',
    'hist:deposit': 'riwayat deposit',
    'hist:pembelian-all': 'riwayat pembelian semua',
    'hist:deposit-all': 'riwayat deposit semua',
    'nav:back': '0',
    'nav:cancel': 'batal'
};

/** Id for a numbered pick on a given screen. */
function numberedPickId(screen, num) {
    return `n:${screen}:${num}`;
}

/**
 * Translate a tap id into typed input.
 *
 * @param {string|null} id - callbackData of the tap
 * @param {string|null} screen - user's current screen (null = product list)
 * @param {Object} [state] - the user's screen state (needed for `var:` ids)
 * @returns {{ text: string } | { stale: true } | null}
 *   null = unknown id (caller should treat as unhandled)
 */
function resolveTap(id, screen, state = null) {
    if (!id || typeof id !== 'string') return null;
    const current = screen || 'PRODUCT_LIST';

    if (Object.prototype.hasOwnProperty.call(GLOBAL_TEXT, id)) {
        return { text: GLOBAL_TEXT[id] };
    }

    let m;
    // Cart line buttons: item number and the quantity it should become
    if ((m = id.match(/^cart:(\d+):(\d+)$/))) {
        return current === 'CART' ? { text: `ubah ${m[1]} ${m[2]}` } : { stale: true };
    }

    // Variant row: tied to the stored list by code, so a tap on an old list
    // (different product / list changed) is stale instead of picking a wrong row.
    if ((m = id.match(/^var:(.+)$/))) {
        if (current !== 'VARIANT_SELECT') return { stale: true };
        const idx = (state?.variantItems || []).findIndex(v => v.code === m[1]);
        return idx >= 0 ? { text: String(idx + 1) } : { stale: true };
    }

    if ((m = id.match(/^n:([A-Z_]+):(\d+)$/))) {
        return m[1] === current ? { text: m[2] } : { stale: true };
    }

    if ((m = id.match(/^order:(\w+)$/)) && ORDER_NUMBERS[m[1]]) {
        const num = current === 'ORDER_CONFIRM' ? orderNumber(id, m[1], state?.actionMap) : null;
        return num ? { text: num } : { stale: true };
    }

    if (id === 'pay:confirm' || id === 'pay:cancel') {
        if (current !== 'PAY_BALANCE_CONFIRM') return { stale: true };
        return { text: id === 'pay:confirm' ? '1' : '2' };
    }

    if ((m = id.match(/^admin:([a-z]+)$/))) {
        return { text: `.adminmenu ${m[1]}` };
    }

    if ((m = id.match(/^topup:(\d+)$/))) {
        return { text: `topup ${m[1]}` };
    }
    if (id === 'topup:custom') {
        return current === 'SALDO_TOPUP' ? { text: '5' } : { stale: true };
    }

    if (id === 'lapor:byid') {
        return current === 'REPORT_PICK' ? { text: 'id' } : { stale: true };
    }
    if (id === 'lapor:send') {
        return current === 'REPORT_CONFIRM' ? { text: '1' } : { stale: true };
    }
    if (id === 'lapor:cancel') {
        return current.startsWith('REPORT_') ? { text: 'batal' } : { stale: true };
    }

    if (id === 'page:next' || id === 'page:prev') {
        if (current !== 'FLASH_SALE_LIST' && current !== 'REPORT_PICK') return { stale: true };
        return { text: id === 'page:next' ? 'n' : 'p' };
    }

    if ((m = id.match(/^qty:(\d+)$/))) {
        if (current !== 'QUANTITY_INPUT') return { stale: true };
        return { text: m[1] };
    }

    if ((m = id.match(/^rate:([1-5])$/)) || id === 'rate:skip') {
        if (current !== 'RATING_INPUT') return { stale: true };
        return { text: m ? m[1] : 'lewati' };
    }

    return null;
}

module.exports = { orderActionToCallback, numberedPickId, resolveTap };
