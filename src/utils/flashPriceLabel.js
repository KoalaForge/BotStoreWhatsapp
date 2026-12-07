/**
 * Price text for a variant row in a list. A flash sale row carries
 * `originalPrice` (the price before flash) next to `price` (what the buyer
 * pays), and shows both: "~Rp 50.000~ Rp 40.000 🔥".
 *
 * @param {{price: number, originalPrice?: number|null}} item
 * @param {(amount: number) => string} format - money formatter
 * @returns {string}
 */
function flashPriceLabel(item, format) {
    if (item.originalPrice != null && item.originalPrice > item.price) {
        return `~${format(item.originalPrice)}~ ${format(item.price)} 🔥`;
    }
    return format(item.price);
}

module.exports = { flashPriceLabel };
