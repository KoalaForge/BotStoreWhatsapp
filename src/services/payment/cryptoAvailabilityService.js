const modeService = require('../modeService');
const PaymentGateway = require('../../database/models/paymentGatewayModel');
const PaymentMethod = require('../../database/models/paymentMethodModel');
const UserPaymentGateway = require('../../database/models/userPaymentGatewayModel');

const GATEWAY_TYPE = 'wolvpay';
const METHOD_CODE = 'wolvpay-usdt-bep20';

// Order-screen renders happen often (every button click re-renders); this
// isn't credential resolution (which already has no cache, by design — see
// GatewayResolverService), it's a visibility check, so a short cache is safe.
const CACHE_TTL_MS = 60_000;

/**
 * Whether the WolvPay crypto button should show on the order screen.
 *
 * Deliberately NOT a bot-local Setting toggle (unlike the old BinancePay
 * usdtEnabled flag) — crypto on/off is controlled from koalabotbe:
 *  - SINGLE mode: koalabotbe Admin Panel (PaymentGateway + PaymentMethod
 *    is_active toggles — platform-wide, no owner) PLUS PaymentGateway.bot_enabled,
 *    a bot-only gate so crypto can stay on the web checkout while hidden from
 *    the bot (or vice versa) without one toggle controlling both channels.
 *  - MULTI mode: koalabotbe User Panel "Aktifkan Crypto" toggle
 *    (UserPaymentGateway.is_active for this tenant), on top of the same
 *    platform-level toggles still having to be on.
 */
class CryptoAvailabilityService {
    constructor() {
        this._cache = new Map();
    }

    /**
     * @param {string|null} ownerId - null in SINGLE mode; tenant's User._id in MULTI mode.
     * @returns {Promise<boolean>}
     */
    async isEnabledForOwner(ownerId = null) {
        const cacheKey = modeService.isSingleMode() ? '__single__' : (ownerId || '__none__');
        const cached = this._cache.get(cacheKey);
        const now = Date.now();

        if (cached && (now - cached.ts) < CACHE_TTL_MS) {
            return cached.value;
        }

        const value = await this._resolve(ownerId);
        this._cache.set(cacheKey, { value, ts: now });

        return value;
    }

    /**
     * Forget cached visibility — call after a known toggle change if you don't
     * want to wait out the TTL (no caller does this yet; the toggle lives in
     * koalabotbe, which this bot has no push channel for).
     */
    clearCache() {
        this._cache.clear();
    }

    async _resolve(ownerId) {
        try {
            const platformActive = await this._isPlatformActive();

            if (!platformActive) {
                return false;
            }

            if (modeService.isSingleMode()) {
                return true;
            }

            if (!ownerId) {
                return false;
            }

            const userGateway = await UserPaymentGateway.findOne({
                user_id: ownerId,
                gateway_type: GATEWAY_TYPE,
                is_active: true,
            }).lean();

            return !!userGateway;
        } catch (err) {
            console.error('[CryptoAvailabilityService] Failed to resolve availability:', err.message);
            return false;
        }
    }

    async _isPlatformActive() {
        const [gateway, method] = await Promise.all([
            PaymentGateway.findOne({ gateway_type: GATEWAY_TYPE, is_active: true }).lean(),
            PaymentMethod.findOne({ code: METHOD_CODE, is_active: true }).lean(),
        ]);

        if (!gateway || !method) {
            return false;
        }

        // bot_enabled is an additional, bot-only gate on top of is_active — missing
        // the field (pre-migration rows) must read as enabled, not disabled.
        return gateway.bot_enabled !== false;
    }
}

module.exports = new CryptoAvailabilityService();
