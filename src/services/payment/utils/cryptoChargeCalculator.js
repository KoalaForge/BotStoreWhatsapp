/**
 * Gross-up math for a crypto invoice — JS port of koalabotbe's
 * App\DataTransferObjects\Payment\CryptoChargeData::forBase().
 *
 * Must stay numerically identical to the PHP version: this bot computes the
 * invoice amount sent to WolvPay, koalabotbe computes the settlement payout
 * from the SAME base/fee/margin inputs independently. Any drift between the
 * two means either the platform nets less than intended, or the reseller gets
 * shortchanged at settlement. There is no automatic sync — if koalabotbe's
 * formula changes, this file must be updated by hand.
 *
 * margin  = ceil(base * platformMarginPercent / 100)
 * net     = base + margin                                  (must land in the platform wallet)
 * invoice = ceil(net / (1 - gatewayFeePercent / 100))       (what the buyer is charged)
 * markup  = invoice - base
 */

/**
 * @param {Object} params
 * @param {number} params.baseAmount - Order price in IDR (integer).
 * @param {number} params.gatewayFeePercent - WolvPay's cut, e.g. 1.0 for 1%.
 * @param {number} params.platformMarginPercent - Platform's margin, e.g. 0.7 for 0.7%.
 * @returns {{baseAmount:number, gatewayFeePercent:number, platformMarginPercent:number, platformMarginAmount:number, expectedNetAmount:number, invoiceAmount:number, markupAmount:number}}
 */
function computeCharge({ baseAmount, gatewayFeePercent, platformMarginPercent }) {
    if (!Number.isFinite(baseAmount) || baseAmount <= 0) {
        throw new Error('Base amount must be positive.');
    }

    if (!Number.isFinite(gatewayFeePercent) || gatewayFeePercent < 0 || gatewayFeePercent >= 100) {
        throw new Error('Gateway fee percent must be within [0, 100).');
    }

    if (!Number.isFinite(platformMarginPercent) || platformMarginPercent < 0) {
        throw new Error('Platform margin percent must not be negative.');
    }

    const platformMarginAmount = Math.ceil((baseAmount * platformMarginPercent) / 100);
    const expectedNetAmount = baseAmount + platformMarginAmount;
    const invoiceAmount = Math.ceil(expectedNetAmount / (1 - gatewayFeePercent / 100));

    return {
        baseAmount,
        gatewayFeePercent,
        platformMarginPercent,
        platformMarginAmount,
        expectedNetAmount,
        invoiceAmount,
        markupAmount: invoiceAmount - baseAmount,
    };
}

module.exports = { computeCharge };
