import { db, upsertDailyStat } from './db.ts';
import { client, getModelName } from './llm.ts';

export interface DailyReport {
  chatId: string;
  groupTitle: string;
  date: string;
  totalMessages: number;
  blockedCount: number;
  reviewedCount: number;
  approvedAdCount: number;
  falsePositiveCount: number;
  llmCalls: number;
  knowledgeAdded: number;
  openReviews: number;
  insight?: string;
}

function yesterdayDate(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function todayDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatAccuracy(approved: number, fp: number): string {
  const total = approved + fp;
  if (total === 0) return 'N/A';
  return `${Math.round((approved / total) * 100)}%`;
}

export async function generateDailyReport(
  chatId: string,
  groupTitle: string,
): Promise<DailyReport> {
  const date = yesterdayDate();

  // Try to get from daily_stats first, fall back to live queries
  const stat = db
    .prepare('SELECT * FROM daily_stats WHERE chat_id = ? AND date = ?')
    .get(chatId, date) as Record<string, unknown> | undefined;

  // Also query live data for the report
  const totalMessages = db
    .prepare(
      "SELECT COUNT(*) AS count FROM messages WHERE chat_id = ? AND created_at >= datetime(? || 'T00:00:00') AND created_at < datetime(? || 'T00:00:00')",
    )
    .get(chatId, date, todayDate()) as { count: number };

  const reviewedCount = db
    .prepare(
      "SELECT COUNT(*) AS count FROM review_items WHERE status != 'open' AND created_at >= datetime(? || 'T00:00:00') AND created_at < datetime(? || 'T00:00:00')",
    )
    .get(date, todayDate()) as { count: number };

  const approvedAdCount = db
    .prepare(
      "SELECT COUNT(*) AS count FROM review_items WHERE status = 'approved_ad' AND created_at >= datetime(? || 'T00:00:00') AND created_at < datetime(? || 'T00:00:00')",
    )
    .get(date, todayDate()) as { count: number };

  const falsePositiveCount = db
    .prepare(
      "SELECT COUNT(*) AS count FROM review_items WHERE status = 'false_positive' AND created_at >= datetime(? || 'T00:00:00') AND created_at < datetime(? || 'T00:00:00')",
    )
    .get(date, todayDate()) as { count: number };

  const llmCalls = db
    .prepare(
      "SELECT COUNT(*) AS count FROM llm_usage WHERE chat_id = ? AND created_at >= datetime(? || 'T00:00:00') AND created_at < datetime(? || 'T00:00:00')",
    )
    .get(chatId, date, todayDate()) as { count: number };

  const knowledgeAdded = db
    .prepare(
      "SELECT COUNT(*) AS count FROM knowledge_entries WHERE created_at >= datetime(? || 'T00:00:00') AND created_at < datetime(? || 'T00:00:00')",
    )
    .get(date, todayDate()) as { count: number };

  const openReviews = db
    .prepare("SELECT COUNT(*) AS count FROM review_items WHERE status = 'open'")
    .get() as { count: number };

  const report: DailyReport = {
    chatId,
    groupTitle,
    date,
    totalMessages: totalMessages.count,
    blockedCount: stat?.blocked_count ? Number(stat.blocked_count) : 0,
    reviewedCount: reviewedCount.count,
    approvedAdCount: approvedAdCount.count,
    falsePositiveCount: falsePositiveCount.count,
    llmCalls: llmCalls.count,
    knowledgeAdded: knowledgeAdded.count,
    openReviews: openReviews.count,
  };

  // Generate LLM insight if available and there's enough data
  if (client && totalMessages.count > 10) {
    try {
      const response = await client.chat.completions.create({
        model: getModelName().split(':')[1] || 'gpt-4.1-mini',
        temperature: 0.3,
        messages: [
          {
            role: 'system',
            content: '你是群聊运营分析师。根据数据生成一条简短洞察（50字以内），指出最值得关注的变化或建议。',
          },
          {
            role: 'user',
            content: JSON.stringify({
              group: groupTitle,
              date,
              total_messages: totalMessages.count,
              reviewed: reviewedCount.count,
              approved_ad: approvedAdCount.count,
              false_positive: falsePositiveCount.count,
              accuracy: formatAccuracy(approvedAdCount.count, falsePositiveCount.count),
              llm_calls: llmCalls.count,
              knowledge_added: knowledgeAdded.count,
              open_reviews: openReviews.count,
            }),
          },
        ],
        max_tokens: 100,
      });
      report.insight = response.choices[0]?.message?.content?.trim() || undefined;
    } catch {
      // LLM insight is optional, skip on failure
    }
  }

  // Upsert into daily_stats for historical tracking
  upsertDailyStat(chatId, date, {
    totalMessages: totalMessages.count,
    reviewedCount: reviewedCount.count,
    approvedAdCount: approvedAdCount.count,
    falsePositiveCount: falsePositiveCount.count,
    llmCalls: llmCalls.count,
    knowledgeAdded: knowledgeAdded.count,
  });

  return report;
}

export function formatReportMarkdown(report: DailyReport): string {
  const accuracy = formatAccuracy(report.approvedAdCount, report.falsePositiveCount);

  let md = `*📊 每日运营报告*\n`;
  md += `群组：${report.groupTitle}\n`;
  md += `日期：${report.date}\n\n`;

  md += `*消息量*\n`;
  md += `总消息：${report.totalMessages}\n`;
  md += `待审核：${report.openReviews}\n\n`;

  md += `*审核*\n`;
  md += `已处理：${report.reviewedCount}\n`;
  md += `确认广告：${report.approvedAdCount}\n`;
  md += `误报：${report.falsePositiveCount}\n`;
  md += `准确率：${accuracy}\n\n`;

  md += `*资源*\n`;
  md += `LLM 调用：${report.llmCalls}\n`;
  md += `新增知识：${report.knowledgeAdded}\n`;

  if (report.insight) {
    md += `\n💡 _${report.insight}_`;
  }

  return md;
}
