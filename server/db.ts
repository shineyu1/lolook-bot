import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type {
  AgentDecisionLog,
  GroupSettings,
  Intent,
  Platform,
  ReviewStatus,
  SatisfactionRating,
  ServiceTicket,
  SessionStatus,
  TicketStatus,
} from './types.ts';

const dataDir = path.resolve(process.cwd(), 'data');
mkdirSync(dataDir, { recursive: true });

export const db = new Database(path.join(dataDir, 'lolook.local.db'));
db.pragma('journal_mode = WAL');

export function initDb() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS group_settings (
      chat_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      platform TEXT NOT NULL,
      template TEXT NOT NULL DEFAULT 'general',
      review_group_chat_id TEXT NOT NULL DEFAULT '',
      qa_channel_ids TEXT NOT NULL DEFAULT '[]',
      official_user_ids TEXT NOT NULL DEFAULT '[]',
      admin_user_ids TEXT NOT NULL DEFAULT '[]',
      whitelist_user_ids TEXT NOT NULL DEFAULT '[]',
      whitelist_domains TEXT NOT NULL DEFAULT '[]',
      blocked_domains TEXT NOT NULL DEFAULT '[]',
      blocked_keywords TEXT NOT NULL DEFAULT '[]',
      soft_ad_phrases TEXT NOT NULL DEFAULT '[]',
      allowed_promotion_channel_ids TEXT NOT NULL DEFAULT '[]',
      auto_delete_enabled INTEGER NOT NULL DEFAULT 0,
      high_traffic_messages_per_minute INTEGER NOT NULL DEFAULT 80,
      llm_minute_limit INTEGER NOT NULL DEFAULT 20,
      llm_hour_limit INTEGER NOT NULL DEFAULT 400,
      llm_day_limit INTEGER NOT NULL DEFAULT 2000,
      strictness TEXT NOT NULL DEFAULT 'normal',
      qa_auto_reply_enabled INTEGER NOT NULL DEFAULT 1,
      unknown_answer_mode TEXT NOT NULL DEFAULT 'say_unknown',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      channel_id TEXT,
      message_id TEXT NOT NULL,
      user_id_hash TEXT NOT NULL,
      username TEXT,
      text_excerpt TEXT NOT NULL,
      normalized_text TEXT NOT NULL,
      risk TEXT NOT NULL,
      route TEXT NOT NULL,
      reasons_json TEXT NOT NULL,
      llm_used INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS review_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_row_id INTEGER NOT NULL,
      category TEXT NOT NULL,
      confidence REAL NOT NULL,
      reason TEXT NOT NULL,
      suggested_action TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT,
      FOREIGN KEY(message_row_id) REFERENCES messages(id)
    );

    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_item_id INTEGER,
      message_row_id INTEGER,
      label TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS knowledge_sources (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS knowledge_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_id INTEGER,
      question TEXT NOT NULL,
      answer TEXT NOT NULL,
      tags_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(source_id) REFERENCES knowledge_sources(id)
    );

    CREATE TABLE IF NOT EXISTS experience_patterns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      pattern TEXT NOT NULL,
      cues_json TEXT NOT NULL DEFAULT '[]',
      action TEXT NOT NULL DEFAULT 'review',
      status TEXT NOT NULL DEFAULT 'suggested',
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS llm_usage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      usage_type TEXT NOT NULL,
      model TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS daily_stats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      date TEXT NOT NULL,
      total_messages INTEGER NOT NULL DEFAULT 0,
      blocked_count INTEGER NOT NULL DEFAULT 0,
      reviewed_count INTEGER NOT NULL DEFAULT 0,
      approved_ad_count INTEGER NOT NULL DEFAULT 0,
      false_positive_count INTEGER NOT NULL DEFAULT 0,
      llm_calls INTEGER NOT NULL DEFAULT 0,
      knowledge_added INTEGER NOT NULL DEFAULT 0,
      UNIQUE(chat_id, date)
    );

    CREATE TABLE IF NOT EXISTS agent_decisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_row_id INTEGER NOT NULL,
      tools_called TEXT NOT NULL DEFAULT '[]',
      reasoning_steps TEXT NOT NULL DEFAULT '[]',
      decision TEXT NOT NULL,
      confidence REAL NOT NULL,
      latency_ms INTEGER NOT NULL,
      session_id INTEGER,
      input_text TEXT,
      output_text TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS tool_call_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      agent_decision_id INTEGER,
      tool_name TEXT NOT NULL,
      input_params TEXT,
      output_summary TEXT,
      duration_ms INTEGER,
      success INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS service_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL,
      user_id_hash TEXT NOT NULL,
      username TEXT,
      status TEXT NOT NULL DEFAULT 'active',
      intent TEXT,
      message_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      closed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS service_config (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id TEXT NOT NULL DEFAULT '*',
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(chat_id, key)
    );

    CREATE TABLE IF NOT EXISTS service_tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      chat_id TEXT NOT NULL,
      user_id_hash TEXT NOT NULL,
      username TEXT,
      question TEXT NOT NULL,
      intent TEXT NOT NULL DEFAULT 'post_sale',
      status TEXT NOT NULL DEFAULT 'open',
      assigned_to TEXT,
      resolution TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS satisfaction_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_row_id INTEGER NOT NULL,
      session_id INTEGER NOT NULL,
      rating TEXT NOT NULL,
      note TEXT,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  // Migrate existing tables: add new columns if missing
  ensureColumn('group_settings', 'template', "TEXT NOT NULL DEFAULT 'general'");
  ensureColumn('group_settings', 'review_group_chat_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('agent_decisions', 'session_id', 'INTEGER');
  ensureColumn('agent_decisions', 'input_text', 'TEXT');
  ensureColumn('agent_decisions', 'output_text', 'TEXT');
  ensureColumn('group_settings', 'blocked_domains', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('group_settings', 'blocked_keywords', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('group_settings', 'soft_ad_phrases', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('group_settings', 'allowed_promotion_channel_ids', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('group_settings', 'qa_auto_reply_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('group_settings', 'unknown_answer_mode', "TEXT NOT NULL DEFAULT 'say_unknown'");

  ensureGroupSettings({
    chatId: 'local-test',
    title: '默认运营群',
    platform: 'telegram',
    template: 'general',
    reviewGroupChatId: '',
    qaChannelIds: ['qa'],
    officialUserIds: ['owner', 'official'],
    adminUserIds: ['owner', 'admin'],
    whitelistUserIds: ['owner', 'official', 'admin'],
    whitelistDomains: ['telegram.org'],
    blockedDomains: [],
    blockedKeywords: ['免费nitro', '助记词', '验证码', '返利', '空投', '代充', '卖号', '低价会员'],
    softAdPhrases: ['私聊', '看我主页', '有渠道', '想进的看', '加客服', '进频道'],
    allowedPromotionChannelIds: [],
    autoDeleteEnabled: false,
    highTrafficMessagesPerMinute: 80,
    llmMinuteLimit: 20,
    llmHourLimit: 400,
    llmDayLimit: 2000,
    strictness: 'normal',
    qaAutoReplyEnabled: true,
    unknownAnswerMode: 'say_unknown',
  });
  db.prepare("UPDATE group_settings SET title = '默认运营群' WHERE chat_id = 'local-test' AND title = 'Local Test Group'").run();
}

function ensureColumn(table: string, column: string, definition: string) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  if (!columns.some((item) => item.name === column)) {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
  }
}

export function parseJsonArray(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

function stringifyArray(values: string[]) {
  return JSON.stringify(values.map((value) => value.trim()).filter(Boolean));
}

export function rowToSettings(row: Record<string, unknown>): GroupSettings {
  return {
    chatId: String(row.chat_id),
    title: String(row.title),
    platform: String(row.platform) as Platform,
    template: (String(row.template) as GroupSettings['template']) || 'general',
    reviewGroupChatId: String(row.review_group_chat_id ?? ''),
    qaChannelIds: parseJsonArray(String(row.qa_channel_ids)),
    officialUserIds: parseJsonArray(String(row.official_user_ids)),
    adminUserIds: parseJsonArray(String(row.admin_user_ids)),
    whitelistUserIds: parseJsonArray(String(row.whitelist_user_ids)),
    whitelistDomains: parseJsonArray(String(row.whitelist_domains)),
    blockedDomains: parseJsonArray(String(row.blocked_domains)),
    blockedKeywords: parseJsonArray(String(row.blocked_keywords)),
    softAdPhrases: parseJsonArray(String(row.soft_ad_phrases)),
    allowedPromotionChannelIds: parseJsonArray(String(row.allowed_promotion_channel_ids)),
    autoDeleteEnabled: Boolean(row.auto_delete_enabled),
    highTrafficMessagesPerMinute: Number(row.high_traffic_messages_per_minute),
    llmMinuteLimit: Number(row.llm_minute_limit),
    llmHourLimit: Number(row.llm_hour_limit),
    llmDayLimit: Number(row.llm_day_limit),
    strictness: String(row.strictness) as GroupSettings['strictness'],
    qaAutoReplyEnabled: Boolean(row.qa_auto_reply_enabled),
    unknownAnswerMode: String(row.unknown_answer_mode) as GroupSettings['unknownAnswerMode'],
  };
}

export function getSettings(chatId: string, title = 'Telegram Group'): GroupSettings {
  const existing = db.prepare('SELECT * FROM group_settings WHERE chat_id = ?').get(chatId) as
    | Record<string, unknown>
    | undefined;
  if (existing) return rowToSettings(existing);

  const settings: GroupSettings = {
    chatId,
    title,
    platform: 'telegram',
    template: 'general',
    reviewGroupChatId: '',
    qaChannelIds: [],
    officialUserIds: [],
    adminUserIds: [],
    whitelistUserIds: [],
    whitelistDomains: [],
    blockedDomains: [],
    blockedKeywords: ['免费nitro', '助记词', '验证码', '返利', '空投', '代充', '卖号', '低价会员'],
    softAdPhrases: ['私聊', '看我主页', '有渠道', '想进的看', '加客服', '进频道'],
    allowedPromotionChannelIds: [],
    autoDeleteEnabled: false,
    highTrafficMessagesPerMinute: 80,
    llmMinuteLimit: 20,
    llmHourLimit: 400,
    llmDayLimit: 2000,
    strictness: 'normal',
    qaAutoReplyEnabled: true,
    unknownAnswerMode: 'say_unknown',
  };
  ensureGroupSettings(settings);
  return settings;
}

export function ensureGroupSettings(settings: GroupSettings) {
  db.prepare(`
    INSERT INTO group_settings (
      chat_id, title, platform, template, review_group_chat_id,
      qa_channel_ids, official_user_ids, admin_user_ids,
      whitelist_user_ids, whitelist_domains, blocked_domains, blocked_keywords,
      soft_ad_phrases, allowed_promotion_channel_ids, auto_delete_enabled,
      high_traffic_messages_per_minute, llm_minute_limit, llm_hour_limit,
      llm_day_limit, strictness, qa_auto_reply_enabled, unknown_answer_mode
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat_id) DO NOTHING
  `).run(
    settings.chatId,
    settings.title,
    settings.platform,
    settings.template,
    settings.reviewGroupChatId,
    stringifyArray(settings.qaChannelIds),
    stringifyArray(settings.officialUserIds),
    stringifyArray(settings.adminUserIds),
    stringifyArray(settings.whitelistUserIds),
    stringifyArray(settings.whitelistDomains),
    stringifyArray(settings.blockedDomains),
    stringifyArray(settings.blockedKeywords),
    stringifyArray(settings.softAdPhrases),
    stringifyArray(settings.allowedPromotionChannelIds),
    settings.autoDeleteEnabled ? 1 : 0,
    settings.highTrafficMessagesPerMinute,
    settings.llmMinuteLimit,
    settings.llmHourLimit,
    settings.llmDayLimit,
    settings.strictness,
    settings.qaAutoReplyEnabled ? 1 : 0,
    settings.unknownAnswerMode,
  );
}

export function updateSettings(settings: GroupSettings) {
  db.prepare(`
    UPDATE group_settings
    SET title = ?, template = ?, review_group_chat_id = ?,
      qa_channel_ids = ?, official_user_ids = ?, admin_user_ids = ?,
      whitelist_user_ids = ?, whitelist_domains = ?, blocked_domains = ?,
      blocked_keywords = ?, soft_ad_phrases = ?, allowed_promotion_channel_ids = ?,
      auto_delete_enabled = ?,
      high_traffic_messages_per_minute = ?, llm_minute_limit = ?,
      llm_hour_limit = ?, llm_day_limit = ?, strictness = ?,
      qa_auto_reply_enabled = ?, unknown_answer_mode = ?,
      updated_at = CURRENT_TIMESTAMP
    WHERE chat_id = ?
  `).run(
    settings.title,
    settings.template,
    settings.reviewGroupChatId,
    stringifyArray(settings.qaChannelIds),
    stringifyArray(settings.officialUserIds),
    stringifyArray(settings.adminUserIds),
    stringifyArray(settings.whitelistUserIds),
    stringifyArray(settings.whitelistDomains),
    stringifyArray(settings.blockedDomains),
    stringifyArray(settings.blockedKeywords),
    stringifyArray(settings.softAdPhrases),
    stringifyArray(settings.allowedPromotionChannelIds),
    settings.autoDeleteEnabled ? 1 : 0,
    settings.highTrafficMessagesPerMinute,
    settings.llmMinuteLimit,
    settings.llmHourLimit,
    settings.llmDayLimit,
    settings.strictness,
    settings.qaAutoReplyEnabled ? 1 : 0,
    settings.unknownAnswerMode,
    settings.chatId,
  );
}

export function updateReviewStatus(id: number, status: ReviewStatus, note?: string) {
  db.prepare(`
    UPDATE review_items
    SET status = ?, resolved_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(status, id);

  const review = db.prepare('SELECT message_row_id FROM review_items WHERE id = ?').get(id) as
    | { message_row_id: number }
    | undefined;
  db.prepare(`
    INSERT INTO feedback (review_item_id, message_row_id, label, note)
    VALUES (?, ?, ?, ?)
  `).run(id, review?.message_row_id ?? null, status, note ?? null);
}

export function getDashboardSummary() {
  const openReviews = db.prepare("SELECT COUNT(*) AS count FROM review_items WHERE status = 'open'").get() as {
    count: number;
  };
  const approvedKnowledge = db
    .prepare("SELECT COUNT(*) AS count FROM knowledge_entries WHERE status = 'approved'")
    .get() as { count: number };
  const pendingKnowledge = db
    .prepare("SELECT COUNT(*) AS count FROM knowledge_entries WHERE status = 'pending'")
    .get() as { count: number };
  const llmToday = db
    .prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE created_at >= datetime('now', '-1 day')")
    .get() as { count: number };
  const messagesToday = db
    .prepare("SELECT COUNT(*) AS count FROM messages WHERE created_at >= datetime('now', '-1 day')")
    .get() as { count: number };

  return {
    openReviews: openReviews.count,
    approvedKnowledge: approvedKnowledge.count,
    pendingKnowledge: pendingKnowledge.count,
    llmToday: llmToday.count,
    messagesToday: messagesToday.count,
  };
}

// --- Daily stats ---

export function upsertDailyStat(
  chatId: string,
  date: string,
  data: Partial<{
    totalMessages: number;
    blockedCount: number;
    reviewedCount: number;
    approvedAdCount: number;
    falsePositiveCount: number;
    llmCalls: number;
    knowledgeAdded: number;
  }>,
) {
  db.prepare(`
    INSERT INTO daily_stats (chat_id, date, total_messages, blocked_count, reviewed_count,
      approved_ad_count, false_positive_count, llm_calls, knowledge_added)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat_id, date) DO UPDATE SET
      total_messages = total_messages + excluded.total_messages,
      blocked_count = blocked_count + excluded.blocked_count,
      reviewed_count = reviewed_count + excluded.reviewed_count,
      approved_ad_count = approved_ad_count + excluded.approved_ad_count,
      false_positive_count = false_positive_count + excluded.false_positive_count,
      llm_calls = llm_calls + excluded.llm_calls,
      knowledge_added = knowledge_added + excluded.knowledge_added
  `).run(
    chatId,
    date,
    data.totalMessages ?? 0,
    data.blockedCount ?? 0,
    data.reviewedCount ?? 0,
    data.approvedAdCount ?? 0,
    data.falsePositiveCount ?? 0,
    data.llmCalls ?? 0,
    data.knowledgeAdded ?? 0,
  );
}

export function getDailyStats(chatId: string, days: number) {
  return db
    .prepare(
      `SELECT * FROM daily_stats WHERE chat_id = ? ORDER BY date DESC LIMIT ?`,
    )
    .all(chatId, days);
}

// --- Agent decisions ---

export function logAgentDecision(decision: AgentDecisionLog) {
  db.prepare(`
    INSERT INTO agent_decisions (message_row_id, tools_called, reasoning_steps, decision, confidence, latency_ms)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    decision.messageRowId,
    JSON.stringify(decision.toolsCalled),
    JSON.stringify(decision.reasoningSteps),
    decision.decision,
    decision.confidence,
    decision.latencyMs,
  );
}

// --- Service Sessions ---

export function createSession(chatId: string, userIdHash: string, username?: string) {
  const result = db.prepare(`
    INSERT INTO service_sessions (chat_id, user_id_hash, username)
    VALUES (?, ?, ?)
  `).run(chatId, userIdHash, username ?? null);
  return Number(result.lastInsertRowid);
}

export function getActiveSession(chatId: string, userIdHash: string) {
  return db.prepare(`
    SELECT * FROM service_sessions
    WHERE chat_id = ? AND user_id_hash = ? AND status = 'active'
    ORDER BY id DESC LIMIT 1
  `).get(chatId, userIdHash) as Record<string, unknown> | undefined;
}

export function getOrCreateSession(chatId: string, userIdHash: string, username?: string) {
  // Close expired sessions first (30 min inactivity)
  db.prepare(`
    UPDATE service_sessions SET status = 'closed', closed_at = CURRENT_TIMESTAMP
    WHERE status = 'active'
      AND created_at < datetime('now', '-30 minutes')
  `).run();

  const existing = getActiveSession(chatId, userIdHash);
  if (existing) return existing;

  const id = createSession(chatId, userIdHash, username);
  return db.prepare('SELECT * FROM service_sessions WHERE id = ?').get(id) as Record<string, unknown>;
}

export function updateSessionIntent(sessionId: number, intent: Intent) {
  db.prepare('UPDATE service_sessions SET intent = ? WHERE id = ?').run(intent, sessionId);
}

export function incrementSessionMessages(sessionId: number) {
  db.prepare('UPDATE service_sessions SET message_count = message_count + 1 WHERE id = ?').run(sessionId);
}

export function closeSession(sessionId: number) {
  db.prepare("UPDATE service_sessions SET status = 'closed', closed_at = CURRENT_TIMESTAMP WHERE id = ?").run(sessionId);
}

export function escalateSession(sessionId: number) {
  db.prepare("UPDATE service_sessions SET status = 'escalated' WHERE id = ?").run(sessionId);
}

export function getSessionMessages(sessionId: number, chatId: string, userIdHash: string, limit = 20) {
  return db.prepare(`
    SELECT text_excerpt, route, created_at
    FROM messages
    WHERE chat_id = ? AND user_id_hash = ?
      AND created_at >= (SELECT created_at FROM service_sessions WHERE id = ?)
    ORDER BY id ASC LIMIT ?
  `).all(chatId, userIdHash, sessionId, limit) as Array<{ text_excerpt: string; route: string; created_at: string }>;
}

export function listSessions(chatId: string, status?: SessionStatus) {
  const query = status
    ? 'SELECT * FROM service_sessions WHERE chat_id = ? AND status = ? ORDER BY id DESC LIMIT 50'
    : 'SELECT * FROM service_sessions WHERE chat_id = ? ORDER BY id DESC LIMIT 50';
  return db.prepare(query).all(chatId, ...(status ? [status] : [])) as Array<Record<string, unknown>>;
}

// --- Service Tickets ---

export function createTicket(
  sessionId: number,
  chatId: string,
  userIdHash: string,
  question: string,
  intent: Intent,
  username?: string,
): number {
  const result = db.prepare(`
    INSERT INTO service_tickets (session_id, chat_id, user_id_hash, username, question, intent)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sessionId, chatId, userIdHash, username ?? null, question, intent);
  return Number(result.lastInsertRowid);
}

export function resolveTicket(ticketId: number, resolution: string) {
  db.prepare(`
    UPDATE service_tickets
    SET status = 'resolved', resolution = ?, resolved_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `).run(resolution, ticketId);
}

export function assignTicket(ticketId: number, assignedTo: string) {
  db.prepare("UPDATE service_tickets SET status = 'in_progress', assigned_to = ? WHERE id = ?").run(assignedTo, ticketId);
}

export function closeTicket(ticketId: number) {
  db.prepare("UPDATE service_tickets SET status = 'closed', resolved_at = CURRENT_TIMESTAMP WHERE id = ?").run(ticketId);
}

export function getTicket(ticketId: number) {
  return db.prepare('SELECT * FROM service_tickets WHERE id = ?').get(ticketId) as Record<string, unknown> | undefined;
}

export function listTickets(chatId: string, status?: TicketStatus) {
  const query = status
    ? 'SELECT * FROM service_tickets WHERE chat_id = ? AND status = ? ORDER BY id DESC LIMIT 50'
    : 'SELECT * FROM service_tickets WHERE chat_id = ? ORDER BY id DESC LIMIT 50';
  return db.prepare(query).all(chatId, ...(status ? [status] : [])) as Array<Record<string, unknown>>;
}

// --- Satisfaction Feedback ---

export function recordFeedback(messageRowId: number, sessionId: number, rating: SatisfactionRating, note?: string) {
  db.prepare(`
    INSERT INTO satisfaction_feedback (message_row_id, session_id, rating, note)
    VALUES (?, ?, ?, ?)
  `).run(messageRowId, sessionId, rating, note ?? null);
}

export function getSessionFeedback(sessionId: number) {
  return db.prepare('SELECT * FROM satisfaction_feedback WHERE session_id = ? ORDER BY id DESC').all(sessionId);
}

// --- Service Config ---

const defaultConfig: Record<string, string> = {
  replyStyle: 'warm',
  replyPersona: '你是这个社群的运营人员，群友 @你 就是在跟你说话。你的回复要像一个真实的人在管群，而不是机器人。说话风格：轻松自然、带点温度，不官腔不模板化。',
  greetingTemplate: '嘿，我在呢！有什么可以帮你的？',
  unknownTemplate: '这个问题我暂时还不确定，我帮你去问问团队，有消息了第一时间告诉你。',
  complaintTemplate: '理解你的感受，真的很抱歉给你带来了不好的体验。我已经把你的反馈记录下来，团队会认真处理的。',
  escalationKeywords: '投诉,退款,骗子,垃圾,傻逼,操,妈的,fuck',
  autoReplyGreeting: 'true',
};

export function getConfig(chatId: string, key: string): string {
  const row = db.prepare('SELECT value FROM service_config WHERE (chat_id = ? OR chat_id = ?) AND key = ? ORDER BY chat_id = ? DESC LIMIT 1')
    .get(chatId, '*', key, chatId) as { value: string } | undefined;
  return row?.value ?? defaultConfig[key] ?? '';
}

export function getAllConfig(chatId: string): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM service_config WHERE chat_id = ? OR chat_id = ? ORDER BY key')
    .all(chatId, '*') as Array<{ key: string; value: string }>;
  const result: Record<string, string> = { ...defaultConfig };
  for (const row of rows) result[row.key] = row.value;
  return result;
}

export function setConfig(chatId: string, key: string, value: string): void {
  db.prepare(`INSERT INTO service_config (chat_id, key, value) VALUES (?, ?, ?)
    ON CONFLICT(chat_id, key) DO UPDATE SET value = ?, updated_at = CURRENT_TIMESTAMP`)
    .run(chatId, key, value, value);
}

// --- Service Metrics ---

export function getServiceMetrics(chatId: string): Record<string, unknown> {
  const totalSessions = db.prepare('SELECT COUNT(*) AS count FROM service_sessions WHERE chat_id = ?').get(chatId) as { count: number };
  const activeSessions = db.prepare("SELECT COUNT(*) AS count FROM service_sessions WHERE chat_id = ? AND status = 'active'").get(chatId) as { count: number };
  const openTickets = db.prepare("SELECT COUNT(*) AS count FROM service_tickets WHERE chat_id = ? AND status IN ('open', 'in_progress')").get(chatId) as { count: number };
  const resolvedToday = db.prepare("SELECT COUNT(*) AS count FROM service_tickets WHERE chat_id = ? AND status = 'resolved' AND resolved_at >= datetime('now', '-1 day')").get(chatId) as { count: number };

  const avgResolution = db.prepare(`
    SELECT AVG(
      (julianday(resolved_at) - julianday(created_at)) * 24 * 60
    ) AS avg_minutes
    FROM service_tickets WHERE chat_id = ? AND status = 'resolved'
  `).get(chatId) as { avg_minutes: number | null };

  const feedback = db.prepare(`
    SELECT rating, COUNT(*) AS count FROM satisfaction_feedback sf
    JOIN service_sessions ss ON sf.session_id = ss.id
    WHERE ss.chat_id = ? AND sf.created_at >= datetime('now', '-7 days')
    GROUP BY rating
  `).all(chatId) as Array<{ rating: string; count: number }>;

  const helpful = feedback.find((f) => f.rating === 'helpful')?.count ?? 0;
  const notHelpful = feedback.find((f) => f.rating === 'not_helpful')?.count ?? 0;
  const total = helpful + notHelpful;

  const intentDist = db.prepare(`
    SELECT intent, COUNT(*) AS count FROM service_sessions
    WHERE chat_id = ? AND intent IS NOT NULL
    GROUP BY intent
  `).all(chatId) as Array<{ intent: string; count: number }>;

  const intentDistMap: Record<string, number> = {};
  for (const row of intentDist) intentDistMap[row.intent] = row.count;

  const topUnanswered = db.prepare(`
    SELECT question, COUNT(*) AS count FROM service_tickets
    WHERE chat_id = ? AND status != 'resolved'
    GROUP BY question ORDER BY count DESC LIMIT 10
  `).all(chatId) as Array<{ question: string; count: number }>;

  return {
    totalSessions: totalSessions.count,
    activeSessions: activeSessions.count,
    openTickets: openTickets.count,
    resolvedToday: resolvedToday.count,
    avgResolutionMinutes: Math.round(avgResolution.avg_minutes ?? 0),
    satisfactionRate: total > 0 ? Math.round((helpful / total) * 100) : 0,
    intentDistribution: intentDistMap,
    topUnansweredQuestions: topUnanswered,
  };
}
