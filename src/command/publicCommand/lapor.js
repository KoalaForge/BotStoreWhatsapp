'use strict';

/**
 * Lapor Masalah — a buyer reports a problem with a paid transaction.
 *
 * Same flow and same `transaction_reports` document as the Telegram bot:
 *   pick transaction -> category -> description -> confirm -> stored + admins notified.
 *
 * Every step is a screenState screen, so button taps (translated to the same
 * typed input by the tap translator) and typed numbers/text share one path:
 *   REPORT_PICK  REPORT_BYID  REPORT_CATEGORY  REPORT_DESCRIPTION  REPORT_CONFIRM
 */

const moment = require('moment-timezone');
const { isPlatformHandled } = require('../../utils/reportScope');
const transactionRepository = require('../../repositories/TransactionRepository');
const productVariantRepository = require('../../repositories/ProductVariantRepository');
const productRepository = require('../../repositories/ProductRepository');
const reportRepository = require('../../repositories/TransactionReportRepository');
const settingsService = require('../../services/settingsService');
const screenState = require('../../state/screenState');
const { isLaporanEnabled } = require('../../utils/featureFlags');
const { sanitizeMessage } = require('../../utils/chatSanitizer');
const { sendNotification } = require('../../utils/waNotifications');
const { formatCurrency } = require('../../utils/waFormatter');
const { replyMaybeButtons } = require('../../utils/replyMaybeButtons');
const { CATEGORY_KEYS, getCategory } = require('../../utils/reportCategories');
const {
    buildReportPickMenu,
    buildReportCategoryMenu,
    buildReportConfirmButtons,
    REPORT_PAGE_SIZE
} = require('../../utils/choiceScreens');

const RATE_LIMIT_PER_24H = 3;
const DESCRIPTION_MIN = 10;
const DESCRIPTION_MAX = 1000;

const SCREENS = ['REPORT_PICK', 'REPORT_BYID', 'REPORT_CATEGORY', 'REPORT_DESCRIPTION', 'REPORT_CONFIRM'];

const shortReportId = (id) => '#' + String(id).slice(-8).toUpperCase();
const fmtDate = (d) => moment(d).tz('Asia/Jakarta').format('DD MMM HH:mm');
const fmtDateLong = (d) => moment(d).tz('Asia/Jakarta').format('DD MMM YYYY HH:mm') + ' WIB';

async function productLabel(ctx, tx) {
    if (tx?.item_summary) return tx.item_summary;
    if (!tx?.productCode) return 'Top up saldo';
    const variant = await productVariantRepository.findByCodeVariant(ctx, tx.productCode);
    if (!variant) return tx.productCode;
    const product = await productRepository.findByCode(ctx, variant.code);
    return product ? `${product.name} — ${variant.name}` : (variant.name || tx.productCode);
}

async function ensureEnabled(ctx) {
    if (await isLaporanEnabled(ctx)) return true;
    screenState.clear(ctx.from);
    await ctx.reply('Fitur laporan masalah belum aktif di toko ini. Hubungi admin untuk bantuan.');
    return false;
}

/** The buyer's own successful, non-cancelled transaction by TRX id or Mongo _id. */
async function lookupOwnedTransaction(ctx, input) {
    const raw = String(input || '').trim();
    if (!raw) return null;
    const or = [{ transactionId: raw.toUpperCase() }];
    if (/^[0-9a-fA-F]{24}$/.test(raw)) or.push({ _id: raw });
    return transactionRepository.findOne(ctx, {
        $or: or,
        user_id: String(ctx.from),
        isSuccess: true,
        isCanceled: false
    });
}

/** Step 1: the buyer's recent transactions, one page at a time. */
async function showPicker(ctx, page = 0) {
    const filter = { user_id: String(ctx.from), isSuccess: true, isCanceled: false };
    const total = await transactionRepository.count(ctx, filter);
    if (total === 0) {
        screenState.clear(ctx.from);
        return ctx.reply('Belum ada transaksi yang bisa dilaporkan.');
    }
    const totalPages = Math.max(1, Math.ceil(total / REPORT_PAGE_SIZE));
    const safePage = Math.min(Math.max(page, 0), totalPages - 1);
    const txs = await transactionRepository.find(ctx, filter, {
        sort: { createdAt: -1 },
        skip: safePage * REPORT_PAGE_SIZE,
        limit: REPORT_PAGE_SIZE
    });

    const items = [];
    for (const tx of txs) {
        items.push({
            id: String(tx._id),
            trxId: tx.transactionId,
            product: await productLabel(ctx, tx),
            price: formatCurrency(tx.totalPrice),
            date: fmtDate(tx.createdAt)
        });
    }

    screenState.setScreen(ctx.from, 'REPORT_PICK', { items, page: safePage, totalPages });

    const suffix = totalPages > 1 ? ` (hal. ${safePage + 1}/${totalPages})` : '';
    const textBody = '*Lapor Masalah*' + suffix + '\n\nPilih transaksi yang bermasalah:\n\n' +
        items.map((it, i) => `*${i + 1}.* ${it.date} • ${it.product} • ${it.price}\n    ID: ${it.trxId}`).join('\n') +
        '\n\n_Ketik nomor transaksi. Ketik `id` untuk memasukkan ID transaksi, ' +
        (totalPages > 1 ? '`n`/`p` untuk halaman, ' : '') + '`batal` untuk keluar._';

    if (await ctx.canUseInteractive?.()) {
        return ctx.replyWithList(
            '*Lapor Masalah*' + suffix + '\n\n_Pilih transaksi yang bermasalah lewat tombol di bawah._',
            'Pilih Transaksi',
            buildReportPickMenu({ items, page: safePage, totalPages }).sections,
            { onFallback: () => ctx.reply(textBody) }
        );
    }
    return ctx.reply(textBody);
}

/** Step 2: category, once a transaction is chosen. */
async function advanceToCategory(ctx, tx) {
    const reporter = String(ctx.from);
    if (await reportRepository.hasOpenReportForOrder(ctx, reporter, String(tx._id))) {
        screenState.clear(ctx.from);
        return replyMaybeButtons(
            ctx,
            'Sudah ada laporan aktif untuk transaksi ini. Tunggu tim kami menanganinya, atau lihat statusnya di Laporan Saya.',
            [{ id: 'menu:laporsaya', text: 'Laporan Saya' }]
        );
    }
    const label = await productLabel(ctx, tx);
    const display = `${tx.transactionId} • ${label}`;
    screenState.setScreen(ctx.from, 'REPORT_CATEGORY', { trxId: String(tx._id), display });

    const body = `*Lapor Masalah*\n\nTransaksi: *${tx.transactionId}*\nProduk: ${label}\nTotal: ${formatCurrency(tx.totalPrice)}\n\nApa masalahnya?`;
    const textBody = body + '\n\n' + CATEGORY_KEYS.map((k, i) => `*${i + 1}.* ${getCategory(k).label}`).join('\n') +
        '\n\n_Ketik nomor kategori, atau `batal`._';

    if (await ctx.canUseInteractive?.()) {
        return ctx.replyWithList(
            body + '\n\n_Pilih kategori lewat tombol di bawah._',
            'Pilih Kategori',
            buildReportCategoryMenu().sections,
            { onFallback: () => ctx.reply(textBody) }
        );
    }
    return ctx.reply(textBody);
}

async function pickCategory(ctx, state, num) {
    const key = CATEGORY_KEYS[num - 1];
    if (!key) {
        await ctx.reply(`Pilih 1-${CATEGORY_KEYS.length}, atau ketik \`batal\`.`);
        return;
    }
    screenState.setScreen(ctx.from, 'REPORT_DESCRIPTION', { trxId: state.trxId, display: state.display, category: key });
    const body = `*Kategori:* ${getCategory(key).label}\n\nJelaskan masalahnya (minimal ${DESCRIPTION_MIN}, maksimal ${DESCRIPTION_MAX} karakter). Kirim sebagai satu pesan.`;
    await replyMaybeButtons(ctx, body, [{ id: 'lapor:cancel', text: 'Batal' }]);
}

/** Step 3 -> 4: description received, ask to confirm. */
async function receiveDescription(ctx, state, text) {
    const trimmed = text.trim();
    if (trimmed.length < DESCRIPTION_MIN) {
        await ctx.reply(`Deskripsi terlalu pendek (${trimmed.length} karakter). Minimal ${DESCRIPTION_MIN} karakter, atau ketik \`batal\`.`);
        return;
    }
    const description = sanitizeMessage(trimmed).slice(0, DESCRIPTION_MAX);
    screenState.setScreen(ctx.from, 'REPORT_CONFIRM', { ...state, description });

    const body = `*Konfirmasi Laporan*\n\nTransaksi: ${state.display}\nKategori: ${getCategory(state.category).label}\n\n${description}`;
    if (await ctx.canUseInteractive?.()) {
        return ctx.replyWithButtons(body, buildReportConfirmButtons(), {
            onFallback: () => ctx.reply(`${body}\n\n*1.* Kirim\n*2.* Batal`)
        });
    }
    return ctx.reply(`${body}\n\n*1.* Kirim\n*2.* Batal\n\n_Ketik nomor untuk memilih._`);
}

/** Step 5: store the report and tell the admins. */
async function submitReport(ctx, state) {
    const reporter = String(ctx.from);

    if (await reportRepository.hasOpenReportForOrder(ctx, reporter, state.trxId)) {
        screenState.clear(ctx.from);
        return ctx.reply('Sudah ada laporan aktif untuk transaksi ini.');
    }
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    if (await reportRepository.countRecentReports(ctx, reporter, since) >= RATE_LIMIT_PER_24H) {
        screenState.clear(ctx.from);
        return ctx.reply(`Batas laporan tercapai (${RATE_LIMIT_PER_24H} per 24 jam). Coba lagi besok, atau hubungi admin.`);
    }

    const category = getCategory(state.category);
    const slaHours = await settingsService.getReportSlaHours(ctx);
    const slaDeadline = new Date(Date.now() + slaHours * 60 * 60 * 1000);

    const reported = await transactionRepository.findOne(ctx, { _id: state.trxId }).catch(() => null);

    const payload = {
        platform_handled: isPlatformHandled(reported),
        user_id: null,
        owner_id: ctx.repositoryContext?.ownerId || null,
        order_transaction_id: state.trxId,
        reseller_external_transaction_id: null,
        subject: category.subject,
        reporter_name: ctx.fromUser?.first_name || reporter,
        reporter_whatsapp: reporter,
        reporter_email: null,
        description: state.description,
        images: [],
        status: 'todo',
        priority: category.priority,
        sla_deadline: slaDeadline,
        report_source: 'bot',
        bot_id: ctx.state?.botId || null
    };

    let report;
    try {
        report = await reportRepository.createReport(ctx, payload);
    } catch (err) {
        console.error('Failed to create transaction report from bot:', err.message);
        return ctx.reply('Gagal mengirim laporan. Silakan coba lagi.');
    }

    try {
        const order = await transactionRepository.findOne(ctx, { _id: state.trxId });
        await sendNotification(ctx.sock, [
            '*Laporan Masalah Baru*',
            '',
            `*Laporan:* ${shortReportId(report._id)}`,
            `*Transaksi:* ${order?.transactionId || state.trxId}`,
            `*Kategori:* ${category.label} (${category.priority})`,
            `*Pelapor:* ${payload.reporter_name} (${reporter})`,
            `*Batas SLA:* ${fmtDateLong(slaDeadline)}`,
            '',
            state.description
        ].join('\n'), ctx);
    } catch (err) {
        console.error('Failed to notify admins about a new report:', err.message);
    }

    screenState.clear(ctx.from);
    return replyMaybeButtons(
        ctx,
        `*Laporan terkirim* ✅\n\nNomor laporan: *${shortReportId(report._id)}*\nTim kami menindaklanjuti dalam ${slaHours} jam (sampai ${fmtDateLong(slaDeadline)}).`,
        [{ id: 'menu:laporsaya', text: 'Laporan Saya' }, { id: 'menu:main', text: 'Lihat Produk' }]
    );
}

/** `lapor` / `lapor <TRX id>` entry. */
async function startReportFlow(ctx) {
    try {
        if (!await ensureEnabled(ctx)) return;
        const arg = String(ctx.message || '').trim().split(/\s+/).slice(1).join(' ').trim();
        if (arg) {
            const tx = await lookupOwnedTransaction(ctx, arg);
            if (!tx) return ctx.reply('Transaksi tidak ditemukan, atau bukan milik kamu. Cek ID lalu coba lagi.');
            return advanceToCategory(ctx, tx);
        }
        return showPicker(ctx, 0);
    } catch (err) {
        console.error('Error in startReportFlow:', err);
        await ctx.reply('*Terjadi kesalahan, silakan coba lagi.*');
    }
}

/** `laporan saya` — the buyer's open reports. */
async function showMyReports(ctx) {
    try {
        if (!await ensureEnabled(ctx)) return;
        const reports = await reportRepository.findActiveByReporter(ctx, String(ctx.from), 10);
        if (!reports || reports.length === 0) {
            return replyMaybeButtons(ctx, 'Belum ada laporan aktif.', [{ id: 'menu:lapor', text: 'Buat Laporan' }]);
        }
        const statusLabel = { todo: 'Menunggu', in_progress: 'Diproses' };
        const lines = reports.map(r =>
            `*${shortReportId(r._id)}* — ${r.subject || 'Laporan'}\n   Status: ${statusLabel[r.status] || r.status} • SLA ${fmtDateLong(r.sla_deadline)}`);
        return ctx.reply(`*Laporan Saya*\n\n${lines.join('\n\n')}`);
    } catch (err) {
        console.error('Error in showMyReports:', err);
        await ctx.reply('*Terjadi kesalahan, silakan coba lagi.*');
    }
}

/**
 * Input while a report screen is open (number, text, `batal`, paging).
 * @returns {Promise<boolean>} true when consumed
 */
async function handleReportInput(ctx) {
    const state = screenState.getScreen(ctx.from);
    if (!state || !SCREENS.includes(state.screen)) return false;

    const text = String(ctx.message || '').trim();
    const lower = text.toLowerCase();

    if (!await isLaporanEnabled(ctx)) {
        screenState.clear(ctx.from);
        await ctx.reply('Fitur laporan masalah sedang dinonaktifkan.');
        return true;
    }

    if (['batal', '0', 'kembali'].includes(lower) && state.screen !== 'REPORT_DESCRIPTION') {
        return cancel(ctx);
    }
    if (lower === 'batal') return cancel(ctx);

    switch (state.screen) {
        case 'REPORT_PICK': {
            if (lower === 'id') {
                screenState.setScreen(ctx.from, 'REPORT_BYID', {});
                await replyMaybeButtons(ctx, 'Kirim ID transaksi yang ingin dilaporkan (contoh: TRX-123456).', [{ id: 'lapor:cancel', text: 'Batal' }]);
                return true;
            }
            if (lower === 'n' || lower === 'p') {
                await showPicker(ctx, state.page + (lower === 'n' ? 1 : -1));
                return true;
            }
            if (/^\d+$/.test(text)) {
                const item = state.items?.[parseInt(text, 10) - 1];
                if (!item) {
                    await ctx.reply(`Pilih 1-${state.items?.length || 0}, atau ketik \`batal\`.`);
                    return true;
                }
                const tx = await transactionRepository.findOne(ctx, { _id: item.id, user_id: String(ctx.from) });
                if (!tx) {
                    screenState.clear(ctx.from);
                    await ctx.reply('Transaksi tidak ditemukan.');
                    return true;
                }
                await advanceToCategory(ctx, tx);
                return true;
            }
            await ctx.reply('Ketik nomor transaksi, `id`, atau `batal`.');
            return true;
        }
        case 'REPORT_BYID': {
            const tx = await lookupOwnedTransaction(ctx, text);
            if (!tx) {
                await ctx.reply('Transaksi tidak ditemukan, atau bukan milik kamu. Kirim ID yang benar, atau ketik `batal`.');
                return true;
            }
            await advanceToCategory(ctx, tx);
            return true;
        }
        case 'REPORT_CATEGORY': {
            if (/^\d+$/.test(text)) {
                await pickCategory(ctx, state, parseInt(text, 10));
            } else {
                await ctx.reply(`Pilih 1-${CATEGORY_KEYS.length}, atau ketik \`batal\`.`);
            }
            return true;
        }
        case 'REPORT_DESCRIPTION':
            await receiveDescription(ctx, state, text);
            return true;
        case 'REPORT_CONFIRM': {
            if (text === '1') await submitReport(ctx, state);
            else if (text === '2') await cancel(ctx);
            else await ctx.reply('Ketik `1` untuk kirim atau `2` untuk batal.');
            return true;
        }
        default:
            return false;
    }
}

async function cancel(ctx) {
    screenState.clear(ctx.from);
    await replyMaybeButtons(ctx, 'Laporan dibatalkan.', [{ id: 'menu:main', text: 'Lihat Produk' }]);
    return true;
}

/** .togglelaporan on|off (admin): buyer problem reports for this bot. */
async function toggleLaporanCommand(ctx) {
    const { requireAdmin } = require('../../middleware/waAuth');
    if (!await requireAdmin(ctx)) return;
    const arg = String(ctx.commandArgs?.[0] || '').toLowerCase();
    if (arg !== 'on' && arg !== 'off') {
        const settings = await settingsService.getSettings(ctx).catch(() => null);
        return ctx.reply(
            '*Laporan masalah*\n\n' +
            `Status bot ini: *${settings?.laporanEnabled === true ? 'ON' : 'OFF'}*\n\n` +
            '`.togglelaporan on` / `.togglelaporan off`'
        );
    }
    await settingsService.updateSettings(ctx, { laporanEnabled: arg === 'on' });
    return ctx.reply(arg === 'on'
        ? '*Laporan masalah: ON.* Pembeli bisa melapor lewat menu atau `lapor`.'
        : '*Laporan masalah: OFF.*');
}

function registerLaporCommands(router) {
    router.command(['lapor', 'laporan'], startReportFlow);
    router.command(['laporansaya', 'laporsaya'], showMyReports);
    router.command('togglelaporan', toggleLaporanCommand);
}

module.exports = {
    startReportFlow,
    showMyReports,
    handleReportInput,
    toggleLaporanCommand,
    registerLaporCommands,
    SCREENS
};
