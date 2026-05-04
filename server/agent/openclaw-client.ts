/**
 * OpenClaw Gateway Client
 *
 * Calls the OpenClaw local gateway (localhost:18789) for agent decisions.
 * Falls back gracefully when the gateway is unavailable:
 *   - If OpenClaw is running: uses /v1/chat/completions with skill-augmented system prompt
 *   - If OpenClaw is down: returns null, caller falls back to direct LLM
 *
 * Strategy rationale:
 *   OpenClaw provides skill-based reasoning with tool orchestration.
 *   When unavailable, the direct LLM path ensures the bot continues operating.
 *   The dashboard tracks which path was used via the 'agentUsed' flag.
 */

import { getModelName } from '../llm.ts';
import type { GroupSettings, MessageInput } from '../types.ts';

const OPENCLAW_BASE = process.env.OPENCLAW_BASE_URL ?? 'http://127.0.0.1:18789';
const OPENCLAW_TOKEN = process.env.OPENCLAW_TOKEN ?? '';

type OpenClawMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type OpenClawDecision = {
  decision: 'review_ad' | 'allow' | 'qa_answer' | 'ignore';
  risk: 'none' | 'low' | 'medium' | 'high';
  confidence: number;
  reasoning: string;
  suggestedAction: 'allow' | 'log' | 'review' | 'delete' | 'mute';
  category?: string;
  toolsUsed?: string[];
  skillName?: string;
};

/**
 * Check if OpenClaw gateway is reachable.
 */
async function isGatewayAvailable(): Promise<boolean> {
  try {
    const response = await fetch(`${OPENCLAW_BASE}/health`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * Build a system prompt that activates the ad-classifier skill.
 */
function buildSkillPrompt(settings: GroupSettings, ruleHits: string[]): string {
  const template = settings.template === 'web3'
    ? 'Web3 社群模式：需额外关注钱包地址、合约地址、空投诈骗、Rug pull、NFT 钓鱼、助记词/私钥索要。'
    : '通用模式：关注广告、拉群导流、交易推广、私聊导流、诈骗信息。';

  return `你是群聊安全 Agent。使用以下策略进行判断：

## 模板配置
${template}

## 当前规则命中
${ruleHits.length ? ruleHits.join('、') : '无规则命中'}

## 严格程度: ${settings.strictness}

## 可用工具
1. searchKnowledge - 搜索知识库
2. getUserHistory - 查用户历史消息
3. searchSimilarCases - 查相似审核案例
4. checkTraffic - 查当前流量状态
5. suggestRule - 建议新增检测规则

## 决策流程
1. 先调用 getUserHistory 和 searchSimilarCases 收集信息
2. 综合规则命中 + 用户历史 + 相似案例做出判断
3. 输出 JSON: { decision, risk, confidence, reasoning, suggestedAction, category }

## 决策标准
- review_ad: 认定为广告/诈骗/导流，需管理员审核
- allow: 正常消息，放行
- qa_answer: 用户提问，需知识库回答
- ignore: 无意义内容

请先收集信息，再做出判断。最多调用 3 个工具。`;
}

/**
 * Send a message to OpenClaw gateway and get the agent's decision.
 * Returns null if the gateway is unavailable (caller should fall back).
 */
export async function callOpenClaw(
  input: MessageInput,
  settings: GroupSettings,
  userIdHash: string,
  ruleHits: string[],
): Promise<OpenClawDecision | null> {
  if (!(await isGatewayAvailable())) {
    return null;
  }

  const systemPrompt = buildSkillPrompt(settings, ruleHits);

  const messages: OpenClawMessage[] = [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: JSON.stringify({
        message: input.text,
        username: input.username ?? 'unknown',
        chat_id: input.chatId,
        user_id_hash: userIdHash,
        channel_id: input.channelId ?? 'general',
        platform: input.platform,
        mentioned_bot: input.mentionedBot ?? false,
      }),
    },
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (OPENCLAW_TOKEN) {
    headers['Authorization'] = `Bearer ${OPENCLAW_TOKEN}`;
  }

  const startTime = Date.now();

  try {
    const response = await fetch(`${OPENCLAW_BASE}/v1/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: getModelName().split(':')[1] || 'gpt-4.1-mini',
        messages,
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) return null;

    const data = (await response.json()) as {
      choices?: Array<{ message?: { content: string } }>;
      usage?: { total_tokens: number };
    };

    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;

    const parsed = parseDecisionJson(content, ruleHits);
    parsed.latencyMs = Date.now() - startTime;
    parsed.skillName = 'ad-classifier';

    return parsed;
  } catch {
    return null;
  }
}

function parseDecisionJson(content: string, ruleHits: string[]): OpenClawDecision {
  try {
    const start = content.indexOf('{');
    const end = content.lastIndexOf('}');
    const json = start >= 0 && end > start ? content.slice(start, end + 1) : content;
    const parsed = JSON.parse(json);
    return {
      decision: parsed.decision ?? (ruleHits.length > 0 ? 'review_ad' : 'allow'),
      risk: parsed.risk ?? (ruleHits.length >= 3 ? 'high' : 'medium'),
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0.65,
      reasoning: parsed.reasoning ?? parsed.reason ?? 'Agent 判断结果',
      suggestedAction: parsed.suggestedAction ?? parsed.suggested_action ?? 'review',
      category: parsed.category,
    };
  } catch {
    return {
      decision: ruleHits.length > 0 ? 'review_ad' : 'allow',
      risk: 'medium',
      confidence: 0.5,
      reasoning: 'Agent 返回解析失败，使用规则判断',
      suggestedAction: 'review',
    };
  }
}
