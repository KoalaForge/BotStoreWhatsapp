const clc = require('cli-color')
const { deleteQrisMessage } = require('./src/utils/deleteQrisMessage');
const moment = require('moment-timezone')
const { withRetry } = require('./src/utils/waRetry')
const { filterTransactionsByAllowlist } = require('./src/utils/localAllowlist')

const transactionRepository = require('./src/repositories/TransactionRepository');
const repositoryContext = require('./src/services/repositoryContext');

const qrisService = require('./src/services/qrisService');
const transactionService = require('./src/services/transactionService');
const waPaymentTriggerService = require('./src/services/waPaymentTriggerService');
const { resolveCollectingGateway } = require('./src/services/payment/settlementGateway');
const transactionItemsHelper = require('./src/utils/transactionItemsHelper');
const orderTransactionItemService = require('./src/services/orderTransactionItemService');
const orderService = require('./src/services/orderService');
const cartStockService = require('./src/services/cartStockService');
const waMessageFormatter = require('./src/utils/waMessageFormatter');

const PaymentMethod = require('./src/database/models/paymentMethodModel');
const modeService = require('./src/services/modeService');

// Shared delivery logic (extracted to avoid duplication with trigger API)
const { deliverTransaction } = require('./src/services/waTransactionDeliveryService');

// ---------------------------------------------------------------------------
// Polling-only helpers (expiry & reminders — not needed in trigger API)
// ---------------------------------------------------------------------------

/**
 * Handle an expired transaction (>= 6 minutes).
 * Deletes the QRIS message, cancels the transaction, restores stock, and
 * sends an expiry notification to the user.
 */
async function handleExpiredTransaction(sock, context, transaction, givenTimeString) {
    console.log(clc.green.bold("[ INFO ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Transaksi ${transaction.transactionId} telah kadaluarsa }`));

    // Delete the QRIS message via WhatsApp (never throws)
    await deleteQrisMessage(sock, transaction);

    try {
        // Owner top-up: ownerId is null in DB, use unscoped expire
        const isOwnerTopUp = !modeService.isSingleMode() && transaction.transaction_type === 'topup' && transaction.ownerId === null;
        if (isOwnerTopUp) {
            await transactionRepository.updateOneUnscoped(
                { transactionId: transaction.transactionId },
                { $set: { isCanceled: true, payment_status: 'expired' } }
            );
            // Also expire the platform record for owner top-up
            const TransactionModel = require('./src/database/models/transactionModels');
            await TransactionModel.updateOne(
                {
                    platform_reference: transaction.transactionId,
                    botId: null,
                    ownerId: null
                },
                { $set: { isCanceled: true, payment_status: 'expired' } }
            );
        } else {
            await transactionRepository.expireTransaction(context, transaction.transactionId);
            await transactionItemsHelper.restoreStockCompat(context, transaction);
        }

        const expiredMessage = waMessageFormatter.formatTransactionExpiredMessage({
            transactionId: transaction.transactionId,
            transaction_type: transaction.transaction_type || 'product',
            expiredDate: givenTimeString
        });

        await withRetry(() => sock.sendMessage(
            transaction.chatId,
            { text: expiredMessage }
        ));
    } catch (err) {
        console.log(clc.red.bold("[ ERROR ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Error processing expired transaction ${err.message}`));
    }
}

/**
 * Send a payment-about-to-expire reminder (>= 5 minutes, < 6 minutes)
 * and flag the transaction so the reminder is only sent once.
 */
async function handleTransactionReminder(sock, context, transaction) {
    console.log(clc.green.bold("[ INFO ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Transaksi ${transaction.transactionId} hampir kadaluarsa }`));

    await transactionRepository.updateOne(context, { transactionId: transaction.transactionId, isSuccess: false, isCanceled: false }, { $set: { isReminded: true } })

    const reminderMessage = waMessageFormatter.formatPaymentReminderMessage({
        transactionId: transaction.transactionId
    });

    await withRetry(() => sock.sendMessage(
        transaction.chatId,
        { text: reminderMessage }
    ));
}

// ---------------------------------------------------------------------------
// Payment detection & delivery (polling path)
// ---------------------------------------------------------------------------

/**
 * Detect whether payment has been made and, if so, deliver the product or
 * top-up. Uses early returns to flatten the previously nested logic.
 */
async function detectPaymentAndDeliver(sock, context, transaction, statusData) {
    const isAlreadyPaid = transaction.isSuccess === true;
    const isPaymentSuccess = statusData.success;

    let shouldDeliver = isAlreadyPaid;
    let paymentTimeString = moment(transaction.updatedAt).tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss');
    let paymentDate = null;

    if (!isAlreadyPaid && isPaymentSuccess) {
        paymentTimeString = statusData.date;
        const paymentTime = moment(paymentTimeString, "YYYY-MM-DD HH:mm:ss");
        const payDiffMinutes = moment().diff(paymentTime, 'minutes');

        if (payDiffMinutes < 7) {
            shouldDeliver = true;

            if (transaction.paid_at) {
                paymentDate = new Date(transaction.paid_at);
            } else {
                paymentDate = paymentTime.toDate();
            }
        }
    }

    if (!shouldDeliver) return;

    const isOwnerTopUp = !modeService.isSingleMode() && (transaction.transaction_type || 'product') === 'topup' && transaction.ownerId === null;

    // Backfill settlement fields when a paid-but-unsettled transaction is
    // observed (e.g. Laravel wrote isSuccess/paid_at direct to Mongo without
    // hitting the trigger API). Idempotent — no-op if fields already set or
    // transaction is not eligible (SINGLE mode, balance, topup, etc.).
    if (isAlreadyPaid && !isOwnerTopUp) {
        await waPaymentTriggerService.backfillSettlementIfMissing(transaction);
    }

    // Only mark as success if not already paid (trigger API or webhook already did this)
    if (!isAlreadyPaid) {
        if (isOwnerTopUp) {
            await transactionService.markOwnerTopUpSuccess(
                transaction.transactionId, paymentDate, null, { markDelivered: true }
            );
        } else {
            const { useOwnCredentials } = await resolveCollectingGateway(transaction.ownerId, transaction.payment_method_code);
            await transactionService.markTransactionSuccess(context, transaction.transactionId, paymentDate, useOwnCredentials, !transaction.cart_lines?.length);
        }
    }

    if (!isOwnerTopUp) {
        const items = await orderTransactionItemService.getTransactionItems(context, transaction.transactionId);
        if (transaction.cart_lines?.length) {
            // Delivery settles again, so a failure here only waits for that retry
            await cartStockService.settle(context, transaction, items)
                .catch((err) => console.error('[ cart ] settle failed:', err.message));
        } else {
            for (const item of items) {
                await orderService.finalizeTrackedStock(context, {
                    stockItems: item.data,
                    isReseller: transaction.is_reseller_order === true,
                    transactionId: transaction.transactionId,
                    orderItemId: item._id
                });
            }
        }

        // Paid: count flash sale units as sold (display counter, idempotent, best-effort)
        await transactionItemsHelper.markFlashSoldCompat(context, transaction)
            .catch((err) => console.error('[ ProcessTransaction ] markFlashSold failed:', err.message));
    }

    // Deliver via shared service (handles QRIS message deletion + handler dispatch)
    await deliverTransaction(sock, transaction, paymentTimeString);
}

// ---------------------------------------------------------------------------
// Per-transaction processing
// ---------------------------------------------------------------------------

/**
 * Resolve a transaction's expiry and reminder instants.
 *
 * Rows written after expires_at was introduced carry their own window
 * (6 min for QRIS, 15-60 min for AutoGoPay channels). Rows from before
 * that — or any row where it's still null for another reason — fall back
 * to the original hardcoded 6-minute computation from formattedDate, so
 * behaviour for those is unchanged.
 *
 * Reminder fires exactly 1 minute before expiry. For the legacy 6-minute
 * case that lands at the 5-minute mark — the same threshold the old
 * `diffMinutes >= 5` check used — so this is not a behaviour change for
 * existing QRIS transactions, only a generalization for new ones.
 *
 * @param {Object} transaction
 * @returns {{expiresAt: moment.Moment, reminderAt: moment.Moment}}
 */
function _resolveExpiry(transaction) {
    const givenTime = moment(transaction.formattedDate, "YYYY-MM-DD HH:mm:ss");
    const expiresAt = transaction.expires_at
        ? moment(transaction.expires_at)
        : givenTime.clone().add(6, 'minutes');
    const reminderAt = expiresAt.clone().subtract(1, 'minutes');

    return { expiresAt, reminderAt };
}

/**
 * Process a single pollable transaction: check expiry, send reminders,
 * detect payment, and deliver.
 */
async function processOneTransaction(sock, transaction, statusData) {
    const context = await repositoryContext.createContext(transaction.botId, transaction.ownerId);

    const currentTime = moment();
    const { expiresAt, reminderAt } = _resolveExpiry(transaction);

    // Expiry and reminders are about paying: once paid, only delivery is left
    if (transaction.isSuccess !== true) {
        if (currentTime.isSameOrAfter(expiresAt)) {
            await handleExpiredTransaction(sock, context, transaction, transaction.formattedDate);
            return;
        }

        if (currentTime.isSameOrAfter(reminderAt) && transaction.isReminded === false) {
            await handleTransactionReminder(sock, context, transaction);
        }
    }

    await detectPaymentAndDeliver(sock, context, transaction, statusData);
}

/**
 * Handle expiry and reminders for webhook_only transactions.
 * These transactions are NOT polled for payment status (no HTTP call to gateway),
 * but they still need to expire and get a reminder — see _resolveExpiry().
 */
async function processExpiryAndReminders(sock, transaction) {
    if (transaction.isSuccess === true) return;

    const context = await repositoryContext.createContext(transaction.botId, transaction.ownerId);

    const currentTime = moment();
    const { expiresAt, reminderAt } = _resolveExpiry(transaction);

    if (currentTime.isSameOrAfter(expiresAt)) {
        await handleExpiredTransaction(sock, context, transaction, transaction.formattedDate);
        return;
    }

    if (currentTime.isSameOrAfter(reminderAt) && transaction.isReminded === false) {
        await handleTransactionReminder(sock, context, transaction);
    }
}

// ---------------------------------------------------------------------------
// Processing mode resolution
// ---------------------------------------------------------------------------

// In-memory cache for webhook_only payment method codes.
// Payment method config changes are rare (admin-driven), so a 60s TTL is safe.
const _webhookOnlyCache = { codes: null, ts: 0 };
const WEBHOOK_ONLY_CACHE_TTL_MS = 60_000;

/**
 * Resolve which payment method codes are webhook_only.
 * Reads from payment_methods collection (managed by koalabotbe, READ-ONLY).
 * Returns a Set of payment_method_codes that should NOT be polled.
 * Result is cached for 60 seconds to avoid a DB query every 3-second cycle.
 *
 * @param {string[]} codes - Unique payment_method_code values from pending transactions
 * @returns {Promise<Set<string>>}
 */
async function resolveWebhookOnlyCodes(codes) {
    if (codes.length === 0) return new Set();

    const now = Date.now();
    if (_webhookOnlyCache.codes !== null && (now - _webhookOnlyCache.ts) < WEBHOOK_ONLY_CACHE_TTL_MS) {
        return _webhookOnlyCache.codes;
    }

    const methods = await PaymentMethod.find({
        code: { $in: codes },
        is_active: true
    }).select('code configuration').lean();

    const webhookOnlyCodes = new Set();
    for (const m of methods) {
        const mode = m.configuration?.processing_mode;
        if (mode === 'webhook_only') {
            webhookOnlyCodes.add(m.code);
        }
    }

    _webhookOnlyCache.codes = webhookOnlyCodes;
    _webhookOnlyCache.ts = now;
    return webhookOnlyCodes;
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Cheap socket-liveness probe so we don't fire WhatsApp calls on a half-dead
 * sock during reconnect. Baileys' WS lives at sock.ws with standard WebSocket
 * readyState (1 = OPEN). When sock is null or WS isn't OPEN, abort the tick.
 */
function _sockReady(sock, signal) {
    if (signal?.aborted) return false;
    if (!sock) return false;
    const rs = sock.ws?.readyState;
    if (rs !== undefined && rs !== 1) return false;
    return true;
}

async function ProcessingTransaction(sock, botId = null, opts = {}) {
    const { signal } = opts;
    // Bail dini bila socket sudah tidak hidup. Cegah Promise.race timeout
    // race 15s di setInterval caller saat 408 fire mid-tick.
    if (!_sockReady(sock, signal)) return;
    try {
        const baseConditions = [
            {
                $or: [
                    { isSuccess: false, isCanceled: false },
                    { isSuccess: true, isDelivered: false, isCanceled: false }
                ]
            }
        ];

        if (modeService.isSingleMode()) {
            baseConditions.push(
                {
                    $or: [
                        { orderChannel: "whatsapp" },
                        { orderChannel: { $exists: false } },
                        { orderChannel: null }
                    ]
                },
                { botId: null },
                { ownerId: null }
            );
        } else {
            // MULTI mode: filter by botId, ownerId, orderChannel
            baseConditions.push(
                {
                    $or: [
                        { orderChannel: "whatsapp" },
                        { orderChannel: { $exists: false } },
                        { orderChannel: null }
                    ]
                },
                { botId: { $ne: null } },
                {
                    $or: [
                        { ownerId: { $ne: null } },
                        { ownerId: null, transaction_type: 'topup' }
                    ]
                }
            );
        }

        const queryFilter = { $and: baseConditions };

        if (botId) {
            queryFilter.botId = botId;
        }

        // LOCAL_ALLOWLIST: only transactions of allowed chats are touched at all.
        const pendingTransactions = filterTransactionsByAllowlist(
            await transactionRepository.findAllUnscoped(queryFilter)
        );

        if (pendingTransactions.length === 0) return;

        // Recheck readiness after the DB roundtrip — sock may have died during it.
        if (!_sockReady(sock, signal)) return;

        // Resolve which payment methods are webhook_only (should not be polled for payment status)
        // SINGLE mode: always poll everything (no processing_mode filtering)
        let pollableTransactions;
        let webhookOnlyTransactions;

        // Unpaid crypto is only ever confirmed by koalabotbe's webhook: asking a QRIS
        // gateway about it could match someone else's payment of the same amount
        const isUnpaidCrypto = t => !t.isSuccess && String(t.payment_method_code || '').startsWith('wolvpay');

        if (modeService.isSingleMode()) {
            pollableTransactions = pendingTransactions.filter(t => !isUnpaidCrypto(t));
            webhookOnlyTransactions = pendingTransactions.filter(isUnpaidCrypto);
        } else {
            const uniqueCodes = [...new Set(pendingTransactions.map(t => t.payment_method_code).filter(Boolean))];
            const webhookOnlyCodes = await resolveWebhookOnlyCodes(uniqueCodes);

            pollableTransactions = [];
            webhookOnlyTransactions = [];

            for (const t of pendingTransactions) {
                if (isUnpaidCrypto(t) || (webhookOnlyCodes.has(t.payment_method_code) && !t.isSuccess)) {
                    webhookOnlyTransactions.push(t);
                } else {
                    pollableTransactions.push(t);
                }
            }
        }

        // Payment status checks ONLY for pollable transactions
        // Skip gateway API call for transactions already marked paid (by trigger API)
        const statusResults = await Promise.all(pollableTransactions.map(t => {
            if (t.isSuccess) {
                // Already paid (by trigger API or webhook) — skip expensive HTTP call
                return Promise.resolve({
                    success: true,
                    date: moment(t.paid_at || t.updatedAt).tz('Asia/Jakarta').format('YYYY-MM-DD HH:mm:ss')
                });
            }
            return qrisService.checkPaymentStatus({
                referenceId: t.gateway_reference || t.transactionId,
                amount: t.totalPrice,
                ownerId: t.ownerId
            });
        }));

        // Recheck readiness — statusResults can take seconds for gateway HTTP.
        if (!_sockReady(sock, signal)) return;

        // Process all transactions concurrently — each is independent.
        // Promise.allSettled ensures one failing tx doesn't block others.
        const pollableResults = await Promise.allSettled(
            pollableTransactions.map((t, idx) => processOneTransaction(sock, t, statusResults[idx]))
        );
        for (const [idx, result] of pollableResults.entries()) {
            if (result.status === 'rejected') {
                console.error(clc.red.bold("[ ERROR ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` processOneTransaction ${pollableTransactions[idx].transactionId}: ${result.reason?.message}`));
            }
        }

        // Process webhook-only transactions concurrently (expiry + reminders only)
        await Promise.allSettled(
            webhookOnlyTransactions.map(t => processExpiryAndReminders(sock, t))
        );
    } catch (error) {
        console.error(clc.red.bold("[ ERROR ]") + ` [${moment().format('HH:mm:ss')}]:` + clc.blueBright(` Error add Transaction Queue : ${error.message}`));
    }
};

module.exports = ProcessingTransaction
