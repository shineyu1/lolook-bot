import crypto from 'node:crypto';
import type { GroupSettings, MessageContext, MessageInput, RoutingResult } from './types.ts';

// --- Detector pattern ---
// Each detector examines the message and returns { flag, reasons }.
// The rule engine composes all detectors and produces the final routing decision.

type DetectorResult = { flag: boolean; reasons: string[] };

type Detector = (
  text: string,
  input: MessageInput,
  settings: GroupSettings,
  context: MessageContext,
) => DetectorResult;

// --- Regex banks ---

const urlPattern = /(https?:\/\/|www\.|t\.me\/|telegram\.me\/|discord\.gg\/|discord\.com\/invite\/)/i;
const emailPattern = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const phonePattern = /(?:\+?\d[\s-]?){7,}/;
const questionPattern = /(吗|怎么|如何|哪里|什么时候|多少|为什么|是否|能不能|有没有|what|how|when|where|why|\?|？)/i;

// --- General detectors ---

const contactDetector: Detector = (text) => {
  const reasons: string[] = [];
  if (emailPattern.test(text)) reasons.push('包含邮箱');
  if (phonePattern.test(text)) reasons.push('包含电话号码');
  return { flag: reasons.length > 0, reasons };
};

const inviteDetector: Detector = (text) => {
  const pattern = /(进群|群组|频道|交流群|discord|telegram|tg群|电报群|拉群|invite|server)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['包含拉群或频道导流信号'] : [] };
};

const commerceDetector: Detector = (text) => {
  const pattern = /(低价|折扣|优惠|代充|代练|卖号|买号|接单|兼职|赚钱|返利|空投|撸毛|币圈|投资|收益|稳赚|项目方|推广|代理|客服)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['包含交易或推广信号'] : [] };
};

const privateLeadDetector: Detector = (text) => {
  const pattern = /(私聊|私信|dm|pm|加我|联系我|看主页|看我主页|主页有|有渠道|懂的来|想要的来|需要的来|进频道|想进的看)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['包含私聊导流信号'] : [] };
};

const scamDetector: Detector = (text) => {
  const pattern = /(free\s*nitro|免费\s*nitro|钱包|助记词|验证码|领取|中奖|福利|airdrop|claim|verify|验证账户)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['包含诈骗高风险信号'] : [] };
};

const abuseDetector: Detector = (text) => {
  const pattern = /(退款|退钱|骗钱|骗子|投诉|举报|垃圾|傻逼|傻b|操你|操尼|超你|草你|妈的|他妈|尼玛|死项目|死平台|坑人|坑爹|太烂|太差)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['包含辱骂或投诉信号，建议人工关注'] : [] };
};

const blockedDomainDetector: Detector = (text, _input, settings) => {
  if (!settings.blockedDomains.length) return { flag: false, reasons: [] };
  const lower = text.toLowerCase();
  const matched = settings.blockedDomains.filter((d) => d && lower.includes(d.toLowerCase()));
  return matched.length > 0
    ? { flag: true, reasons: [`命中黑名单域名: ${matched.join(', ')}`] }
    : { flag: false, reasons: [] };
};

const blockedKeywordDetector: Detector = (text, _input, settings) => {
  if (!settings.blockedKeywords.length) return { flag: false, reasons: [] };
  const lower = text.toLowerCase();
  const matched = settings.blockedKeywords.filter((k) => k && lower.includes(k.toLowerCase()));
  return matched.length > 0
    ? { flag: true, reasons: [`命中黑名单关键词: ${matched.join(', ')}`] }
    : { flag: false, reasons: [] };
};

const softAdDetector: Detector = (text, _input, settings) => {
  if (!settings.softAdPhrases.length) return { flag: false, reasons: [] };
  const lower = text.toLowerCase();
  const matched = settings.softAdPhrases.filter((p) => p && lower.includes(p.toLowerCase()));
  return matched.length > 0
    ? { flag: true, reasons: [`命中软广话术: ${matched.join(', ')}`] }
    : { flag: false, reasons: [] };
};

const repeatDetector: Detector = (text, _input, _settings, context) => {
  const repeated = context.recentMessages.filter((m) => m.text === text).length >= 2;
  return repeated ? { flag: true, reasons: ['同一用户短时间重复发送'] } : { flag: false, reasons: [] };
};

const whitelistedDomainDetector: Detector = (text, _input, settings) => {
  if (!settings.whitelistDomains.length) return { flag: false, reasons: [] };
  const lower = text.toLowerCase();
  const matched = settings.whitelistDomains.some((d) => d && lower.includes(d.toLowerCase()));
  return matched ? { flag: true, reasons: ['命中白名单域名'] } : { flag: false, reasons: [] };
};

// --- Web3-specific detectors ---

const walletAddressDetector: Detector = (text) => {
  const ethAddress = /0x[a-fA-F0-9]{40}/;
  const solAddress = /[1-9A-HJ-NP-Za-km-z]{32,44}/;
  const tronAddress = /T[A-Za-z1-9]{33}/;
  const reasons: string[] = [];
  if (ethAddress.test(text)) reasons.push('包含以太坊地址');
  if (solAddress.test(text)) reasons.push('包含 Solana 地址');
  if (tronAddress.test(text)) reasons.push('包含波场地址');
  return { flag: reasons.length > 0, reasons };
};

const contractAddressDetector: Detector = (text) => {
  const caPattern = /(CA|ca|合约地址|contract.?address|代币地址|token.?address)\s*[：:]\s*\w+/i;
  const bareCA = /\b(0x[a-fA-F0-9]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})\b/;
  const flag = caPattern.test(text) || bareCA.test(text);
  return { flag, reasons: flag ? ['包含合约地址/代币地址'] : [] };
};

const tokenTickerDetector: Detector = (text) => {
  const pattern = /\$[A-Z]{2,8}\b|\b(?:presale|预售|ido|fair\s*launch|公募|白名单|mint|launchpad|pump\.fun|raydium|uniswap|pancakeswap)\b/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['包含代币/项目发行相关信号'] : [] };
};

const airdropScamDetector: Detector = (text) => {
  const pattern = /(airdrop|空投).{0,10}(claim|领取|链接|connect|wallet|钱包|签名|sign|授权|approve|verify|验证)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['疑似空投钓鱼话术（链接+钱包操作）'] : [] };
};

const rugPullDetector: Detector = (text) => {
  const pattern = /(千倍|百倍|万倍|moonshot|to\s*the\s*moon|不要错过|最后.?机会|即将.?上线|早期.?阶段|种子轮|基石轮|私募|保证.?收益|稳赚|躺赚)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['包含 Rug pull / 拉盘 典型话术'] : [] };
};

const seedPhraseDetector: Detector = (text) => {
  const pattern = /(助记词|私钥|private.?key|seed.?phrase|恢复.?短语|mnemonic|找回|恢复钱包)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['疑似索要助记词/私钥（极高风险）'] : [] };
};

const nftScamDetector: Detector = (text) => {
  const pattern = /(NFT|nft).{0,8}(免费|mint|铸造|白名单|wl|og|freemint|盲盒|空投)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['疑似 NFT 钓鱼/免费 mint 骗局'] : [] };
};

const gasFeeScamDetector: Detector = (text) => {
  const pattern = /(gas|燃料|手续费).{0,6}(不够|不足|代付|帮忙|帮我|替我)/i;
  const flag = pattern.test(text);
  return { flag, reasons: flag ? ['疑似 gas 费代付骗局'] : [] };
};

// --- Detector registry ---

type DetectorGroup = 'critical' | 'web3' | 'general' | 'soft';

const detectorRegistry: Array<{ name: string; group: DetectorGroup; fn: Detector }> = [
  // Critical — always fire, highest priority
  { name: 'blockedKeyword', group: 'critical', fn: blockedKeywordDetector },
  { name: 'blockedDomain', group: 'critical', fn: blockedDomainDetector },
  { name: 'seedPhrase', group: 'critical', fn: seedPhraseDetector },
  { name: 'scam', group: 'critical', fn: scamDetector },
  { name: 'abuse', group: 'critical', fn: abuseDetector },

  // Web3 — only fire when template includes web3
  { name: 'walletAddress', group: 'web3', fn: walletAddressDetector },
  { name: 'contractAddress', group: 'web3', fn: contractAddressDetector },
  { name: 'tokenTicker', group: 'web3', fn: tokenTickerDetector },
  { name: 'airdropScam', group: 'web3', fn: airdropScamDetector },
  { name: 'rugPull', group: 'web3', fn: rugPullDetector },
  { name: 'nftScam', group: 'web3', fn: nftScamDetector },
  { name: 'gasFeeScam', group: 'web3', fn: gasFeeScamDetector },

  // General ad detection — always fire
  { name: 'contact', group: 'general', fn: contactDetector },
  { name: 'invite', group: 'general', fn: inviteDetector },
  { name: 'commerce', group: 'general', fn: commerceDetector },
  { name: 'privateLead', group: 'general', fn: privateLeadDetector },
  { name: 'repeat', group: 'general', fn: repeatDetector },

  // Soft signals — only fire at strict or normal
  { name: 'softAd', group: 'soft', fn: softAdDetector },
];

// --- Helpers ---

export function hashUserId(userId: string) {
  return crypto.createHash('sha256').update(userId).digest('hex').slice(0, 16);
}

export function normalizeText(text: string) {
  return text
    .normalize('NFKC')
    .replace(/[​-‍﻿]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function isPrivileged(input: MessageInput, settings: GroupSettings) {
  const userId = input.userId;
  return (
    input.isAdmin ||
    input.isOfficial ||
    settings.officialUserIds.includes(userId) ||
    settings.adminUserIds.includes(userId) ||
    settings.whitelistUserIds.includes(userId)
  );
}

function isShortLowSignal(text: string) {
  const clean = text.trim();
  // Short messages that look like abuse/complaint should NOT be ignored
  const hasStrongSignal = /(退款|投诉|举报|垃圾|傻逼|操|草|妈的|死|骗|坑|烂|cnm|fuck)/i.test(clean);
  return clean.length <= 8 && !urlPattern.test(clean) && !questionPattern.test(clean) && !hasStrongSignal;
}

function isQaChannel(input: MessageInput, settings: GroupSettings) {
  return Boolean(input.channelId && settings.qaChannelIds.includes(input.channelId));
}

function isPromotionChannel(input: MessageInput, settings: GroupSettings) {
  return Boolean(input.channelId && settings.allowedPromotionChannelIds.includes(input.channelId));
}

function activeGroups(strictness: GroupSettings['strictness'], template: string): DetectorGroup[] {
  if (strictness === 'quiet') return ['critical', 'general'];
  if (strictness === 'strict') return ['critical', 'web3', 'general', 'soft'];
  // normal
  const groups: DetectorGroup[] = ['critical', 'general'];
  if (template === 'web3') groups.push('web3');
  return groups;
}

function shouldFire(settings: GroupSettings, group: DetectorGroup): boolean {
  const allowed = activeGroups(settings.strictness, settings.template);
  return allowed.includes(group);
}

// --- Main router ---

export function routeMessage(
  input: MessageInput,
  settings: GroupSettings,
  context: MessageContext,
): RoutingResult {
  const text = normalizeText(input.text);

  if (!text) {
    return {
      decision: 'ignore',
      risk: 'none',
      reasons: ['空消息或不可读消息'],
      shouldUseLlm: false,
      shouldAnswer: false,
    };
  }

  if (isPrivileged(input, settings)) {
    return {
      decision: 'allow',
      risk: 'none',
      reasons: ['官方或白名单身份'],
      shouldUseLlm: false,
      shouldAnswer: false,
    };
  }

  if (isShortLowSignal(text)) {
    return {
      decision: 'allow',
      risk: 'none',
      reasons: ['短闲聊消息'],
      shouldUseLlm: false,
      shouldAnswer: false,
    };
  }

  // Run all enabled detectors
  const hits: string[] = [];
  for (const { name, group, fn } of detectorRegistry) {
    if (!shouldFire(settings, group)) continue;
    const result = fn(text, input, settings, context);
    if (result.flag) hits.push(...result.reasons);
  }

  const hasUrl = urlPattern.test(text);
  if (hasUrl && !hits.includes('包含链接')) hits.push('包含链接');

  // Critical hits → immediate review
  const criticalHits = hits.filter((r) =>
    ['黑名单', '助记词', '私钥', '诈骗', '辱骂', '投诉'].some((kw) => r.includes(kw)),
  );
  if (criticalHits.length > 0) {
    return {
      decision: 'review_ad',
      risk: 'high',
      reasons: hits,
      shouldUseLlm: false,
      shouldAnswer: false,
    };
  }

  // Promotion channel allowlist
  if (isPromotionChannel(input, settings) && hits.length === 0) {
    return {
      decision: questionPattern.test(text) ? 'qa_answer' : 'allow',
      risk: 'low',
      reasons: ['当前频道允许推广内容'],
      shouldUseLlm: questionPattern.test(text),
      shouldAnswer: questionPattern.test(text),
    };
  }

  // Whitelisted domain with no commerce/private/scam signals
  if (whitelistedDomainDetector(text, input, settings).flag) {
    const hasBadSignal = commerceDetector(text, input, settings, context).flag ||
      privateLeadDetector(text, input, settings, context).flag ||
      scamDetector(text, input, settings, context).flag;
    if (!hasBadSignal) {
      return {
        decision: questionPattern.test(text) ? 'qa_answer' : 'allow',
        risk: 'low',
        reasons: ['命中白名单域名'],
        shouldUseLlm: questionPattern.test(text),
        shouldAnswer: questionPattern.test(text),
      };
    }
  }

  // Hits from critical/general/web3 detectors → review or LLM check
  if (hits.length > 0) {
    const hasHighRisk =
      settings.strictness === 'strict'
        ? hits.length >= 2
        : hits.length >= 3;

    if (hasHighRisk) {
      return {
        decision: 'review_ad',
        risk: 'high',
        reasons: hits,
        shouldUseLlm: false,
        shouldAnswer: false,
      };
    }

    return {
      decision: context.isHighTraffic ? 'review_ad' : 'llm_ad_check',
      risk: 'medium',
      reasons: hits,
      shouldUseLlm: !context.isHighTraffic,
      shouldAnswer: false,
    };
  }

  // Question routing
  const isQuestion = questionPattern.test(text);
  const wantsBot = Boolean(input.mentionedBot || text.startsWith('/ask') || text.startsWith('/qa'));
  const canAutoAnswer = settings.qaAutoReplyEnabled && isQaChannel(input, settings) && !context.isHighTraffic;

  if (isQuestion && isQaChannel(input, settings) && context.isHighTraffic && !wantsBot) {
    return {
      decision: 'qa_deferred',
      risk: 'none',
      reasons: ['高峰期暂停问答频道自动回答'],
      shouldUseLlm: false,
      shouldAnswer: false,
    };
  }

  if (isQuestion && (wantsBot || canAutoAnswer)) {
    return {
      decision: 'qa_answer',
      risk: 'none',
      reasons: [wantsBot ? '用户主动触发问答' : '问答频道内的明确问题'],
      shouldUseLlm: true,
      shouldAnswer: true,
    };
  }

  // Bot mentioned but not a question → respond with greeting
  if (wantsBot) {
    return {
      decision: 'qa_answer',
      risk: 'none',
      reasons: ['用户 @ 了机器人'],
      shouldUseLlm: true,
      shouldAnswer: true,
    };
  }

  return {
    decision: 'allow',
    risk: 'none',
    reasons: ['未命中广告或问答触发条件'],
    shouldUseLlm: false,
    shouldAnswer: false,
  };
}
