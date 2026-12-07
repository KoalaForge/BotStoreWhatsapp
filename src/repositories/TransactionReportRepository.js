const BaseRepository = require('./BaseRepository');
const IsolationStrategy = require('./IsolationStrategy');
const TransactionReportModel = require('../database/models/transactionReportModel');

/**
 * TransactionReportRepository
 *
 * Reports are looked up by `reporter_whatsapp` (the buyer's WhatsApp id), not by
 * bot/owner, so a buyer who used several bots still sees all their reports.
 * Isolation is None; each method scopes by the reporter.
 */
class TransactionReportRepository extends BaseRepository {
    constructor() {
        super(TransactionReportModel, IsolationStrategy.None);
    }

    async createReport(ctx, payload) {
        return this.create(ctx, payload);
    }

    /** Active reports (todo + in_progress), soonest SLA first. */
    async findActiveByReporter(ctx, reporter, limit = 10) {
        return this.find(ctx, {
            reporter_whatsapp: String(reporter),
            status: { $in: ['todo', 'in_progress'] }
        }, { sort: { sla_deadline: 1 }, limit });
    }

    /** Has the buyer already an unresolved report on this transaction? */
    async hasOpenReportForOrder(ctx, reporter, orderTransactionId) {
        return this.exists(ctx, {
            reporter_whatsapp: String(reporter),
            order_transaction_id: String(orderTransactionId),
            status: { $in: ['todo', 'in_progress'] }
        });
    }

    /** Reports filed by this buyer since a date (rate limiting). */
    async countRecentReports(ctx, reporter, sinceDate) {
        return this.count(ctx, {
            reporter_whatsapp: String(reporter),
            createdAt: { $gte: sinceDate }
        });
    }
}

module.exports = new TransactionReportRepository();
