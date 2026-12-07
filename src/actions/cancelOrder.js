const transactionService = require("../services/transactionService");
const moment = require('moment-timezone');
const { deleteQrisMessage } = require('../utils/deleteQrisMessage');
const { replyMaybeButtons } = require('../utils/replyMaybeButtons');
const { sanitizeErrorMessage } = require('../utils/errorSanitizer');

async function cancelOrder(ctx) {
    try {

        const getTransaction = await transactionService.getPendingTransaction(ctx, ctx.from, 'product');

        if (getTransaction) {
            // The QR bubble must not outlive the payment it belongs to.
            await deleteQrisMessage(ctx.sock, getTransaction);
            await transactionService.cancelTransaction(ctx, getTransaction);
        }

        await replyMaybeButtons(ctx, 'Pesanan berhasil dibatalkan.', [
            { id: 'menu:main', text: 'Lihat Produk' },
            { id: 'menu:saldo', text: 'Saldo' }
        ]);

    } catch (err) {
        console.error(`[ ERROR ] [${moment().format('YYYY-MM-DD HH:mm:ss')}]:`, {
            userId: ctx.from,
            error: err.message,
            stack: err.stack,
        });
        ctx.reply(`*Terjadi kesalahan:* ${sanitizeErrorMessage(err)}\n_Silakan coba lagi atau hubungi admin jika masalah berlanjut._`);
    }
}

module.exports = cancelOrder;
