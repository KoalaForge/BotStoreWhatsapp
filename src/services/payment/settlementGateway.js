const gatewayResolverService = require('./GatewayResolverService');

/**
 * The gateway that collected a payment, which decides whether the owner already
 * has the money or is owed it. Crypto sits beside the default QRIS gateway and
 * may use different credentials.
 *
 * @param {string|null} ownerId
 * @param {string|null} paymentMethod - payment method code or gateway type
 */
function resolveCollectingGateway(ownerId, paymentMethod) {
    return String(paymentMethod || '').startsWith('wolvpay')
        ? gatewayResolverService.resolveGatewayByType(ownerId, 'wolvpay')
        : gatewayResolverService.resolveGateway(ownerId);
}

module.exports = { resolveCollectingGateway };
