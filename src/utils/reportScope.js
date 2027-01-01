/**
 * Whether the platform admin handles a report about this order: its own sales
 * and anything it supplied. A tenant's own products are the tenant's alone.
 * Unknown stays with the admin, so nothing goes unseen.
 */
const isPlatformHandled = order => !order
    || !order.ownerId
    || order.is_reseller_order === true
    || order.reseller_cost > 0;

module.exports = { isPlatformHandled };
