const { renderTierLadder, tiersFromDisplay, cheapestTierLabel } = require('../src/utils/tierLadder');

const tiers = [{ minQty: 5, unitPrice: 9000 }, { minQty: 10, unitPrice: 8000 }];

describe('tier ladder (harga grosir)', () => {
    test('renders every tier with its unit price, tree-style like the Telegram bot', () => {
        const text = renderTierLadder(tiers);
        expect(text).toContain('📦 *Grosir*');
        expect(text).toMatch(/├ 5 pcs → Rp\s?9\.000/);
        expect(text).toMatch(/└ 10 pcs → Rp\s?8\.000/);
    });

    test('marks the active tier', () => {
        const text = renderTierLadder(tiers, 10);
        expect(text).toMatch(/└ 10 pcs → Rp\s?8\.000 ✓/);
        expect(text).not.toMatch(/5 pcs → Rp\s?9\.000 ✓/);
    });

    test('no tiers → empty string', () => {
        expect(renderTierLadder([])).toBe('');
        expect(renderTierLadder(null)).toBe('');
    });

    test('tiersFromDisplay converts raw tier_pricing rows (string numbers) and drops invalid ones', () => {
        expect(tiersFromDisplay([{ min_qty: '5', price: '9000' }, { min_qty: 1, price: 0 }]))
            .toEqual([{ minQty: 5, unitPrice: 9000 }]);
    });

    test('cheapestTierLabel gives the short hint used in list rows', () => {
        expect(cheapestTierLabel(tiers)).toBe('Grosir ≥5 pcs');
        expect(cheapestTierLabel([])).toBe('');
    });
});

describe('variant item helpers', () => {
    const { itemTiers, renderTierLines } = require('../src/utils/tierLadder');

    test('itemTiers converts a variant item (tierUnitPrice) to ladder tiers', () => {
        expect(itemTiers({ tiers: [{ minQty: 5, tierUnitPrice: 9000 }] })).toEqual([{ minQty: 5, unitPrice: 9000 }]);
        expect(itemTiers({ tiers: null })).toEqual([]);
        expect(itemTiers({})).toEqual([]);
    });

    test('renderTierLines is the ladder without the header (used under each variant)', () => {
        const lines = renderTierLines([{ minQty: 5, unitPrice: 9000 }]);
        expect(lines).not.toContain('Grosir');
        expect(lines).toMatch(/└ 5 pcs → Rp\s?9\.000/);
    });
});

describe('order screen tier hint', () => {
    const formatter = require('../src/utils/waMessageFormatter');
    const all = [{ minQty: 5, unitPrice: 9000 }, { minQty: 10, unitPrice: 8000 }];

    test('with the full ladder: prices for every tier, active one ticked', () => {
        const text = formatter._buildTierHintLines({ applicableTier: { min_qty: 5 }, nextTier: { min_qty: 10 }, allTiers: all });
        expect(text).toContain('📦 *Grosir*');
        expect(text).toMatch(/5 pcs → Rp\s?9\.000 ✓/);
        expect(text).toMatch(/10 pcs → Rp\s?8\.000\n/);
    });

    test('without the ladder (resellers): the old min-qty hint', () => {
        expect(formatter._buildTierHintLines({ applicableTier: null, nextTier: { min_qty: 5 } }))
            .toContain('Beli min 5 pcs untuk harga grosir');
    });
});

describe('orderLadderTiers', () => {
    const { orderLadderTiers } = require('../src/utils/tierLadder');
    const ctx = { pricingService: { getDisplayTiers: () => [{ min_qty: '5', price: '9000' }] } };

    test('own variant → ladder; reseller or no tiers → null (old hint)', () => {
        expect(orderLadderTiers(ctx, { x: 1 }, false)).toEqual([{ minQty: 5, unitPrice: 9000 }]);
        expect(orderLadderTiers(ctx, { x: 1 }, true)).toBeNull();
        expect(orderLadderTiers({ pricingService: { getDisplayTiers: () => [] } }, { x: 1 }, false)).toBeNull();
    });
});
