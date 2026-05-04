/**
 * Agent Tool Registry
 *
 * All tools the OpenClaw Agent can call, defined in a single place.
 * Each tool = name + description + inputSchema + handler.
 *
 * Architecture notes:
 *   - Tools are exposed as REST endpoints for OpenClaw MCP to discover
 *   - Every call is logged to tool_call_logs for observability
 *   - Tools never contain "strategy" — they only do CRUD + search
 *   - Strategy lives in .openclaw/skills/customer-service/SKILL.md
 */

import { db } from './db.ts';
import { getApprovedKnowledge, autoOrganizeContent } from './knowledge.ts';

// ============================================================
// Tool Definition
// ============================================================

export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, { type: string; description: string; required?: boolean }>;
  handler: (params: Record<string, unknown>) => Promise<unknown>;
}

// ============================================================
// Tool Implementations
// ============================================================

const searchKnowledge: ToolDef = {
  name: 'searchKnowledge',
  description: '搜索已启用的知识库条目，返回匹配的 Q&A。用于回答用户关于产品、项目、活动的问题。',
  inputSchema: {
    query: { type: 'string', description: '用户问题的关键词或完整问题', required: true },
  },
  handler: async (params) => {
    const query = String(params.query ?? '');
    const results = getApprovedKnowledge(query);
    return {
      matchCount: results.length,
      topResults: results.slice(0, 5).map((r) => ({
        id: r.id,
        question: r.question,
        answer: r.answer.slice(0, 500),
        score: r.score,
      })),
    };
  },
};

const getUserHistory: ToolDef = {
  name: 'getUserHistory',
  description: '查询用户在群内的近期消息记录，用于判断用户背景和消息模式。',
  inputSchema: {
    userIdHash: { type: 'string', description: '用户 ID 的哈希值', required: true },
    chatId: { type: 'string', description: '群组 ID', required: true },
  },
  handler: async (params) => {
    const rows = db
      .prepare(
        `SELECT text_excerpt, route, risk, created_at
         FROM messages WHERE chat_id = ? AND user_id_hash = ?
         ORDER BY id DESC LIMIT 10`,
      )
      .all(String(params.chatId), String(params.userIdHash)) as Array<Record<string, unknown>>;

    return {
      messageCount: rows.length,
      recentMessages: rows.map((r) => ({
        text: r.text_excerpt,
        route: r.route,
        risk: r.risk,
        time: r.created_at,
      })),
      hasHistory: rows.length > 0,
    };
  },
};

const searchSimilarCases: ToolDef = {
  name: 'searchSimilarCases',
  description: '搜索历史上类似的审核案例，用于辅助判断当前消息是否违规。',
  inputSchema: {
    text: { type: 'string', description: '要搜索的消息文本', required: true },
  },
  handler: async (params) => {
    const text = String(params.text ?? '').toLowerCase();
    const rows = db
      .prepare(
        `SELECT r.id, r.category, r.confidence, r.reason, r.suggested_action, r.status, m.text_excerpt
         FROM review_items r
         JOIN messages m ON m.id = r.message_row_id
         WHERE r.status != 'open'
         ORDER BY r.id DESC LIMIT 100`,
      )
      .all() as Array<Record<string, unknown>>;

    const terms = tokenize(text);
    const scored = rows
      .map((r) => ({
        id: r.id,
        category: r.category,
        suggestedAction: r.suggested_action,
        status: r.status,
        reason: r.reason,
        text: r.text_excerpt,
        score: terms.reduce((s, t) => s + (String(r.text_excerpt ?? '').toLowerCase().includes(t) ? 1 : 0), 0),
      }))
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    return {
      matchCount: scored.length,
      similarCases: scored,
    };
  },
};

const checkTraffic: ToolDef = {
  name: 'checkTraffic',
  description: '查询当前群聊的消息频率（最近 1 分钟），判断是否处于高峰期。',
  inputSchema: {
    chatId: { type: 'string', description: '群组 ID', required: true },
  },
  handler: async (params) => {
    const count = db
      .prepare("SELECT COUNT(*) AS count FROM messages WHERE chat_id = ? AND created_at >= datetime('now', '-1 minute')")
      .get(String(params.chatId)) as { count: number };

    const dayCount = db
      .prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE chat_id = ? AND created_at >= datetime('now', '-1 day')")
      .get(String(params.chatId)) as { count: number };

    return {
      messagesPerMinute: count.count,
      isHighTraffic: count.count >= 80,
      llmUsedToday: dayCount.count,
    };
  },
};

const getMetrics: ToolDef = {
  name: 'getMetrics',
  description: '获取今日运营指标：LLM 调用量、待处理工单数、活跃会话数。用于 Agent 判断是否需要降级处理。',
  inputSchema: {
    chatId: { type: 'string', description: '群组 ID', required: true },
  },
  handler: async (params) => {
    const chatId = String(params.chatId);

    const llmToday = db
      .prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE chat_id = ? AND created_at >= datetime('now', '-1 day')")
      .get(chatId) as { count: number };

    const openTickets = db
      .prepare("SELECT COUNT(*) AS count FROM service_tickets WHERE chat_id = ? AND status IN ('open', 'in_progress')")
      .get(chatId) as { count: number };

    const activeSessions = db
      .prepare("SELECT COUNT(*) AS count FROM service_sessions WHERE chat_id = ? AND status = 'active'")
      .get(chatId) as { count: number };

    const satisfaction = db
      .prepare(
        `SELECT rating, COUNT(*) AS count FROM satisfaction_feedback sf
         JOIN service_sessions ss ON sf.session_id = ss.id
         WHERE ss.chat_id = ? AND sf.created_at >= datetime('now', '-7 days')
         GROUP BY rating`,
      )
      .all(chatId) as Array<{ rating: string; count: number }>;

    const helpful = satisfaction.find((f) => f.rating === 'helpful')?.count ?? 0;
    const total = satisfaction.reduce((s, f) => s + f.count, 0);

    return {
      llmUsedToday: llmToday.count,
      openTickets: openTickets.count,
      activeSessions: activeSessions.count,
      satisfactionRate: total > 0 ? Math.round((helpful / total) * 100) : 0,
    };
  },
};

const createTicket: ToolDef = {
  name: 'createTicket',
  description: '创建一个客服工单。当知识库无法回答用户问题、或用户投诉时调用。',
  inputSchema: {
    chatId: { type: 'string', description: '群组 ID', required: true },
    userIdHash: { type: 'string', description: '用户 ID 哈希', required: true },
    username: { type: 'string', description: '用户名', required: false },
    question: { type: 'string', description: '用户的问题原文', required: true },
    intent: { type: 'string', description: '意图分类: pre_sale/post_sale/technical/complaint/chitchat', required: true },
    sessionId: { type: 'number', description: '当前会话 ID（可选）', required: false },
  },
  handler: async (params) => {
    const sessionId = Number(params.sessionId ?? 0);
    const result = db
      .prepare(
        `INSERT INTO service_tickets (session_id, chat_id, user_id_hash, username, question, intent)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        sessionId,
        String(params.chatId),
        String(params.userIdHash),
        params.username ? String(params.username) : null,
        String(params.question),
        String(params.intent),
      );

    return {
      ticketId: Number(result.lastInsertRowid),
      status: 'open',
      message: `工单已创建，管理员将尽快处理。`,
    };
  },
};

const addToKnowledge: ToolDef = {
  name: 'addToKnowledge',
  description: '将一条新的信息写入知识库（状态为 pending，需管理员审核后启用）。用于沉淀群内出现的新 FAQ。',
  inputSchema: {
    title: { type: 'string', description: '知识条目标题（如"XX 项目的申请条件"）', required: true },
    content: { type: 'string', description: '知识内容（问题+回答）', required: true },
  },
  handler: async (params) => {
    const result = await autoOrganizeContent(
      'text',
      String(params.title),
      String(params.content),
    );
    return {
      sourceId: result.sourceId,
      entryCount: result.entryCount,
      entries: result.entries,
      message: `已创建 ${result.entryCount} 条待审核知识条目。`,
    };
  },
};

const suggestRule: ToolDef = {
  name: 'suggestRule',
  description: '建议新增一条检测规则（写入经验库，管理员审核后生效）。用于发现新型广告话术模式时。',
  inputSchema: {
    category: { type: 'string', description: '分类: scam/commerce/invite/web3/other', required: true },
    pattern: { type: 'string', description: '检测模式（关键词或描述）', required: true },
    action: { type: 'string', description: '建议动作: review/delete/mute', required: false },
  },
  handler: async (params) => {
    const pattern = String(params.pattern ?? '').slice(0, 180);
    const action = String(params.action ?? 'review');

    db.prepare(
      `INSERT INTO experience_patterns (category, pattern, cues_json, action, status)
       VALUES (?, ?, ?, ?, 'suggested')`,
    ).run(String(params.category), pattern, JSON.stringify([pattern]), action);

    return {
      created: true,
      category: params.category,
      pattern,
      action,
      message: '规则建议已提交，管理员审核后生效。',
    };
  },
};

// ============================================================
// Registry
// ============================================================

export const allTools: ToolDef[] = [
  searchKnowledge,
  getUserHistory,
  searchSimilarCases,
  checkTraffic,
  getMetrics,
  createTicket,
  addToKnowledge,
  suggestRule,
];

export function getTool(name: string): ToolDef | undefined {
  return allTools.find((t) => t.name === name);
}

/** OpenClaw MCP-compatible tool manifest */
export function getToolManifest() {
  return allTools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(
        Object.entries(t.inputSchema).map(([key, val]) => [key, { type: val.type, description: val.description }]),
      ),
      required: Object.entries(t.inputSchema)
        .filter(([, v]) => v.required)
        .map(([key]) => key),
    },
  }));
}

// ============================================================
// Tool Call Logging
// ============================================================

export function logToolCall(
  toolName: string,
  inputParams: Record<string, unknown>,
  outputSummary: unknown,
  durationMs: number,
  success: boolean,
  agentDecisionId?: number,
) {
  db.prepare(`
    INSERT INTO tool_call_logs (agent_decision_id, tool_name, input_params, output_summary, duration_ms, success)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    agentDecisionId ?? null,
    toolName,
    JSON.stringify(inputParams).slice(0, 1000),
    JSON.stringify(outputSummary).slice(0, 500),
    durationMs,
    success ? 1 : 0,
  );
}

/** Get recent tool call logs for the dashboard */
export function getToolCallLogs(limit = 50) {
  return db.prepare('SELECT * FROM tool_call_logs ORDER BY id DESC LIMIT ?').all(limit);
}

// ============================================================
// Helpers
// ============================================================

function tokenize(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase();
  const terms = normalized.split(/[^a-z0-9一-龥]+/).filter((t) => t.length >= 2);
  const chineseText = normalized.replace(/[^一-龥]/g, '');
  const bigrams = Array.from({ length: Math.max(chineseText.length - 1, 0) }, (_, i) => chineseText.slice(i, i + 2));
  return Array.from(new Set([...terms, ...bigrams]));
}
