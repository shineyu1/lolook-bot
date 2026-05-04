import { db } from './db.ts';
import { generateDailyReport, formatReportMarkdown } from './reporter.ts';
import { clusterSimilarQuestions } from './knowledge.ts';
import { draftKnowledgeEntries } from './llm.ts';

let lastDailyReport: string | null = null;
let lastWeeklyCheck: string | null = null;

let botInstance: { telegram: { sendMessage: (chatId: string, text: string) => Promise<unknown> } } | null = null;

export function setBot(bot: typeof botInstance) {
  botInstance = bot;
}

export function startScheduler() {
  const intervalMs = 60_000;

  const tick = async () => {
    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    const isMonday = now.getUTCDay() === 1;

    if (lastDailyReport !== today) {
      lastDailyReport = today;
      await runDailyReports();
    }

    if (isMonday && lastWeeklyCheck !== today) {
      lastWeeklyCheck = today;
      await runWeeklyCheck();
    }

    if (now.getUTCMinutes() === 0) {
      await snapshotHourlyStats();
    }
  };

  void tick();
  setInterval(() => void tick(), intervalMs);

  console.log('[Scheduler] Started — daily reports + weekly rule checks + auto-grow enabled.');
}

async function runDailyReports() {
  try {
    const groups = db.prepare('SELECT * FROM group_settings').all() as Array<Record<string, unknown>>;

    for (const group of groups) {
      const chatId = String(group.chat_id);
      const title = String(group.title);

      const report = await generateDailyReport(chatId, title);
      const messageText = formatReportMarkdown(report);

      console.log(`\n${messageText}\n---`);

      const reviewGroupId = String(group.review_group_chat_id ?? '');
      if (botInstance && reviewGroupId) {
        try {
          await botInstance.telegram.sendMessage(reviewGroupId, messageText, {
            parse_mode: 'Markdown',
          } as unknown as never);
          console.log(`[Scheduler] Daily report sent to ${title} (${reviewGroupId})`);
        } catch (err) {
          console.error(`[Scheduler] Failed to send report to ${title}:`, err instanceof Error ? err.message : err);
        }
      }
    }
  } catch (err) {
    console.error('[Scheduler] Daily report generation failed:', err);
  }
}

async function runWeeklyCheck() {
  try {
    const groups = db.prepare('SELECT * FROM group_settings').all() as Array<Record<string, unknown>>;

    for (const group of groups) {
      const chatId = String(group.chat_id);
      const title = String(group.title);

      // 1. Cluster similar questions → auto-create knowledge suggestions
      const clusters = clusterSimilarQuestions(chatId, 3, 168);
      let knowledgeSuggested = 0;

      for (const c of clusters) {
        // Check if already suggested (avoid duplicates)
        const existing = db
          .prepare("SELECT COUNT(*) AS count FROM knowledge_sources WHERE title LIKE ?")
          .get(`%${c.exemplar.slice(0, 30)}%`) as { count: number };
        if (existing.count > 0) continue;

        const source = db
          .prepare(
            `INSERT INTO knowledge_sources (type, title, content, status)
             VALUES ('text', ?, ?, 'pending')`,
          )
          .run(
            `高频问题: ${c.exemplar.slice(0, 60)}`,
            `群内近期有 ${c.frequency} 条相似问题：\n${c.exemplar}\n\n建议创建知识条目覆盖此问题。`,
          );
        const sourceId = Number(source.lastInsertRowid);

        // Also create a draft knowledge entry
        db.prepare(
          `INSERT INTO knowledge_entries (source_id, question, answer, tags_json, status)
           VALUES (?, ?, ?, ?, 'pending')`,
        ).run(
          sourceId,
          c.exemplar,
          `（待管理员补充回答 —— 群内近期有 ${c.frequency} 人问过类似问题）`,
          JSON.stringify(['自动聚类', '高频问题']),
        );

        knowledgeSuggested++;
        console.log(`[AutoGrow] Created knowledge suggestion for: "${c.exemplar.slice(0, 60)}" (${c.frequency}次)`);
      }

      if (knowledgeSuggested > 0) {
        console.log(`[AutoGrow] Weekly: suggested ${knowledgeSuggested} knowledge entries from question clusters.`);

        const reviewGroupId = String(group.review_group_chat_id ?? '');
        if (botInstance && reviewGroupId) {
          try {
            await botInstance.telegram.sendMessage(
              reviewGroupId,
              `*📚 知识库自动建议*\n本周发现 ${clusters.length} 个高频问题聚类，已自动创建 ${knowledgeSuggested} 条知识建议。请前往 Web 控制台审核。`,
              { parse_mode: 'Markdown' } as unknown as never,
            );
          } catch {
            // Non-critical
          }
        }
      }

      // 2. Pending experience patterns → auto-approve high-quality ones
      const pendingExperiences = db
        .prepare("SELECT COUNT(*) AS count FROM experience_patterns WHERE status = 'suggested'")
        .get() as { count: number };

      if (pendingExperiences.count >= 3) {
        // Auto-approve up to 3 pending patterns (oldest first = most validated)
        const toApprove = db
          .prepare(
            `SELECT id, category, pattern FROM experience_patterns
             WHERE status = 'suggested' ORDER BY id ASC LIMIT 3`,
          )
          .all() as Array<{ id: number; category: string; pattern: string }>;

        for (const exp of toApprove) {
          db.prepare("UPDATE experience_patterns SET status = 'approved' WHERE id = ?").run(exp.id);

          // Add keyword only to the current group, not all groups
          const keyword = exp.pattern.slice(0, 30);
          const row = db.prepare('SELECT blocked_keywords FROM group_settings WHERE chat_id = ?').get(chatId) as { blocked_keywords: string } | undefined;
          if (row) {
            let keywords: string[] = [];
            try { keywords = JSON.parse(row.blocked_keywords); } catch { keywords = []; }
            if (!keywords.includes(keyword)) {
              keywords.push(keyword);
              db.prepare('UPDATE group_settings SET blocked_keywords = ? WHERE chat_id = ?').run(JSON.stringify(keywords), chatId);
            }
          }
          console.log(`[RuleLoop] Auto-approved experience #${exp.id} and added keyword "${keyword}" to group ${chatId}`);
        }

        const reviewGroupId = String(group.review_group_chat_id ?? '');
        if (botInstance && reviewGroupId) {
          try {
            await botInstance.telegram.sendMessage(
              reviewGroupId,
              `*🔄 规则自动优化*\n已自动启用 ${toApprove.length} 条经验建议，并将关键词同步到所有群组规则。\n详情请查看 Web 控制台经验库。`,
              { parse_mode: 'Markdown' } as unknown as never,
            );
          } catch {
            // Non-critical
          }
        }
      }
    }

    // 3. Auto-grow knowledge from recent Q&A patterns
    await runAutoGrowCheck();

  } catch (err) {
    console.error('[Scheduler] Weekly check failed:', err);
  }
}

async function snapshotHourlyStats() {
  try {
    const groups = db.prepare('SELECT chat_id FROM group_settings').all() as Array<{ chat_id: string }>;
    const today = new Date().toISOString().slice(0, 10);

    for (const group of groups) {
      const msgs = db
        .prepare("SELECT COUNT(*) AS count FROM messages WHERE chat_id = ? AND created_at >= datetime('now', '-1 hour')")
        .get(group.chat_id) as { count: number };
      const llm = db
        .prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE chat_id = ? AND created_at >= datetime('now', '-1 hour')")
        .get(group.chat_id) as { count: number };

      db.prepare(`
        INSERT INTO daily_stats (chat_id, date, total_messages, llm_calls)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(chat_id, date) DO UPDATE SET
          total_messages = total_messages + ?,
          llm_calls = llm_calls + ?
      `).run(group.chat_id, today, msgs.count, llm.count, msgs.count, llm.count);
    }
  } catch {
    // Non-critical, skip
  }
}

async function runAutoGrowCheck() {
  try {
    const recentMessages = db
      .prepare(
        `SELECT m1.text_excerpt AS question, m2.text_excerpt AS answer,
                m1.chat_id AS chatId, m1.id AS qId, m2.id AS aId
         FROM messages m1
         JOIN messages m2 ON m1.chat_id = m2.chat_id
           AND m2.id > m1.id AND m2.id <= m1.id + 5
         WHERE m1.created_at >= datetime('now', '-24 hours')
           AND m2.created_at >= datetime('now', '-24 hours')
           AND m1.route IN ('qa_answer', 'qa_deferred')
           AND m2.route NOT IN ('review_ad', 'llm_ad_check')
         ORDER BY m1.id DESC LIMIT 50`,
      )
      .all() as Array<{ question: string; answer: string; chatId: string; qId: number; aId: number }>;

    const questionWords = /(吗|怎么|如何|哪里|什么时候|多少|为什么|是否|能不能|有没有|\?|？)/;
    let suggested = 0;

    for (const pair of recentMessages) {
      if (!questionWords.test(pair.question)) continue;
      if (pair.answer.length < 20) continue;

      // Check if this answer is already covered by knowledge
      const existing = db
        .prepare("SELECT COUNT(*) AS count FROM knowledge_entries WHERE answer LIKE ?")
        .get(`%${pair.answer.slice(0, 30)}%`) as { count: number };
      if (existing.count > 0) continue;

      // Create a knowledge source from the Q&A pair
      const title = `群内问答建议: ${pair.question.slice(0, 60)}`;
      const source = db
        .prepare('INSERT INTO knowledge_sources (type, title, content, status) VALUES (?, ?, ?, ?)')
        .run('text', title, `问题：${pair.question}\n回答：${pair.answer}`, 'pending');
      const sourceId = Number(source.lastInsertRowid);

      // Use LLM to draft entries if available, otherwise create a simple fallback
      try {
        const drafts = await draftKnowledgeEntries(
          `问题：${pair.question}\n回答：${pair.answer}`,
        );
        const insertEntry = db.prepare(`
          INSERT INTO knowledge_entries (source_id, question, answer, tags_json, status)
          VALUES (?, ?, ?, ?, 'pending')
        `);
        for (const draft of drafts) {
          insertEntry.run(sourceId, draft.question, draft.answer, JSON.stringify(draft.tags ?? []));
        }
      } catch {
        // Fallback: create a simple entry without LLM
        db.prepare(
          `INSERT INTO knowledge_entries (source_id, question, answer, tags_json, status)
           VALUES (?, ?, ?, ?, 'pending')`,
        ).run(sourceId, pair.question, pair.answer, JSON.stringify(['自动检测']));
      }

      suggested++;
      if (suggested >= 5) break;
    }

    if (suggested > 0) {
      console.log(`[AutoGrow] Created ${suggested} knowledge suggestions from Q&A patterns.`);
    }
  } catch (err) {
    console.error('[AutoGrow] Auto-grow check failed:', err);
  }
}
