import type { GroupSettings, RuleTemplate } from './types.ts';

export interface TemplateDefinition {
  name: RuleTemplate;
  label: string;
  description: string;
  defaults: Partial<
    Pick<
      GroupSettings,
      | 'strictness'
      | 'blockedKeywords'
      | 'blockedDomains'
      | 'softAdPhrases'
      | 'qaAutoReplyEnabled'
      | 'autoDeleteEnabled'
      | 'unknownAnswerMode'
    >
  >;
}

export const generalTemplate: TemplateDefinition = {
  name: 'general',
  label: '通用群管',
  description: '适用于技术社区、兴趣小组等通用群聊场景，检测广告、导流、诈骗信息。',
  defaults: {
    strictness: 'normal',
    blockedKeywords: ['免费nitro', '助记词', '验证码', '返利', '空投', '代充', '卖号', '低价会员'],
    softAdPhrases: ['私聊', '看我主页', '有渠道', '想进的看', '加客服', '进频道'],
    blockedDomains: [],
    qaAutoReplyEnabled: true,
    autoDeleteEnabled: false,
    unknownAnswerMode: 'say_unknown',
  },
};

export const web3Template: TemplateDefinition = {
  name: 'web3',
  label: 'Web3 社群',
  description:
    '适用于 Web3/NFT/DeFi 项目社群，增强钱包地址、合约地址、空投诈骗、Rug pull 等检测。',
  defaults: {
    strictness: 'strict',
    blockedKeywords: [
      '免费nitro',
      '助记词',
      '私钥',
      'seed phrase',
      '验证码',
      '返利',
      '空投',
      '代充',
      '卖号',
      '低价会员',
      'presale',
      '预售',
      '白名单',
      'ido',
      '公募',
      '保证收益',
      '躺赚',
      '千倍',
    ],
    blockedDomains: [],
    softAdPhrases: [
      '私聊',
      '看我主页',
      '有渠道',
      '想进的看',
      '加客服',
      '进频道',
      'dm me',
      '连接钱包',
      '签名授权',
    ],
    qaAutoReplyEnabled: true,
    autoDeleteEnabled: true,
    unknownAnswerMode: 'admin_review',
  },
};

const templates: Record<RuleTemplate, TemplateDefinition> = {
  general: generalTemplate,
  web3: web3Template,
};

export function getTemplate(name: RuleTemplate): TemplateDefinition {
  return templates[name] ?? templates.general;
}

export function applyTemplate(template: RuleTemplate, settings: GroupSettings): GroupSettings {
  const definition = getTemplate(template);
  return {
    ...settings,
    template,
    ...definition.defaults,
  };
}

export function createFromTemplate(
  template: RuleTemplate,
  chatId: string,
  title: string,
): GroupSettings {
  const definition = getTemplate(template);
  const base: GroupSettings = {
    chatId,
    title,
    platform: 'telegram',
    template,
    reviewGroupChatId: '',
    qaChannelIds: [],
    officialUserIds: [],
    adminUserIds: [],
    whitelistUserIds: [],
    whitelistDomains: [],
    blockedDomains: [],
    blockedKeywords: [],
    softAdPhrases: [],
    allowedPromotionChannelIds: [],
    autoDeleteEnabled: false,
    highTrafficMessagesPerMinute: 80,
    llmMinuteLimit: template === 'web3' ? 30 : 20,
    llmHourLimit: template === 'web3' ? 600 : 400,
    llmDayLimit: template === 'web3' ? 3000 : 2000,
    strictness: 'normal',
    qaAutoReplyEnabled: true,
    unknownAnswerMode: 'say_unknown',
  };
  return applyTemplate(template, base);
}

export function listTemplates(): Array<{ name: RuleTemplate; label: string; description: string }> {
  return Object.values(templates).map((t) => ({
    name: t.name,
    label: t.label,
    description: t.description,
  }));
}
