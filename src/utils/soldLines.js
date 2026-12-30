/**
 * A cart order sells several variants under one transaction. Sales counts group
 * by variant, so give them one row per variant sold.
 */
const PER_VARIANT = [
    { $addFields: { _lines: { $ifNull: ['$cart_lines', [{ productCode: '$productCode', quantity: '$orderQuantity', totalPrice: '$totalPrice' }]] } } },
    { $unwind: '$_lines' },
    { $addFields: { productCode: '$_lines.productCode', orderQuantity: '$_lines.quantity', totalPrice: '$_lines.totalPrice' } }
];

/** `match` may name a productCode (value or operator); cart lines are matched too. */
function soldLines(match) {
    const { productCode, ...rest } = match;
    if (productCode === undefined) return [{ $match: rest }, ...PER_VARIANT];

    return [
        { $match: { ...rest, $and: [{ $or: [{ productCode }, { 'cart_lines.productCode': productCode }] }] } },
        ...PER_VARIANT,
        { $match: { productCode } }
    ];
}

module.exports = { soldLines };
