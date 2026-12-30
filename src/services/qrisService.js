const moment = require('moment-timezone');
const paymentGatewayFactory = require('./payment/PaymentGatewayFactory');
const gatewayResolverService = require('./payment/GatewayResolverService');
const modeService = require('./modeService');
const transactionService = require('./transactionService');
const settingsService = require('./settingsService');
const { formatMoney } = require('../database/models/money');
const TransactionRepository = require('../repositories/TransactionRepository');

class QRISService {
    constructor() {
        this.paymentGateway = null;
    }

    /**
     * Resolve payment gateway based on mode and context
     * - SINGLE mode: cached singleton from .env
     * - MULTI mode: dynamic per-owner resolution via GatewayResolverService
     * @param {Object|null} ctx - WaCtx context (for ownerId in MULTI mode)
     * @returns {Promise<{gateway: BasePaymentGateway, feeConfig: Object|null, paymentMethodCode: string}>}
     * @private
     */
    async _resolvePaymentGateway(ctx = null, gatewayType = null) {
        if (gatewayType) {
            return await gatewayResolverService.resolveGatewayByType(ctx?.repositoryContext?.ownerId ?? null, gatewayType);
        }

        if (modeService.isSingleMode()) {
            return this._envFallback();
        }

        const ownerId = ctx?.repositoryContext?.ownerId;

        if (!ownerId) {
            return this._envFallback();
        }
        return await gatewayResolverService.resolveGateway(ownerId);
    }

    /**
     * .env fallback for when ownerId is not available in MULTI mode
     * @returns {{gateway: BasePaymentGateway, feeConfig: null, paymentMethodCode: string}}
     * @private
     */
    _envFallback() {
        if (!this.paymentGateway) {
            this.paymentGateway = paymentGatewayFactory.createGateway();
        }
        return {
            gateway: this.paymentGateway,
            feeConfig: null,
            paymentMethodCode: this.paymentGateway.getPaymentMethodCode()
        };
    }

    /**
     * Calculate payment gateway fee based on settings
     * @param {number} amount - Original amount
     * @param {BasePaymentGateway} gateway - Payment gateway instance
     * @param {Object|null} ctx - Context for accessing settings
     * @param {Object|null} feeConfig - Fee config from GatewayResolverService
     * @param {boolean} honorFeePaidBy - Whether to honor /setfee setting
     * @returns {Promise<{fee: number, totalAmount: number, customerPays: number, feeDisplay: Object}>}
     * @private
     */
    async _calculateGatewayFee(amount, gateway, ctx = null, feeConfig = null, honorFeePaidBy = true) {
        const { fee, feeDisplay } = gateway.requiresUniqueCode
            ? await this._computeFeeWithCollisionCheck(amount, gateway, feeConfig, ctx)
            : this._computeFee(amount, gateway, feeConfig);

        let feePaidBy = 'customer';
        if (honorFeePaidBy) {
            const settings = await settingsService.getSettings(ctx);
            feePaidBy = settings?.feePaidBy || 'customer';
        }

        const customerPays = feePaidBy === 'merchant' ? amount : amount + fee;

        return {
            fee,
            totalAmount: amount + fee,
            customerPays,
            feeDisplay
        };
    }

    /**
     * Generate a unique fee code for gateways that use amount-based transaction matching
     * @private
     */
    async _computeFeeWithCollisionCheck(amount, gateway, feeConfig, ctx) {
        const context = ctx?.repositoryContext || {};
        const transactionRepo = TransactionRepository;
        const paymentMethodCode = gateway.getPaymentMethodCode();

        for (let attempt = 0; attempt < 10; attempt++) {
            const result = gateway.computeFee(amount);
            const candidateTotal = amount + result.fee;

            const collision = await transactionRepo.findOne(context, {
                totalPrice: candidateTotal,
                payment_method_code: paymentMethodCode,
                isSuccess: false,
                isCanceled: false
            });

            if (!collision) return result;
        }

        throw new Error('Tidak dapat memproses pembayaran saat ini, coba beberapa saat lagi.');
    }

    /**
     * Compute fee amount and display info from feeConfig or gateway defaults
     * @private
     */
    _computeFee(amount, gateway, feeConfig) {
        if (!feeConfig || feeConfig.fee == null) {
            if (typeof gateway.computeFee === 'function') {
                return gateway.computeFee(amount);
            }

            const feePercentage = gateway.getFeePercentage();
            const feeFixed = gateway.getFeeFixed ? gateway.getFeeFixed() : 0;
            const fee = Math.ceil(amount * feePercentage) + feeFixed;
            return {
                fee,
                feeDisplay: {
                    percentage: feePercentage > 0 ? feePercentage : null,
                    fixed: feeFixed > 0 ? feeFixed : null
                }
            };
        }

        if (feeConfig.feeType === 'percentage') {
            const feeFixed = feeConfig.feeFixed || 0;
            const fee = Math.ceil(amount * feeConfig.fee / 100) + feeFixed;
            return {
                fee,
                feeDisplay: {
                    percentage: feeConfig.fee / 100,
                    fixed: feeFixed > 0 ? feeFixed : null
                }
            };
        }

        return {
            fee: Math.round(feeConfig.fee),
            feeDisplay: { percentage: null, fixed: feeConfig.fee }
        };
    }

    /**
     * Validate amount against min/max from payment method config
     * @private
     */
    _validateAmount(amount, feeConfig) {
        if (!feeConfig) return;

        if (feeConfig.minAmount != null && feeConfig.minAmount > 0 && amount < feeConfig.minAmount) {
            throw new Error(`Nominal terlalu kecil. Minimal transaksi adalah ${formatMoney(feeConfig.minAmount)}`);
        }

        if (feeConfig.maxAmount != null && feeConfig.maxAmount > 0 && amount > feeConfig.maxAmount) {
            throw new Error(`Nominal terlalu besar. Maksimal transaksi adalah ${formatMoney(feeConfig.maxAmount)}`);
        }
    }

    /**
     * Format fee label for display messages
     * @private
     */
    _formatFeeLabel(feeDisplay) {
        if (!feeDisplay) return '';
        const { percentage, fixed } = feeDisplay;

        if (percentage && fixed) {
            const pct = (percentage * 100).toFixed(1).replace(/\.0$/, '');
            return ` (Rp ${fixed.toLocaleString('id-ID')} + ${pct}%)`;
        }

        if (percentage) {
            const pct = (percentage * 100).toFixed(1).replace(/\.0$/, '');
            return ` (${pct}%)`;
        }

        return '';
    }

    /**
     * Generate QRIS and create transaction for top-up
     * @param {Object} params - Parameters for top-up
     * @param {Object} params.ctx - WaCtx context
     * @param {number} params.nominal - Top-up amount (before fee)
     * @returns {Promise<Object>}
     */
    async generateTopUpQRIS({ ctx, nominal }) {
        const userId = ctx.from;
        const uniqCode = await transactionService.generateTransactionId('topup', ctx);

        const { gateway: paymentGateway, feeConfig, paymentMethodCode } = await this._resolvePaymentGateway(ctx);
        this._validateAmount(nominal, feeConfig);

        const { fee, totalAmount, customerPays, feeDisplay } = await this._calculateGatewayFee(nominal, paymentGateway, ctx, feeConfig, false);

        const qrisAmount = paymentGateway.usesBaseAmount ? nominal : customerPays;

        const qrisResult = await paymentGateway.createQRIS({
            amount: qrisAmount,
            referenceId: uniqCode,
            customerId: userId.toString(),
            customerName: 'KOALASTORE WA',
            customerPhone: '0000000000',
            customerEmail: 'no@email.com',
            paymentMethodCode,
            ctx
        });

        const currentTime = moment().tz('Asia/Jakarta').format('DD/MM/YYYY HH:mm:ss');
        // Use the gateway's own expiry when it reports one (e.g. AutoGoPay's
        // Interactive channel is 60 minutes, InstaQRIS/BCA/OVO 15) instead of
        // always assuming 6 minutes — every gateway already returns `expired`
        // (see BasePaymentGateway.createQRIS docblock), this just stops
        // ignoring it here. For the existing 6-minute gateways this computes
        // to the same displayed time as before.
        const expirationTime = qrisResult.expired
            ? moment.tz(qrisResult.expired, 'YYYYMMDDHHmmss', 'Asia/Jakarta').toDate()
            : new Date(Date.now() + 6 * 60 * 1000);
        const formattedTime = new Date(expirationTime)
            .toLocaleTimeString("en-US", { timeZone: "Asia/Jakarta", hour12: false })
            .slice(0, 5);

        const messageText = this._formatTopUpMessage({
            nominal,
            currentTime,
            uniqCode,
            formattedTime,
            fee,
            customerPays,
            feeDisplay,
            payment: qrisResult,
        });

        return {
            qrisImage: qrisResult.imageBuffer,
            transactionId: uniqCode,
            messageText,
            formattedDate: moment().tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss'),
            formattedDateFile: moment().tz('Asia/Jakarta').format('DDMMYYYY'),
            fee,
            totalAmount: paymentGateway.usesBaseAmount ? nominal : customerPays,
            originalAmount: nominal,
            paymentMethodCode,
            gatewayReference: qrisResult.reference ?? qrisResult.raw?.data?.reference ?? qrisResult.raw?.data?.qris_id ?? null,
            expiresAt: expirationTime,
            payment: qrisResult
        };
    }

    /**
     * Generate QRIS for owner platform top-up.
     * ALWAYS uses .env gateway (platform gateway).
     */
    async generateOwnerTopUpQRIS({ ctx, nominal }) {
        const userId = ctx.from;
        const uniqCode = await transactionService.generateTransactionId('topup', ctx);

        const { gateway: paymentGateway, feeConfig, paymentMethodCode } = this._envFallback();
        this._validateAmount(nominal, feeConfig);

        const { fee, totalAmount, customerPays, feeDisplay } = await this._calculateGatewayFee(nominal, paymentGateway, null, feeConfig, false);

        const qrisAmount = paymentGateway.usesBaseAmount ? nominal : customerPays;

        const qrisResult = await paymentGateway.createQRIS({
            amount: qrisAmount,
            referenceId: uniqCode,
            customerId: userId.toString(),
            customerName: 'KOALASTORE WA',
            customerPhone: '0000000000',
            customerEmail: 'no@email.com',
            paymentMethodCode,
            ctx
        });

        const currentTime = moment().tz('Asia/Jakarta').format('DD/MM/YYYY HH:mm:ss');
        // Use the gateway's own expiry when it reports one (e.g. AutoGoPay's
        // Interactive channel is 60 minutes, InstaQRIS/BCA/OVO 15) instead of
        // always assuming 6 minutes — every gateway already returns `expired`
        // (see BasePaymentGateway.createQRIS docblock), this just stops
        // ignoring it here. For the existing 6-minute gateways this computes
        // to the same displayed time as before.
        const expirationTime = qrisResult.expired
            ? moment.tz(qrisResult.expired, 'YYYYMMDDHHmmss', 'Asia/Jakarta').toDate()
            : new Date(Date.now() + 6 * 60 * 1000);
        const formattedTime = new Date(expirationTime)
            .toLocaleTimeString("en-US", { timeZone: "Asia/Jakarta", hour12: false })
            .slice(0, 5);

        const messageText = this._formatOwnerTopUpMessage({
            nominal,
            currentTime,
            uniqCode,
            formattedTime,
            fee,
            customerPays,
            feeDisplay,
            payment: qrisResult,
        });

        return {
            qrisImage: qrisResult.imageBuffer,
            transactionId: uniqCode,
            messageText,
            formattedDate: moment().tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss'),
            formattedDateFile: moment().tz('Asia/Jakarta').format('DDMMYYYY'),
            fee,
            totalAmount: paymentGateway.usesBaseAmount ? nominal : customerPays,
            originalAmount: nominal,
            paymentMethodCode,
            gatewayReference: qrisResult.reference ?? qrisResult.raw?.data?.reference ?? qrisResult.raw?.data?.qris_id ?? null,
            expiresAt: expirationTime,
            payment: qrisResult
        };
    }

    /**
     * Generate QRIS for product purchase
     */
    async generateProductQRIS({ ctx, totalAmount, orderAmount, price, productName, cartLines = null, fee = 0, voucherCode = null, voucherDiscount = 0, gatewayType = null }) {
        const userId = ctx.from;
        const uniqCode = await transactionService.generateTransactionId('product', ctx);

        const { gateway: paymentGateway, feeConfig, paymentMethodCode } = await this._resolvePaymentGateway(ctx, gatewayType);
        this._validateAmount(totalAmount, feeConfig);
        // Resolution falls back to the default gateway when crypto is not configured
        if (gatewayType && paymentGateway.getName() !== 'WolvPay') {
            throw new Error('Pembayaran crypto sedang tidak tersedia.');
        }

        // Crypto adds its own charge on top of what the buyer sends, inside the gateway
        const isCrypto = gatewayType === 'wolvpay';
        const { fee: gatewayFee, customerPays, feeDisplay } = isCrypto
            ? { fee: 0, customerPays: totalAmount, feeDisplay: null }
            : await this._calculateGatewayFee(totalAmount, paymentGateway, ctx, feeConfig);

        const qrisAmount = paymentGateway.usesBaseAmount ? totalAmount : customerPays;

        const qrisResult = await paymentGateway.createQRIS({
            amount: qrisAmount,
            referenceId: uniqCode,
            customerId: userId.toString(),
            customerName: 'KOALASTORE WA',
            customerPhone: '0000000000',
            customerEmail: 'no@email.com',
            paymentMethodCode,
            ctx
        });

        // Use the gateway's own expiry when it reports one (e.g. AutoGoPay's
        // Interactive channel is 60 minutes, InstaQRIS/BCA/OVO 15) instead of
        // always assuming 6 minutes — every gateway already returns `expired`
        // (see BasePaymentGateway.createQRIS docblock), this just stops
        // ignoring it here. For the existing 6-minute gateways this computes
        // to the same displayed time as before.
        const expirationTime = qrisResult.expired
            ? moment.tz(qrisResult.expired, 'YYYYMMDDHHmmss', 'Asia/Jakarta').toDate()
            : new Date(Date.now() + 6 * 60 * 1000);
        const formattedTime = new Date(expirationTime)
            .toLocaleTimeString("en-US", { timeZone: "Asia/Jakarta", hour12: false })
            .slice(0, 5);

        const markup = isCrypto ? qrisResult.markupAmount ?? 0 : 0;
        const messageText = this._formatProductQRISMessage({
            cartLines,
            productName,
            price,
            uniqCode,
            orderAmount,
            totalAmount,
            formattedTime,
            voucherCode,
            voucherDiscount,
            gatewayFee: isCrypto ? markup : gatewayFee,
            customerPays: customerPays + markup,
            feeDisplay,
            payment: qrisResult
        });

        return {
            qrisImage: qrisResult.imageBuffer,
            transactionId: uniqCode,
            messageText,
            formattedDate: moment().tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss'),
            formattedDateFile: moment().tz('Asia/Jakarta').format('YYYY-MM-DD_HH-mm-ss'),
            gatewayFee,
            finalAmount: paymentGateway.usesBaseAmount ? totalAmount : customerPays,
            // Who really paid the fee: the buyer only does when the QR amount carries it
            feePaidBy: !isCrypto && qrisAmount === totalAmount ? 'merchant' : 'customer',
            paymentMethodCode,
            gatewayReference: qrisResult.reference ?? qrisResult.raw?.data?.reference ?? qrisResult.raw?.data?.qris_id ?? null,
            expiresAt: expirationTime,
            payment: qrisResult
        };
    }

    /**
     * Check payment status for a transaction
     * @param {Object} params
     * @param {string} params.referenceId - Transaction reference ID
     * @param {number} params.amount - Transaction amount
     * @param {string} [params.ownerId] - Owner ID for MULTI mode gateway resolution
     * @returns {Promise<{success: boolean, amount?: number, date?: string}>}
     */
    async checkPaymentStatus({ referenceId, amount, ownerId = null }) {
        const gateway = await this._resolveGatewayForStatusCheck(ownerId);
        return await gateway.checkPaymentStatus({ referenceId, amount });
    }

    /**
     * Resolve gateway for payment status checking
     * @private
     */
    async _resolveGatewayForStatusCheck(ownerId) {
        if (ownerId && modeService.isMultiMode()) {
            const resolved = await gatewayResolverService.resolveGateway(ownerId);
            return resolved.gateway;
        }

        if (!this.paymentGateway) {
            this.paymentGateway = paymentGatewayFactory.createGateway();
        }
        return this.paymentGateway;
    }

    /**
     * Format top-up message (WhatsApp markdown)
     * @private
     */
    _formatTopUpMessage({ nominal, currentTime, uniqCode, formattedTime, fee = 0, customerPays = null, feeDisplay = null, payment = null }) {
        let text = `> *Top-Up Saldo*\n\n`;
        text += `*ID:* \`${uniqCode}\`\n`;
        text += `*Jenis:* Top-Up Saldo\n`;
        text += `*Nominal:* ${formatMoney(nominal)}\n`;

        if (fee > 0) {
            const feeLabel = this._formatFeeLabel(feeDisplay);
            text += `*Biaya Gateway${feeLabel}:* ${formatMoney(fee)}\n`;

            if (customerPays === nominal) {
                text += `*Biaya ditanggung:* Merchant\n`;
                text += `*Total Bayar:* ${formatMoney(nominal)}\n`;
            } else {
                text += `*Total Bayar:* ${formatMoney(customerPays)}\n`;
            }
        } else {
            text += `*Total Bayar:* ${formatMoney(nominal)}\n`;
        }

        text += `*Waktu:* ${currentTime}\n\n`;
        text += this._formatPaymentInstruction(payment, formattedTime);
        text += `Ketik *batal* untuk membatalkan.`;
        return text;
    }

    /**
     * Format owner platform top-up message (WhatsApp markdown)
     * @private
     */
    _formatOwnerTopUpMessage({ nominal, currentTime, uniqCode, formattedTime, fee = 0, customerPays = null, feeDisplay = null, payment = null }) {
        let text = `> *Top-Up Saldo Platform*\n\n`;
        text += `*ID:* \`${uniqCode}\`\n`;
        text += `*Jenis:* Top-Up Saldo Platform\n`;
        text += `*Nominal:* ${formatMoney(nominal)}\n`;

        if (fee > 0) {
            const feeLabel = this._formatFeeLabel(feeDisplay);
            text += `*Biaya Gateway${feeLabel}:* ${formatMoney(fee)}\n`;

            if (customerPays === nominal) {
                text += `*Biaya ditanggung:* Merchant\n`;
                text += `*Total Bayar:* ${formatMoney(nominal)}\n`;
            } else {
                text += `*Total Bayar:* ${formatMoney(customerPays)}\n`;
            }
        } else {
            text += `*Total Bayar:* ${formatMoney(nominal)}\n`;
        }

        text += `*Waktu:* ${currentTime}\n\n`;
        text += this._formatPaymentInstruction(payment, formattedTime);
        text += `Ketik *batal* untuk membatalkan.`;
        return text;
    }

    /**
     * Format product QRIS message (WhatsApp markdown)
     * @private
     */
    _formatProductQRISMessage({ cartLines = null, productName, price, uniqCode, orderAmount, totalAmount, formattedTime, voucherCode = null, voucherDiscount = 0, gatewayFee = 0, customerPays = null, feeDisplay = null, payment = null }) {
        let text = `> *Pesanan Dikonfirmasi*\n\n`;
        text += `*Produk:* "${productName}"\n`;
        text += cartLines ? `${cartLines}\n` : `*Harga:* Rp ${parseInt(price).toLocaleString('id-ID')}\n`;
        text += `*ID Transaksi:* \`${uniqCode}\`\n`;
        text += `*Jumlah:* ${orderAmount}x\n`;

        const subtotal = voucherCode && voucherDiscount > 0 ? totalAmount + voucherDiscount : totalAmount;

        text += `\n*Rincian Pembayaran*\n`;
        text += `*Subtotal:* Rp ${subtotal.toLocaleString('id-ID')}\n`;

        if (voucherCode && voucherDiscount > 0) {
            text += `*Voucher (${voucherCode}):* -Rp ${voucherDiscount.toLocaleString('id-ID')}\n`;
            text += `*Setelah Voucher:* Rp ${totalAmount.toLocaleString('id-ID')}\n`;
        }

        if (gatewayFee > 0) {
            const feeLabel = this._formatFeeLabel(feeDisplay);
            text += `*Biaya Gateway${feeLabel}:* Rp ${gatewayFee.toLocaleString('id-ID')}\n`;

            if (customerPays === totalAmount) {
                text += `*Ditanggung:* Merchant\n`;
                text += `*Total Bayar:* Rp ${totalAmount.toLocaleString('id-ID')}\n`;
            } else {
                text += `*Total Bayar:* Rp ${customerPays.toLocaleString('id-ID')}\n`;
            }
        } else {
            text += `*Total Bayar:* Rp ${totalAmount.toLocaleString('id-ID')}\n`;
        }

        text += `\n${this._formatPaymentInstruction(payment, formattedTime)}`;
        text += `_Pesanan akan dibatalkan otomatis jika melewati batas waktu._`;
        return text;
    }

    _formatPaymentInstruction(payment, formattedTime) {
        // Crypto: the exact amount and the address replace the QRIS wording
        if (payment?.coinAddress) {
            const coin = payment.coin === 'bep20_usdt' ? 'USDT (BEP20)' : payment.coin;
            return `*Jumlah dikirim:* \`${payment.coinAmount}\` ${coin}\n*Alamat wallet:*\n\`${payment.coinAddress}\`\n\n`
                + '⚠️ Kirim *tepat* sejumlah di atas ke alamat tersebut. Jumlah yang kurang tidak diproses otomatis.\n';
        }
        // Channels with no QR at all (e.g. AutoGoPay OVO) hand back a
        // pre-built transfer instruction string instead of qrString/qrUrl —
        // the generic "scan the QRIS above" notice below is actively wrong
        // there since there is no QRIS above.
        if (payment?.paymentInstructions) {
            return `${payment.paymentInstructions}\n\n_Selesaikan pembayaran sebelum ${formattedTime} WIB._\n\n`;
        }

        if (!payment || String(payment.channel || '').toLowerCase() === 'qris') {
            return `_Selesaikan pembayaran sebelum ${formattedTime} WIB dengan scan QRIS di atas._\n\n`;
        }

        const lines = [`*Metode:* ${payment.channel}`];
        if (payment.virtualAccount) lines.push(`*Nomor VA:* \`${payment.virtualAccount}\``);
        if (payment.paymentUrl) lines.push(`*Link Pembayaran:* ${payment.paymentUrl}`);
        if (payment.retailCode) lines.push(`*Kode Pembayaran:* \`${payment.retailCode}\``);
        if (payment.qrContent) lines.push(`*Kode QR:* \`${payment.qrContent}\``);
        lines.push(`_Selesaikan pembayaran sebelum ${formattedTime} WIB._`, '');
        return `${lines.join('\n')}\n`;
    }
}

module.exports = new QRISService();
