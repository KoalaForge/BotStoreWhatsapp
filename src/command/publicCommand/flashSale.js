const handleFlashSaleList = require('../../actions/handleFlashSaleList');

/**
 * .flashsale — browse running flash sale items (DM only: choosing an item
 * continues in the DM order flow).
 */
const flashSaleCommand = async (ctx) => {
    await handleFlashSaleList(ctx, 1);
};

module.exports = flashSaleCommand;
