import OpenAI from 'openai';
import { getConfig } from './db.ts';
import type { AdClassification, GroupSettings, KnowledgeEntryDraft, MessageInput, QaAnswer } from './types.ts';

const provider = process.env.LLM_PROVIDER || (process.env.DEEPSEEK_API_KEY ? 'deepseek' : 'openai');
const model = provider === 'deepseek' ? process.env.DEEPSEEK_MODEL || 'deepseek-chat' : process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const apiKey = provider === 'deepseek' ? process.env.DEEPSEEK_API_KEY : process.env.OPENAI_API_KEY;
const baseURL = provider === 'deepseek' ? process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com' : undefined;
export const client = apiKey ? new OpenAI({ apiKey, baseURL }) : null;

function parseJson<T>(text: string, fallback: T): T {
  try {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    const json = start >= 0 && end >= start ? text.slice(start, end + 1) : text;
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
}

export function getModelName() {
  return client ? `${provider}:${model}` : 'local-fallback';
}

export async function classifyAdWithLlm(
  input: MessageInput,
  settings: GroupSettings,
  ruleReasons: string[],
): Promise<AdClassification> {
  const fallback = fallbackAdClassification(input.text, ruleReasons);
  if (!client) return fallback;

  const response = await client.chat.completions.create({
    model,
    temperature: 0.1,
    messages: [
      {
        role: 'system',
        content:
          '你是群聊规则执行 agent。只根据群规则判断普通成员消息是否属于广告、拉群、交易、诈骗或私聊导流。必须输出 JSON。',
      },
      {
        role: 'user',
        content: JSON.stringify({
          group_rule:
            '普通成员禁止发布外部群、商品、服务、私聊导流、投资收益、招聘推广、空投诈骗、项目软广。官方账号和白名单除外。',
          strictness: settings.strictness,
          rule_reasons: ruleReasons,
          message: input.text,
          required_json_shape: {
            isAd: 'boolean',
            category: 'string',
            confidence: '0-1 number',
            reason: 'short Chinese reason',
            suggestedAction: 'allow|log|review|delete|mute',
          },
        }),
      },
    ],
    response_format: { type: 'json_object' },
  });

  return parseJson(response.choices[0]?.message.content ?? '', fallback);
}

export async function answerWithKnowledge(question: string, entries: Array<{ id: number; question: string; answer: string }>) {
  const bestSources = entries.slice(0, 4);
  const fallback: QaAnswer =
    bestSources.length === 0
      ? {
          canAnswer: false,
          answer: '资料里没有明确说明。',
          sources: [],
          needsAdminInput: true,
        }
      : {
          canAnswer: true,
          answer: bestSources[0].answer,
          sources: [`知识库 #${bestSources[0].id}`],
          needsAdminInput: false,
        };

  if (!client || bestSources.length === 0) return fallback;

  const response = await client.chat.completions.create({
    model,
    temperature: 0.1,
    messages: [
      {
        role: 'system',
        content:
          '你是项目群的知识库问答助手。只能基于给定知识库回答。没有明确依据就说资料里没有明确说明。输出 JSON。',
      },
      {
        role: 'user',
        content: JSON.stringify({
          question,
          knowledge: bestSources,
          required_json_shape: {
            canAnswer: 'boolean',
            answer: 'short Chinese answer',
            sources: 'string[]',
            needsAdminInput: 'boolean',
          },
        }),
      },
    ],
    response_format: { type: 'json_object' },
  });

  return parseJson(response.choices[0]?.message.content ?? '', fallback);
}

/**
 * Lightweight conversational reply — no knowledge base required.
 * Used when someone @mentions the bot with chitchat/greetings/complaints.
 */
export async function conversationalReply(
  chatId: string,
  message: string,
  history?: string,
): Promise<string> {
  // Detect escalation: check configurable keywords
  const escalateKw = getConfig(chatId, 'escalationKeywords');
  const isEscalation = escalateKw
    ? new RegExp(escalateKw.split(',').map((k) => k.trim()).filter(Boolean).join('|'), 'i').test(message)
    : false;

  // Fallback: no LLM needed for simple greetings
  if (!client) {
    if (isEscalation) return getConfig(chatId, 'complaintTemplate');
    if (/(你好|嗨|hi|hello|hey|在吗|在不在)/i.test(message)) return getConfig(chatId, 'greetingTemplate');
    if (/(谢谢|感谢|thanks|thx)/i.test(message)) return '不客气！有需要随时找我。';
    return getConfig(chatId, 'unknownTemplate');
  }

  const persona = getConfig(chatId, 'replyPersona');
  const historyContext = history ? `\n\n最近的对话记录：\n${history}` : '';
  const escalationNote = isEscalation
    ? `\n重要：用户的消息触发了投诉/升级关键词。请使用安抚语气，真诚道歉，不要讲道理。参考模板：${getConfig(chatId, 'complaintTemplate')}`
    : '';

  const response = await client.chat.completions.create({
    model,
    temperature: 0.7,
    messages: [
      {
        role: 'system',
        content: `${persona}\n\n回复控制在 1-3 句话。不要客服腔，不要暴露你是AI。${escalationNote}${historyContext}`,
      },
      { role: 'user', content: message },
    ],
    max_tokens: 200,
  });

  return response.choices[0]?.message?.content?.trim() ?? getConfig(chatId, 'greetingTemplate');
}

export async function draftKnowledgeEntries(content: string): Promise<KnowledgeEntryDraft[]> {
  const fallback = fallbackKnowledgeDraft(content);
  if (!client) return fallback;

  const response = await client.chat.completions.create({
    model,
    temperature: 0.1,
    messages: [
      {
        role: 'system',
        content:
          '你负责把项目资料整理成可审核的知识库问答。只提取资料中明确存在的信息，不补充猜测。输出 JSON。',
      },
      {
        role: 'user',
        content: JSON.stringify({
          content: content.slice(0, 24000),
          required_json_shape: {
            entries: [
              {
                question: 'string',
                answer: 'string',
                tags: 'string[]',
              },
            ],
          },
        }),
      },
    ],
    response_format: { type: 'json_object' },
  });

  const parsed = parseJson<{ entries: KnowledgeEntryDraft[] }>(response.choices[0]?.message.content ?? '', {
    entries: fallback,
  });
  return parsed.entries?.length ? parsed.entries : fallback;
}

function fallbackAdClassification(text: string, ruleReasons: string[]): AdClassification {
  const lower = text.toLowerCase();
  const privateLead = /(私聊|私信|dm|pm|加我|客服|主页|渠道)/i.test(lower);
  const commerce = /(低价|代充|代练|返利|空投|赚钱|投资|优惠|卖号|买号)/i.test(lower);
  const invite = /(t\.me|discord\.gg|交流群|频道|进群)/i.test(lower);
  const isAd = privateLead || commerce || invite || ruleReasons.length > 0;
  return {
    isAd,
    category: invite ? '拉群导流' : commerce ? '交易推广' : privateLead ? '私聊导流' : '疑似广告',
    confidence: isAd ? 0.72 : 0.2,
    reason: isAd ? `命中疑似广告信号：${ruleReasons.join('、') || '导流或交易话术'}` : '未发现明确广告意图',
    suggestedAction: isAd ? 'review' : 'allow',
  };
}

function fallbackKnowledgeDraft(content: string): KnowledgeEntryDraft[] {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length >= 8)
    .slice(0, 12);

  if (!lines.length) {
    return [
      {
        question: '这份资料说明了什么？',
        answer: content.slice(0, 400) || '资料内容为空，无法整理。',
        tags: ['资料'],
      },
    ];
  }

  return lines.map((line, index) => ({
    question: `资料要点 ${index + 1} 是什么？`,
    answer: line,
    tags: ['资料要点'],
  }));
}
