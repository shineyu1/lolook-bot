export type Platform = 'telegram' | 'discord';

export type ReviewStatus = 'open' | 'approved_ad' | 'false_positive' | 'ignored';

export type RouteDecision =
  | 'allow'
  | 'review_ad'
  | 'llm_ad_check'
  | 'qa_answer'
  | 'qa_deferred'
  | 'ignore';

export type RiskLevel = 'none' | 'low' | 'medium' | 'high';

export type SuggestedAction = 'allow' | 'log' | 'review' | 'delete' | 'mute';

export type RuleTemplate = 'general' | 'web3';

export interface GroupSettings {
  chatId: string;
  title: string;
  platform: Platform;
  template: RuleTemplate;
  reviewGroupChatId: string;
  qaChannelIds: string[];
  officialUserIds: string[];
  adminUserIds: string[];
  whitelistUserIds: string[];
  whitelistDomains: string[];
  blockedDomains: string[];
  blockedKeywords: string[];
  softAdPhrases: string[];
  allowedPromotionChannelIds: string[];
  autoDeleteEnabled: boolean;
  highTrafficMessagesPerMinute: number;
  llmMinuteLimit: number;
  llmHourLimit: number;
  llmDayLimit: number;
  strictness: 'quiet' | 'normal' | 'strict';
  qaAutoReplyEnabled: boolean;
  unknownAnswerMode: 'say_unknown' | 'admin_review';
}

export interface MessageInput {
  platform: Platform;
  chatId: string;
  chatTitle?: string;
  channelId?: string;
  messageId: string;
  userId: string;
  username?: string;
  text: string;
  timestamp?: number;
  isAdmin?: boolean;
  isOfficial?: boolean;
  mentionedBot?: boolean;
}

export interface MessageContext {
  recentMessages: Array<{
    text: string;
    userIdHash: string;
    createdAt: string;
  }>;
  messagesInLastMinute: number;
  isHighTraffic: boolean;
}

export interface RoutingResult {
  decision: RouteDecision;
  risk: RiskLevel;
  reasons: string[];
  shouldUseLlm: boolean;
  shouldAnswer: boolean;
}

export interface AdClassification {
  isAd: boolean;
  category: string;
  confidence: number;
  reason: string;
  suggestedAction: SuggestedAction;
}

export interface QaAnswer {
  canAnswer: boolean;
  answer: string;
  sources: string[];
  needsAdminInput: boolean;
}

export interface KnowledgeEntryDraft {
  question: string;
  answer: string;
  tags: string[];
}

export interface AgentDecisionLog {
  messageRowId: number;
  toolsCalled: string[];
  reasoningSteps: string[];
  decision: string;
  confidence: number;
  latencyMs: number;
}

// API returns daily_stats rows with snake_case column names from SQLite
export interface DailyStat {
  chat_id: string;
  date: string;
  total_messages: number;
  blocked_count: number;
  reviewed_count: number;
  approved_ad_count: number;
  false_positive_count: number;
  llm_calls: number;
  knowledge_added: number;
}

// --- Customer Service Types ---

export type Intent = 'pre_sale' | 'post_sale' | 'technical' | 'complaint' | 'chitchat';

export interface IntentResult {
  intent: Intent;
  confidence: number;
  subCategory?: string;
}

export type SessionStatus = 'active' | 'closed' | 'escalated';

export interface ServiceSession {
  id: number;
  chatId: string;
  userIdHash: string;
  username?: string;
  status: SessionStatus;
  intent?: Intent;
  messageCount: number;
  createdAt: string;
  closedAt?: string;
}

export type TicketStatus = 'open' | 'in_progress' | 'resolved' | 'closed';

export interface ServiceTicket {
  id: number;
  sessionId: number;
  chatId: string;
  userIdHash: string;
  username?: string;
  question: string;
  intent: Intent;
  status: TicketStatus;
  assignedTo?: string;
  resolution?: string;
  createdAt: string;
  resolvedAt?: string;
}

export type SatisfactionRating = 'helpful' | 'not_helpful';

export interface SatisfactionFeedback {
  id: number;
  messageRowId: number;
  sessionId: number;
  rating: SatisfactionRating;
  note?: string;
  createdAt: string;
}

export interface EscalationDecision {
  shouldEscalate: boolean;
  reason: string;
  createTicket: boolean;
  notifyAdmin: boolean;
}

export interface ServiceMetrics {
  totalSessions: number;
  activeSessions: number;
  openTickets: number;
  resolvedToday: number;
  avgResolutionMinutes: number;
  satisfactionRate: number;
  intentDistribution: Record<Intent, number>;
  topUnansweredQuestions: Array<{ question: string; count: number }>;
}
