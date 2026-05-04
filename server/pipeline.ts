/**
 * Message Processing Pipeline
 *
 * Simplified architecture:
 *   1. Rules engine (deterministic) → immediate decisions
 *   2. Gray area → delegate to OpenClaw Agent (or LLM fallback)
 *   3. Record everything
 *
 * Strategy lives in .openclaw/skills/customer-service/SKILL.md
 * Tools live in server/tools.ts
 * OpenClaw Gateway handles: intent, escalation, session, multi-turn conversation
 */

import { db, getSettings } from './db.ts';
import { answerWithKnowledge, classifyAdWithLlm, conversationalReply, getModelName } from './llm.ts';
import { getApprovedKnowledge } from './knowledge.ts';
import { hashUserId, normalizeText, routeMessage } from './rules.ts';
import { callOpenClaw } from './agent/openclaw-client.ts';
import type { AdClassification, MessageContext, MessageInput, QaAnswer, RoutingResult } from './types.ts';

export interface ProcessedMessage {
  messageRowId: number;
  routing: RoutingResult;
  classification?: AdClassification;
  answer?: QaAnswer;
  reviewItemId?: number;
  agentUsed: boolean;
  agentSource?: 'openclaw' | 'llm' | 'heuristic' | 'none';
  agentReasoning?: string;
}

export async function processMessage(input: MessageInput): Promise<ProcessedMessage> {
  const settings = getSettings(input.chatId, input.chatTitle ?? input.chatId);
  const context = getContext(input.chatId, input.userId, settings.highTrafficMessagesPerMinute);
  const routing = routeMessage(input, settings, context);
  const userIdHash = hashUserId(input.userId);

  let classification: AdClassification | undefined;
  let answer: QaAnswer | undefined;
  let llmUsed = 0;
  let agentUsed = false;
  let agentSource: ProcessedMessage['agentSource'] = 'none';
  let agentReasoning: string | undefined;

  const hasLlmBudget = withinLlmBudget(
    input.chatId,
    settings.llmMinuteLimit,
    settings.llmHourLimit,
    settings.llmDayLimit,
  );

  // --- Gray area → Agent ---
  if (routing.decision === 'llm_ad_check' && hasLlmBudget) {
    // Tier 1: OpenClaw Gateway
    const openClawResult = await callOpenClaw(input, settings, userIdHash, routing.reasons);
    if (openClawResult) {
      agentUsed = true;
      agentSource = 'openclaw';
      agentReasoning = openClawResult.reasoning;
      llmUsed = 1;
      recordLlmUsage(input.chatId, 'openclaw_agent');

      if (openClawResult.decision === 'review_ad') {
        classification = {
          isAd: true,
          category: openClawResult.category ?? 'Agent判定',
          confidence: openClawResult.confidence,
          reason: openClawResult.reasoning,
          suggestedAction: openClawResult.suggestedAction,
        };
      } else if (openClawResult.decision === 'qa_answer') {
        const knowledge = getApprovedKnowledge(input.text);
        answer = await answerWithKnowledge(input.text, knowledge);
      } else {
        classification = {
          isAd: false,
          category: '正常',
          confidence: openClawResult.confidence,
          reason: openClawResult.reasoning,
          suggestedAction: 'allow',
        };
      }
    } else {
      // Tier 2: Direct LLM fallback
      classification = await classifyAdWithLlm(input, settings, routing.reasons);
      agentUsed = true;
      agentSource = 'llm';
      agentReasoning = classification.reason;
      llmUsed = 1;
      recordLlmUsage(input.chatId, 'llm_classification');
    }
  }

  // Budget exhausted
  if (routing.decision === 'llm_ad_check' && !hasLlmBudget) {
    agentUsed = true;
    agentSource = 'heuristic';
    agentReasoning = 'LLM 额度已满，灰区内容进入审核';
  }

  // --- QA ---
  if (routing.decision === 'qa_answer' && routing.shouldAnswer && hasLlmBudget) {
    const history = buildConversationContext(input.chatId, userIdHash);
    const isQuestion = /[?？]/.test(input.text) || /(吗|怎么|如何|什么|哪里|什么时候|为什么|能不能|是否)/.test(input.text);
    const isMentionOnly = input.mentionedBot && !isQuestion;

    if (isMentionOnly) {
      // @mention chitchat → conversational reply, no knowledge base needed
      const reply = await conversationalReply(input.chatId, input.text, history ?? undefined);
      answer = {
        canAnswer: true,
        answer: reply,
        sources: [],
        needsAdminInput: false,
      };
      llmUsed = 1;
      recordLlmUsage(input.chatId, 'conversation');
    } else {
      // Real question → knowledge base search + answer
      const contextualQuery = history
        ? `[对话历史]\n${history}\n\n[当前问题]\n${input.text}`
        : input.text;

      const knowledge = getApprovedKnowledge(contextualQuery);
      answer = await answerWithKnowledge(contextualQuery, knowledge);
      llmUsed = 1;
      recordLlmUsage(input.chatId, 'qa');
    }
  } else if (routing.decision === 'qa_answer' && routing.shouldAnswer && !hasLlmBudget) {
    answer = {
      canAnswer: false,
      answer: '当前 LLM 额度已达上限，请稍后再试。',
      sources: [],
      needsAdminInput: false,
    };
  }

  // --- Final route ---
  const finalRoute =
    classification?.isAd || (routing.decision === 'llm_ad_check' && !hasLlmBudget)
      ? 'review_ad'
      : routing.decision === 'qa_answer' && !hasLlmBudget
        ? 'qa_deferred'
        : routing.decision;

  const finalRisk =
    routing.decision === 'review_ad'
      ? routing.risk
      : classification?.isAd
        ? classification.confidence > 0.8
          ? 'high'
          : 'medium'
        : routing.risk;

  // --- Record ---
  const messageRow = db
    .prepare(
      `INSERT INTO messages (
        platform, chat_id, channel_id, message_id, user_id_hash, username,
        text_excerpt, normalized_text, risk, route, reasons_json, llm_used
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.platform,
      input.chatId,
      input.channelId ?? null,
      input.messageId,
      userIdHash,
      input.username ?? null,
      input.text.slice(0, 500),
      normalizeText(input.text).slice(0, 1000),
      finalRisk,
      finalRoute,
      JSON.stringify(routing.reasons),
      llmUsed,
    );

  const messageRowId = Number(messageRow.lastInsertRowid);
  let reviewItemId: number | undefined;

  if (finalRoute === 'review_ad') {
    const review = db
      .prepare(
        `INSERT INTO review_items (message_row_id, category, confidence, reason, suggested_action)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(
        messageRowId,
        classification?.category ?? '规则命中广告',
        classification?.confidence ?? (routing.risk === 'high' ? 0.9 : 0.65),
        classification?.reason ?? routing.reasons.join('、'),
        classification?.suggestedAction ?? 'review',
      );
    reviewItemId = Number(review.lastInsertRowid);
  }

  return {
    messageRowId,
    routing: { ...routing, decision: finalRoute, risk: finalRisk, shouldUseLlm: Boolean(llmUsed) },
    classification,
    answer,
    reviewItemId,
    agentUsed,
    agentSource,
    agentReasoning,
  };
}

/** Build conversation context for multi-turn QA. Returns null if no history. */
function buildConversationContext(chatId: string, userIdHash: string): string | null {
  const recent = db
    .prepare(
      `SELECT text_excerpt, route, created_at FROM messages
       WHERE chat_id = ? AND user_id_hash = ?
       ORDER BY id DESC LIMIT 6`,
    )
    .all(chatId, userIdHash) as Array<{ text_excerpt: string; route: string; created_at: string }>;

  if (recent.length < 2) return null;

  const lines = recent.reverse().map((m) => {
    const role = m.route === 'qa_answer' ? 'Bot' : '用户';
    return `${role}：${m.text_excerpt}`;
  });
  return lines.join('\n');
}

export function getContext(chatId: string, userId: string, highTrafficMessagesPerMinute: number): MessageContext {
  const userIdHash = hashUserId(userId);
  const recentMessages = db
    .prepare(
      `SELECT text_excerpt AS text, user_id_hash AS userIdHash, created_at AS createdAt
       FROM messages WHERE chat_id = ? AND user_id_hash = ?
       ORDER BY id DESC LIMIT 8`,
    )
    .all(chatId, userIdHash) as MessageContext['recentMessages'];

  const count = db
    .prepare("SELECT COUNT(*) AS count FROM messages WHERE chat_id = ? AND created_at >= datetime('now', '-1 minute')")
    .get(chatId) as { count: number };

  return { recentMessages, messagesInLastMinute: count.count, isHighTraffic: count.count >= highTrafficMessagesPerMinute };
}

function recordLlmUsage(chatId: string, usageType: string) {
  db.prepare('INSERT INTO llm_usage (chat_id, usage_type, model) VALUES (?, ?, ?)').run(chatId, usageType, getModelName());
}

function withinLlmBudget(chatId: string, minuteLimit: number, hourLimit: number, dayLimit: number) {
  const minute = db.prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE chat_id = ? AND created_at >= datetime('now', '-1 minute')").get(chatId) as { count: number };
  const hour = db.prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE chat_id = ? AND created_at >= datetime('now', '-1 hour')").get(chatId) as { count: number };
  const day = db.prepare("SELECT COUNT(*) AS count FROM llm_usage WHERE chat_id = ? AND created_at >= datetime('now', '-1 day')").get(chatId) as { count: number };
  return minute.count < minuteLimit && hour.count < hourLimit && day.count < dayLimit;
}
