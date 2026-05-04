import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  db,
  getAllConfig,
  getDailyStats,
  getDashboardSummary,
  getServiceMetrics,
  getSettings,
  initDb,
  rowToSettings,
  setConfig,
  updateReviewStatus,
  updateSettings,
} from './db.ts';
import {
  approveKnowledgeEntry,
  autoOrganizeContent,
  extractTextFromUpload,
  fetchTwitterContent,
  fetchWebArticle,
  fetchWhitepaperFromUrl,
  rejectKnowledgeEntry,
  updateKnowledgeEntry,
} from './knowledge.ts';
import { processMessage } from './pipeline.ts';
import { startTelegramBot, getBotRef, setBotRef } from './telegram.ts';
import { listTemplates, createFromTemplate } from './templates.ts';
import { startScheduler, setBot } from './scheduler.ts';
import { getTickets, resolveTicketWithAnswer } from './tickets.ts';
import { getToolManifest, getToolCallLogs } from './tools.ts';
import type { GroupSettings, MessageInput } from './types.ts';

initDb();

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });
const port = Number(process.env.PORT ?? 8787);

app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Serve static frontend (built with vite)
app.use(express.static('dist'));
app.use(express.static('public'));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.get('/api/dashboard', (_req, res) => {
    const reviews = db
    .prepare(
      `
      SELECT r.id, r.category, r.confidence, r.reason, r.suggested_action AS suggestedAction,
        r.status, r.created_at AS createdAt, m.text_excerpt AS text, m.username,
        m.risk, m.route, m.reasons_json AS reasonsJson
      FROM review_items r
      JOIN messages m ON m.id = r.message_row_id
      ORDER BY r.id DESC
      LIMIT 50
    `,
    )
    .all();

  const knowledge = db
    .prepare(
      `
      SELECT id, source_id AS sourceId, question, answer, tags_json AS tagsJson, status, created_at AS createdAt
      FROM knowledge_entries
      ORDER BY id DESC
      LIMIT 80
    `,
    )
    .all();

  const settings = db.prepare('SELECT * FROM group_settings ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
  const experiences = db
    .prepare(
      `
      SELECT id, category, pattern, cues_json AS cuesJson, action, status, created_at AS createdAt
      FROM experience_patterns
      ORDER BY id DESC
      LIMIT 80
    `,
    )
    .all();

  res.json({
    summary: getDashboardSummary(),
    reviews,
    knowledge,
    experiences,
    settings: settings.map(rowToSettings),
  });
});

app.post('/api/messages/simulate', async (req, res, next) => {
  try {
    const input = messageInputSchema.parse(req.body);
    const result = await processMessage(input);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/reviews/:id/status', (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const body = z
      .object({
        status: z.enum(['open', 'approved_ad', 'false_positive', 'ignored']),
        note: z.string().optional(),
      })
      .parse(req.body);
    updateReviewStatus(id, body.status, body.note);

    if (body.status === 'approved_ad') {
      const row = db
        .prepare(
          `
          SELECT r.category, m.normalized_text, r.suggested_action
          FROM review_items r
          JOIN messages m ON m.id = r.message_row_id
          WHERE r.id = ?
        `,
        )
        .get(id) as { category: string; normalized_text: string; suggested_action: string } | undefined;

      if (row) {
        db.prepare(
          `
          INSERT INTO experience_patterns (category, pattern, cues_json, action, status)
          VALUES (?, ?, ?, ?, 'suggested')
        `,
        ).run(row.category, row.normalized_text.slice(0, 180), JSON.stringify(row.normalized_text.split(' ').slice(0, 12)), row.suggested_action);
      }
    }

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/knowledge/text', async (req, res, next) => {
  try {
    const body = z.object({ title: z.string().min(1), content: z.string().min(1) }).parse(req.body);
    const result = await autoOrganizeContent('text', body.title, body.content);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// 增强版网页读取 — 自动提取正文区域
app.post('/api/knowledge/url', async (req, res, next) => {
  try {
    const body = z.object({ url: z.string().url(), title: z.string().optional() }).parse(req.body);
    const article = await fetchWebArticle(body.url);
    const result = await autoOrganizeContent('url', body.title ?? article.title, article.content);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

// Twitter/X 推文读取
app.post('/api/knowledge/twitter', async (req, res, next) => {
  try {
    const body = z.object({ url: z.string().min(1) }).parse(req.body);
    const tweetData = await fetchTwitterContent(body.url);
    const result = await autoOrganizeContent('twitter', tweetData.title, tweetData.content, {
      '作者': tweetData.authorName ?? '',
      '推文数': String(tweetData.tweetCount),
    });
    res.json({ ...result, tweetCount: tweetData.tweetCount, authorName: tweetData.authorName });
  } catch (error) {
    next(error);
  }
});

// 白皮书 URL 读取 — 自动下载 PDF 并解析
app.post('/api/knowledge/whitepaper', async (req, res, next) => {
  try {
    const body = z.object({ url: z.string().url() }).parse(req.body);
    const paperData = await fetchWhitepaperFromUrl(body.url);
    const result = await autoOrganizeContent('whitepaper', paperData.title, paperData.content, {
      '页数': String(paperData.pageCount),
    });
    res.json({ ...result, pageCount: paperData.pageCount });
  } catch (error) {
    next(error);
  }
});

app.post('/api/knowledge/upload', upload.single('file'), async (req, res, next) => {
  try {
    if (!req.file) throw new Error('没有收到文件');
    const content = await extractTextFromUpload(req.file);
    const result = await autoOrganizeContent('file', req.file.originalname, content);
    res.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/knowledge/:id/approve', (req, res) => {
  approveKnowledgeEntry(Number(req.params.id));
  res.json({ ok: true });
});

app.post('/api/knowledge/:id/reject', (req, res) => {
  rejectKnowledgeEntry(Number(req.params.id));
  res.json({ ok: true });
});

app.patch('/api/knowledge/:id', (req, res, next) => {
  try {
    const body = z
      .object({
        question: z.string().min(1),
        answer: z.string().min(1),
        tags: z.array(z.string()).default([]),
      })
      .parse(req.body);
    updateKnowledgeEntry(Number(req.params.id), body.question, body.answer, body.tags);
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/experiences/:id/status', (req, res, next) => {
  try {
    const body = z.object({ status: z.enum(['suggested', 'approved', 'rejected']) }).parse(req.body);
    db.prepare('UPDATE experience_patterns SET status = ? WHERE id = ?').run(body.status, Number(req.params.id));
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

app.get('/api/settings/:chatId', (req, res) => {
  res.json(getSettings(req.params.chatId));
});

app.post('/api/settings/:chatId', (req, res, next) => {
  try {
    const current = getSettings(req.params.chatId);
    const body = settingsSchema.partial().parse(req.body);
    const updated: GroupSettings = { ...current, ...body, chatId: req.params.chatId };
    updateSettings(updated);
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

// --- Service Routes (Customer Service) ---

app.get('/api/tickets/:chatId', (req, res) => {
  const status = req.query.status as string | undefined;
  res.json(getTickets(req.params.chatId, status as never));
});

app.post('/api/tickets/:id/resolve', (req, res, next) => {
  try {
    const body = z.object({ answer: z.string().min(1) }).parse(req.body);
    const ticket = resolveTicketWithAnswer(Number(req.params.id), body.answer);
    if (!ticket) {
      res.status(404).json({ error: '工单未找到' });
      return;
    }
    // Notify user via Telegram
    const bot = getBotRef();
    if (bot && ticket.chatId) {
      bot.telegram.sendMessage(
        ticket.chatId,
        `管理员已回复你的问题（工单 #${ticket.id}）：\n\n${body.answer}`,
      ).catch(() => { /* non-critical */ });
    }
    res.json(ticket);
  } catch (error) {
    next(error);
  }
});

// Tool registry for OpenClaw MCP discovery
app.get('/api/tools', (_req, res) => {
  res.json(getToolManifest());
});

// Tool call logs for dashboard observability
app.get('/api/tools/logs', (_req, res) => {
  res.json(getToolCallLogs(50));
});

app.get('/api/config/:chatId', (req, res) => {
  res.json(getAllConfig(req.params.chatId));
});

app.post('/api/config/:chatId', (req, res) => {
  const { key, value } = req.body as { key: string; value: string };
  setConfig(req.params.chatId, key, value);
  res.json({ ok: true, key, value });
});

app.get('/api/metrics/service/:chatId', (_req, res) => {
  res.json(getServiceMetrics(_req.params.chatId));
});

// SPA fallback: serve index.html for non-API routes (MUST be after all API routes)
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') || req.path.includes('.')) return next();
  res.sendFile('index.html', { root: 'dist' });
});

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Terminal error handler — catches all unhandled errors from route handlers
  const message = error instanceof Error ? error.message : '未知错误';
  res.status(400).json({ error: message });
});

const telegramBot = startTelegramBot(app);
if (telegramBot) { setBot(telegramBot); setBotRef(telegramBot); }

// Template routes
app.get('/api/templates', (_req, res) => {
  res.json(listTemplates());
});

app.post('/api/settings/:chatId/template', (req, res, next) => {
  try {
    const body = z.object({ template: z.enum(['general', 'web3']) }).parse(req.body);
    const current = getSettings(req.params.chatId);
    const updated = createFromTemplate(body.template, current.chatId, current.title);
    updateSettings(updated);
    res.json(updated);
  } catch (error) {
    next(error);
  }
});

// Stats routes
app.get('/api/stats/:chatId', (req, res) => {
  const days = Number(req.query.days) || 30;
  res.json(getDailyStats(req.params.chatId, days));
});

app.get('/api/agent/decisions', (_req, res) => {
  const decisions = db
    .prepare('SELECT * FROM agent_decisions ORDER BY id DESC LIMIT 50')
    .all();
  res.json(decisions);
});

app.listen(port, () => {
  console.log(`Lolook local API running at http://localhost:${port}`);
  startScheduler();
  if (telegramBot) {
    console.log('Telegram bot is running in polling mode.');
  } else {
    console.log('Telegram bot token not set. Use the local simulator or add TELEGRAM_BOT_TOKEN.');
  }
});

const messageInputSchema: z.ZodType<MessageInput> = z.object({
  platform: z.enum(['telegram', 'discord']),
  chatId: z.string().min(1),
  chatTitle: z.string().optional(),
  channelId: z.string().optional(),
  messageId: z.string().min(1),
  userId: z.string().min(1),
  username: z.string().optional(),
  text: z.string(),
  timestamp: z.number().optional(),
  isAdmin: z.boolean().optional(),
  isOfficial: z.boolean().optional(),
  mentionedBot: z.boolean().optional(),
});

const settingsSchema = z.object({
  chatId: z.string(),
  title: z.string(),
  platform: z.enum(['telegram', 'discord']),
  template: z.enum(['general', 'web3']),
  reviewGroupChatId: z.string(),
  qaChannelIds: z.array(z.string()),
  officialUserIds: z.array(z.string()),
  adminUserIds: z.array(z.string()),
  whitelistUserIds: z.array(z.string()),
  whitelistDomains: z.array(z.string()),
  blockedDomains: z.array(z.string()),
  blockedKeywords: z.array(z.string()),
  softAdPhrases: z.array(z.string()),
  allowedPromotionChannelIds: z.array(z.string()),
  autoDeleteEnabled: z.boolean(),
  highTrafficMessagesPerMinute: z.number(),
  llmMinuteLimit: z.number(),
  llmHourLimit: z.number(),
  llmDayLimit: z.number(),
  strictness: z.enum(['quiet', 'normal', 'strict']),
  qaAutoReplyEnabled: z.boolean(),
  unknownAnswerMode: z.enum(['say_unknown', 'admin_review']),
});
