const actions = require('../actions');
const { prepareOrder } = require('../actions/showPesanan');
const command = require('../command/exportCommand');
const voucherState = require('../state/voucherState');
const snkState = require('../state/snkState');
const addStockState = require('../state/addStockState');
const delStockState = require('../state/delStockState');
const buyerNotesState = require('../state/buyerNotesState');
const screenState = require('../state/screenState');
const menuCooldownState = require('../state/menuCooldownState');
const transactionService = require('../services/transactionService');
const { isFeatureEnabled } = require('../utils/featureFlags');
const { resolveTap } = require('../utils/callbackIds');
const { registerButtonActions } = require('../command/publicCommand/buttonCommands');
const lapor = require('../command/publicCommand/lapor');

// Top-up preset nominals mapped to number keys 1-4 (same list as the top-up buttons)
const { TOPUP_PRESETS, buildQuantityMenu } = require('../utils/choiceScreens');
const { buildOrderMenuText } = require('../utils/orderMenuText');

/**
 * Registers all hears and action handlers on the WhatsApp message router.
 * Uses screen-based text routing instead of button callbacks.
 *
 * @param {MessageRouter} router - The WhatsApp message router
 */
function registerHandlers(router) {
    // ============================================
    // TAP TRANSLATOR (button / list taps → typed input)
    // ============================================
    // A tap becomes the exact text the user would have typed, so taps and the
    // old number/command flow share one handler path. A tap whose screen no
    // longer matches (user moved on, or the 15-minute session expired) is
    // answered with the fresh menu instead of running the wrong action.
    router.use(async (ctx, next) => {
        if (!ctx.isCallback) return next();

        const userId = ctx.from;
        const state = screenState.getScreen(userId);
        const resolved = resolveTap(ctx.callbackData, state?.screen || null, state);

        console.log(`[ BUTTON ] tap id=${ctx.callbackData} screen=${state?.screen || '-'} ` +
            `from=${userId} -> ${resolved ? (resolved.stale ? 'stale' : `"${resolved.text}"`) : 'action'}`);

        if (!resolved) return next(); // unknown id: router action matching / ignore

        if (resolved.stale) {
            screenState.clear(userId);
            await ctx.reply('_Menu ini sudah kedaluwarsa. Berikut menu terbaru._');
            await actions.backToProductList(ctx);
            return;
        }

        ctx.rewriteAsText(resolved.text);
        return next();
    });

    // Product row: open the product by code (position-independent).
    router.action(/^prod:(.+)$/, actions.handleProductList);
    registerButtonActions(router);

    // ============================================
    // STATE-BASED INPUT INTERCEPTORS
    // ============================================

    router.use(async (ctx, next) => {
        if (ctx.isCallback) return next();
        // State-based interceptors are DM-only — groups don't have multi-step input.
        if (ctx.isGroup) return next();

        const text = ctx.message?.trim();
        if (!text) return next();

        const userId = ctx.from;

        // Lapor masalah steps (number, free text, batal) while a report screen is open
        if (await lapor.handleReportInput(ctx)) return;

        // SNK state check (sync, O(1))
        if (snkState.isAwaitingTerms(userId) || snkState.isAwaitingWarranty(userId)) {
            await command.handleSnkInput(ctx);
            return;
        }

        // AddStock state check (sync, O(1))
        if (addStockState.isAwaitingStockData(userId)) {
            const handled = await command.handleStockDataInput(ctx);
            if (handled) return;
        }

        // DelStock state check (sync, O(1))
        if (delStockState.isAwaiting(userId)) {
            const handled = await command.handleDelStockDataInput(ctx);
            if (handled) return;
        }

        // Voucher code input check (async, Redis/Mongo)
        if (await voucherState.isAwaitingVoucherCode(userId)) {
            const handled = await actions.voucherActions.handleVoucherCodeInput(ctx, text);
            if (handled) return;
        }

        // Buyer notes input check
        if (await actions.handleBuyerNotes.handleBuyerNotesInput(ctx)) return;

        return next();
    });

    // ============================================
    // GLOBAL KEYWORDS + SCREEN-BASED ROUTING
    // ============================================

    router.use(async (ctx, next) => {
        if (ctx.isCallback) return next();

        const text = ctx.message?.trim();
        if (!text) return next();

        // Durable fallback for rating commands without registerCommands wiring.
        if (/^\.?rating\s+(?:skip\s+\S+|\S+\s+[1-5])$/i.test(text)) {
            const ratingState = screenState.getScreen(ctx.from);
            const result = await actions.handleProductRating(ctx);
            const parts = text.split(/\s+/);
            const transactionId = parts[1]?.toLowerCase() === 'skip' ? parts[2] : parts[1];
            if (result.terminal
                && screenState.getScreen(ctx.from) === ratingState
                && ['RATING_INPUT', 'RATING_COMMENT'].includes(ratingState?.screen)
                && ratingState.transactionId === transactionId) {
                screenState.clear(ctx.from);
            }
            return;
        }

        // Global keywords, number-routing, and text shortcuts are DM-only.
        // Groups go through `.buy` / `.buynow` / `.topup` dot commands instead.
        if (ctx.isGroup) return next();

        const lower = text.toLowerCase();
        const userId = ctx.from;

        const ratingState = screenState.getScreen(userId);
        if (ratingState?.screen === 'RATING_INPUT') {
            if (!await isFeatureEnabled(ctx, 'ratingEnabled')) {
                if (screenState.getScreen(userId) === ratingState) screenState.clear(userId);
                await ctx.reply('Fitur rating sedang dinonaktifkan.');
                return;
            }
            if (lower === 'lewati') {
                const result = await actions.handleProductRating(ctx, {
                    transactionId: ratingState.transactionId,
                    skip: true
                });
                const currentState = screenState.getScreen(userId);
                if (result.terminal
                    && currentState === ratingState) {
                    screenState.clear(userId);
                }
                return;
            }
            if (/^[1-5]$/.test(text)) {
                if (screenState.getScreen(userId) === ratingState) {
                    screenState.setScreen(userId, 'RATING_COMMENT', {
                        transactionId: ratingState.transactionId,
                        rating: Number(text)
                    });
                }
                await ctx.reply(
                    `Rating ${text}/5 dipilih.\n\n` +
                    'Tambahkan komentar (opsional, maksimal 500 karakter), atau ketik `lewati` untuk mengirim tanpa komentar.'
                );
                return;
            }
            if (/^[1-9]\d*$/.test(text)) {
                await ctx.reply('Ketik angka 1-5 untuk memberi rating, atau `lewati`.');
                return;
            }
        }

        if (ratingState?.screen === 'RATING_COMMENT') {
            if (!await isFeatureEnabled(ctx, 'ratingEnabled')) {
                if (screenState.getScreen(userId) === ratingState) screenState.clear(userId);
                await ctx.reply('Fitur rating sedang dinonaktifkan.');
                return;
            }
            if (text.length > 500) {
                await ctx.reply('Komentar maksimal 500 karakter. Silakan kirim komentar yang lebih singkat, atau ketik `lewati`.');
                return;
            }

            const result = await actions.handleProductRating(ctx, {
                transactionId: ratingState.transactionId,
                rating: ratingState.rating,
                comment: lower === 'lewati' ? undefined : text,
                fromCommentStage: true
            });
            const currentState = screenState.getScreen(userId);
            if (result.terminal
                && currentState === ratingState) {
                screenState.clear(userId);
            }
            return;
        }

        // --- Global keyword: cancel ---
        if (lower === 'batal') {
            const pending = await transactionService.getPendingTransaction(ctx, userId);
            if (pending) {
                if (pending.transaction_type === 'topup') {
                    await actions.cancelTopUp(ctx);
                } else {
                    await actions.cancelOrder(ctx);
                }
            } else {
                await ctx.reply('Tidak ada transaksi untuk dibatalkan.');
            }
            return;
        }

        // --- Global keyword: menu ---
        if (lower === 'menu') {
            screenState.clear(userId);
            await actions.backToProductList(ctx);
            return;
        }

        // --- Global keyword: back (0 or kembali) ---
        if (lower === '0' || lower === 'kembali') {
            await handleBack(ctx, userId);
            return;
        }

        // --- Flash sale list: n / p / r page navigation ---
        const flashState = screenState.getScreen(userId);
        if (flashState?.screen === 'FLASH_SALE_LIST') {
            if (await actions.handleFlashSaleList.handleFlashSaleNav(ctx, userId, lower, flashState)) return;
        }

        // --- Cart ---
        if (lower === 'keranjang') {
            await actions.cart.show(ctx);
            return;
        }
        const cartEdit = lower.match(/^(ubah|hapus)\s+(\d+)(?:\s+(\d+))?$/);
        if (cartEdit && screenState.getScreen(userId)?.screen === 'CART') {
            const [, verb, number, quantity] = cartEdit;
            if (verb === 'ubah' && quantity === undefined) {
                await ctx.reply('Contoh: `ubah 1 3`');
                return;
            }
            await actions.cart.changeLine(ctx, Number(number), verb === 'hapus' ? 0 : Number(quantity));
            return;
        }

        // --- "voucher" / "voucher KODE" ---
        const voucherText = text.match(/^vouchers?(?:\s+(\S+))?$/i);
        if (voucherText) {
            await handleVoucherText(ctx, userId, voucherText[1]);
            return;
        }

        // --- Number input: route based on current screen ---
        if (/^\d+$/.test(text)) {
            const handled = await handleNumberInput(ctx, userId, parseInt(text, 10), text);
            if (handled) return;
        }

        // --- Text command routing (all handled here for reliability) ---
        let match;

        // Quick-buy: buy <code> [qty] → direct QRIS
        if ((match = text.match(/^buy\s+(\S+)(?:\s+(\d+))?$/i))) {
            const qty = match[2] ? parseInt(match[2], 10) : 1;
            if (qty < 1) {
                await ctx.reply('Jumlah minimal 1.');
                return;
            }
            ctx.match = [null, match[1]];
            const result = await prepareOrder(ctx, qty);
            if (result) await actions.payWithQris(ctx);
            return;
        }

        // Quick-buy: buynow <code> [qty] → direct saldo
        if ((match = text.match(/^buynow\s+(\S+)(?:\s+(\d+))?$/i))) {
            const qty = match[2] ? parseInt(match[2], 10) : 1;
            if (qty < 1) {
                await ctx.reply('Jumlah minimal 1.');
                return;
            }
            ctx.match = [null, match[1]];
            const result = await prepareOrder(ctx, qty);
            if (result) await actions.handlePayWithBalance(ctx);
            return;
        }

        // Transaction history (longest match first)
        if (/^riwayat\s+pembelian\s+semua$/i.test(lower)) {
            await command.transactionHistory.exportPurchaseHistory(ctx);
            return;
        }
        if (/^riwayat\s+pembelian$/i.test(lower)) {
            await command.transactionHistory.showPurchaseHistory(ctx);
            return;
        }
        if (/^riwayat\s+deposit\s+semua$/i.test(lower)) {
            await command.transactionHistory.exportDepositHistory(ctx);
            return;
        }
        if (/^riwayat\s+deposit$/i.test(lower)) {
            await command.transactionHistory.showDepositHistory(ctx);
            return;
        }
        if (/^riwayat$/i.test(lower)) {
            await command.transactionHistory.showTransactionHistory(ctx);
            return;
        }

        // Lapor masalah
        if (/^laporan\s+saya$/i.test(lower) || /^lapor\s*saya$/i.test(lower)) {
            await lapor.showMyReports(ctx);
            return;
        }
        if (/^lapor(\s+\S+)?$/i.test(lower)) {
            await lapor.startReportFlow(ctx);
            return;
        }

        // Top-up nominal shortcut: "topup <nominal>"
        if ((match = text.match(/^topup\s+(\d+)$/i))) {
            const nominal = parseInt(match[1], 10);
            if (nominal < 5000) {
                await ctx.reply('*Nominal tidak valid.* Minimal top-up Rp 5.000.');
                return;
            }
            if (nominal > 10000000) {
                await ctx.reply('*Nominal terlalu besar.* Maksimal top-up Rp 10.000.000.');
                return;
            }
            ctx.callbackData = `topup-${nominal}`;
            await actions.handleTopUpNominal(ctx);
            return;
        }

        // Text shortcuts
        if (/^list\s*produk$/i.test(lower)) { await command.listProduct(ctx); return; }
        if (/^flash\s*sale$/i.test(lower)) { await command.flashSaleCommand(ctx); return; }
        if (/^cara\s*order$/i.test(lower)) { await command.helpCommand(ctx); return; }
        if (/^saldo$/i.test(lower)) { await command.saldoCommand(ctx); return; }

        return next();
    });

    // Greeting: "halo", "hai", etc. → product list
    router.start(async (ctx) => {
        if (!menuCooldownState.shouldSendMenu(ctx.from)) return;
        menuCooldownState.markMenuSent(ctx.from);
        await command.listProduct(ctx);
    });

    // Fallback: unrecognized text → product list
    router.onText(async (ctx) => {
        if (!menuCooldownState.shouldSendMenu(ctx.from)) return;
        menuCooldownState.markMenuSent(ctx.from);
        await command.listProduct(ctx);
    });
}

/**
 * On the order screen "voucher" asks for a code and "voucher KODE" applies it.
 * Anywhere else it lists the vouchers.
 */
async function handleVoucherText(ctx, userId, code) {
    const state = screenState.getScreen(userId);
    if (state?.screen === 'CART') {
        await actions.cart.voucher(ctx, code);
        return;
    }
    if (state?.screen !== 'ORDER_CONFIRM') {
        await command.voucherCommand(ctx);
        return;
    }

    if (!code) {
        const vState = await voucherState.getUserVoucherState(userId);
        await actions.voucherActions.handleApplyVoucherRequest(ctx, state.variantCode, vState?.orderAmount);
        return;
    }

    await voucherState.updateUserVoucherState(userId, {
        awaitingVoucherCode: true,
        variantCode: state.variantCode
    });
    await actions.voucherActions.handleVoucherCodeInput(ctx, code);
}

/**
 * Handle "back" navigation based on current screen.
 */
async function handleBack(ctx, userId) {
    const state = screenState.getScreen(userId);
    const screen = state?.screen;

    switch (screen) {
        case 'VARIANT_SELECT':
            screenState.clear(userId);
            await actions.backToProductList(ctx);
            break;

        case 'ORDER_CONFIRM':
            if (state.productCode) {
                ctx.match = [null, state.productCode];
                screenState.setScreen(userId, 'VARIANT_SELECT', { productCode: state.productCode });
                await actions.handleProductVariantRefresh(ctx);
            } else {
                screenState.clear(userId);
                await actions.backToProductList(ctx);
            }
            break;

        case 'QUANTITY_INPUT':
            if (state.variantCode) {
                ctx.match = [null, state.variantCode];
                screenState.setScreen(userId, 'ORDER_CONFIRM', {
                    variantCode: state.variantCode,
                    productCode: state.productCode
                });
                await actions.showPesanan(ctx);
            } else {
                screenState.clear(userId);
                await actions.backToProductList(ctx);
            }
            break;

        case 'PAY_BALANCE_CONFIRM':
            if (state.variantCode) {
                ctx.match = [null, state.variantCode];
                screenState.setScreen(userId, 'ORDER_CONFIRM', {
                    variantCode: state.variantCode,
                    productCode: state.productCode
                });
                await actions.showPesanan(ctx);
            } else {
                screenState.clear(userId);
                await actions.backToProductList(ctx);
            }
            break;

        case 'CART_BALANCE':
            await actions.cart.show(ctx);
            break;

        case 'CART':
        case 'FLASH_SALE_LIST':
        case 'SALDO_TOPUP':
            screenState.clear(userId);
            await actions.backToProductList(ctx);
            break;

        case 'CUSTOM_TOPUP_INPUT':
            // Back to saldo menu
            await actions.handleSaldoButton(ctx);
            break;

        default:
            // No screen or PRODUCT_LIST — already at root
            await actions.backToProductList(ctx);
            break;
    }
}

/**
 * Handle numeric input routed by current screen.
 * Returns true if the input was handled, false to pass to next middleware.
 */
async function handleNumberInput(ctx, userId, num, rawText) {
    const state = screenState.getScreen(userId);
    const screen = state?.screen;

    switch (screen) {
        case 'VARIANT_SELECT':
            return await handleVariantSelect(ctx, userId, num, state);

        case 'ORDER_CONFIRM':
            return await handleOrderConfirm(ctx, userId, num, state);

        case 'CART':
            await actions.cart.select(ctx, num);
            return true;

        case 'CART_BALANCE':
            await actions.cart.confirmSelect(ctx, num);
            return true;

        case 'QUANTITY_INPUT':
            return await handleQuantityInput(ctx, userId, num, state);

        case 'PAY_BALANCE_CONFIRM':
            return await handlePayBalanceConfirm(ctx, userId, num, state);

        case 'FLASH_SALE_LIST':
            return await actions.handleFlashSaleList.handleFlashSaleSelect(ctx, userId, num, state);

        case 'SALDO_TOPUP':
            return await handleSaldoTopup(ctx, userId, num, state);

        case 'CUSTOM_TOPUP_INPUT':
            return await handleCustomTopupInput(ctx, userId, num);

        default:
            // No screen or PRODUCT_LIST — number = product selection
            await actions.handleProductList(ctx);
            return true;
    }
}

/**
 * VARIANT_SELECT: number = variant position in the list.
 */
async function handleVariantSelect(ctx, userId, num, state) {
    const items = state.variantItems;
    if (!items || !Array.isArray(items) || items.length === 0) {
        await ctx.reply('Daftar variasi tidak tersedia. Ketik `menu` untuk kembali.');
        return true;
    }

    const index = num - 1;
    if (index < 0 || index >= items.length) {
        await ctx.reply(`Pilih nomor 1-${items.length}.`);
        return true;
    }

    const variantCode = items[index].code;
    ctx.match = [String(num), variantCode];

    screenState.setScreen(userId, 'ORDER_CONFIRM', {
        variantCode,
        productCode: state.productCode
    });

    await actions.showPesanan(ctx);
    return true;
}

/**
 * ORDER_CONFIRM: numbered action menu. The numbers come from the actionMap of
 * the menu that was sent, because they shift when saldo is disabled.
 */
async function handleOrderConfirm(ctx, userId, num, state) {
    const variantCode = state.variantCode;

    // Inject stored order message so payment handlers can parse order details
    if (state.orderMessage) {
        if (!ctx.session) ctx.session = {};
        ctx.session.lastOrderMessage = state.orderMessage;
    }

    const actionMap = state.actionMap || buildOrderMenuText().actionMap;

    switch (actionMap[num]) {
        case 'pay-with-qris':
            await actions.payWithQris(ctx);
            return true;

        case 'pay-with-crypto':
            await actions.payWithQris(ctx, { gatewayType: 'wolvpay' });
            return true;

        case 'pay-with-balance':
            screenState.setScreen(userId, 'PAY_BALANCE_CONFIRM', {
                variantCode,
                productCode: state.productCode,
                orderMessage: state.orderMessage
            });
            await actions.handlePayWithBalance(ctx);
            return true;

        case 'change-quantity':
            screenState.setScreen(userId, 'QUANTITY_INPUT', {
                variantCode,
                productCode: state.productCode
            });
            {
                const qtyText = '*Masukkan Jumlah Pesanan*\n\nKetik angka jumlah yang diinginkan.\n_Contoh: 3_\n\nKetik `0` untuk kembali.';
                if (await ctx.canUseInteractive?.()) {
                    await ctx.replyWithList(
                        '*Masukkan Jumlah Pesanan*\n\n_Pilih jumlah pesanan lewat tombol di bawah._',
                        'Pilih Jumlah',
                        buildQuantityMenu().sections,
                        { onFallback: () => ctx.reply(qtyText) }
                    );
                } else {
                    await ctx.reply(qtyText);
                }
            }
            return true;

        case 'add-to-cart':
            await actions.cart.addToCart(ctx, state);
            return true;

        case 'apply-voucher':
        case 'remove-voucher': {
            const vState = await voucherState.getUserVoucherState(userId);
            if (vState?.voucherCode) {
                // handleRemoveVoucher auto re-renders order screen via showPesanan
                await actions.voucherActions.handleRemoveVoucher(ctx);
            } else {
                const orderAmount = vState?.orderAmount || 1;
                await actions.voucherActions.handleApplyVoucherRequest(ctx, variantCode, orderAmount);
            }
            return true;
        }

        case 'add-buyer-notes':
        case 'edit-buyer-notes':
            if (variantCode) {
                await actions.handleBuyerNotes.handleAddBuyerNotes(ctx, null, variantCode);
            } else {
                await ctx.reply('Pilih produk terlebih dahulu.');
            }
            return true;

        default:
            await ctx.reply(`Pilih 1-${Object.keys(actionMap).length - 1}, atau ketik \`0\` untuk kembali.`);
            return true;
    }
}

/**
 * QUANTITY_INPUT: number = desired quantity.
 */
async function handleQuantityInput(ctx, userId, num, state) {
    const variantCode = state.variantCode;
    if (!variantCode) {
        await ctx.reply('Variasi tidak ditemukan. Ketik `menu` untuk kembali.');
        return true;
    }

    if (num < 1) {
        await ctx.reply('Jumlah minimal 1.');
        return true;
    }

    // After quantity change, go back to order confirm screen
    screenState.setScreen(userId, 'ORDER_CONFIRM', {
        variantCode,
        productCode: state.productCode
    });

    await actions.plusMinesStockProduct(ctx, variantCode, num);
    return true;
}

/**
 * PAY_BALANCE_CONFIRM: 1=confirm, 2=cancel (back to order).
 */
async function handlePayBalanceConfirm(ctx, userId, num, state) {
    // Inject stored order message so payment handlers can parse order details
    if (state.orderMessage) {
        if (!ctx.session) ctx.session = {};
        ctx.session.lastOrderMessage = state.orderMessage;
    }

    switch (num) {
        case 1:
            await actions.confirmPayBalance(ctx);
            return true;

        case 2:
            // Back to order confirmation
            if (state.variantCode) {
                ctx.match = [null, state.variantCode];
                screenState.setScreen(userId, 'ORDER_CONFIRM', {
                    variantCode: state.variantCode,
                    productCode: state.productCode
                });
                await actions.showPesanan(ctx);
            } else {
                screenState.clear(userId);
                await actions.backToProductList(ctx);
            }
            return true;

        default:
            await ctx.reply('Ketik `1` untuk konfirmasi, `2` untuk batal.');
            return true;
    }
}

/**
 * SALDO_TOPUP: 1-4=preset, 5=custom prompt, >5000=direct nominal, 0=back.
 */
async function handleSaldoTopup(ctx, userId, num, state) {
    if (num >= 1 && num <= 4) {
        const nominal = TOPUP_PRESETS[num - 1];
        ctx.callbackData = `topup-${nominal}`;
        await actions.handleTopUpNominal(ctx);
        return true;
    }

    if (num === 5) {
        screenState.setScreen(userId, 'CUSTOM_TOPUP_INPUT', {});
        await ctx.reply('*Masukkan Nominal Top-up*\n\nMinimal Rp 5.000\n_Contoh: 15000_\n\nKetik `0` untuk kembali.');
        return true;
    }

    // Direct nominal input (e.g. user types 50000)
    if (num >= 5000) {
        return await handleCustomTopupInput(ctx, userId, num);
    }

    await ctx.reply('Pilih 1-5, atau ketik nominal langsung (min. 5000).\nKetik `0` untuk kembali.');
    return true;
}

/**
 * CUSTOM_TOPUP_INPUT: user types a nominal amount.
 */
async function handleCustomTopupInput(ctx, userId, num) {
    if (num < 5000) {
        await ctx.reply('*Nominal tidak valid.* Minimal top-up Rp 5.000.\nKetik nominal atau `0` untuk kembali.');
        return true;
    }
    if (num > 10000000) {
        await ctx.reply('*Nominal terlalu besar.* Maksimal top-up Rp 10.000.000.\nKetik nominal atau `0` untuk kembali.');
        return true;
    }

    // Process as custom top-up
    ctx.callbackData = `topup-${num}`;
    await actions.handleTopUpNominal(ctx);
    return true;
}

module.exports = registerHandlers;
