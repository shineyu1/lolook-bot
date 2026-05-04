import type { Express } from 'express';
import { Markup, Telegraf } from 'telegraf';
import type { Message } from 'telegraf/types';
import { getSettings, recordFeedback, updateReviewStatus } from './db.ts';
import { createKnowledgeSource } from './knowledge.ts';
import { processMessage } from './pipeline.ts';
import { resolveTicketWithAnswer } from './tickets.ts';

export function startTelegramBot(app: Express) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const username = process.env.TELEGRAM_BOT_USERNAME;
  if (!token) return null;

  const bot = new Telegraf(token);

  // --- Inline keyboard callback handlers ---

  bot.action(/^review:(\d+):(approved_ad|false_positive|ignored)$/, async (ctx) => {
    const reviewId = Number(ctx.match[1]);
    const action = ctx.match[2] as 'approved_ad' | 'false_positive' | 'ignored';
    const admin = ctx.from.username ?? ctx.from.first_name ?? 'admin';

    updateReviewStatus(reviewId, action);

    const labels: Record<string, string> = {
      approved_ad: `已确认为广告 (by @${admin})`,
      false_positive: `已标记为误报 (by @${admin})`,
      ignored: `已忽略 (by @${admin})`,
    };

    await ctx.editMessageText(
      `${ctx.callbackQuery.message?.text ?? '审核项 #' + reviewId}\n\n${labels[action]}`,
    );
    await ctx.answerCbQuery(`${labels[action]}`);
  });

  bot.action(/^review:(\d+):mark_knowledge$/, async (ctx) => {
    const reviewId = Number(ctx.match[1]);
    const admin = ctx.from.username ?? ctx.from.first_name ?? 'admin';

    const text = ctx.callbackQuery.message?.text ?? '';
    // Extract the original message from the forwarded text
    const match = text.match(/消息：(.+?)(?:\n|$)/s);
    const content = match?.[1]?.trim() ?? text.split('\n').slice(1).join(' ').trim();

    if (content) {
      await createKnowledgeSource('text', `群内标记 #${reviewId}`, content);
    }

    updateReviewStatus(reviewId, 'approved_ad');
    await ctx.editMessageText(
      `${ctx.callbackQuery.message?.text ?? '审核项 #' + reviewId}\n\n✅ 已标记为知识条目 (by @${admin})`,
    );
    await ctx.answerCbQuery('已标记为知识条目');
  });

  // --- Satisfaction feedback callbacks ---

  bot.action(/^satisfaction:(\d+):(\d+):(helpful|not_helpful)$/, async (ctx) => {
    const sessionId = Number(ctx.match[1]);
    const messageRowId = Number(ctx.match[2]);
    const rating = ctx.match[3] as 'helpful' | 'not_helpful';

    recordFeedback(messageRowId, sessionId, rating);

    const emoji = rating === 'helpful' ? '👍' : '👎';
    const label = rating === 'helpful' ? '感谢反馈！很高兴能帮到你' : '感谢反馈，我们会持续改进';

    await ctx.editMessageText(
      `${ctx.callbackQuery.message?.text ?? ''}\n\n${emoji} ${label}`,
    );
    await ctx.answerCbQuery('反馈已记录');
  });

  // Catch any bot-level errors
  bot.catch((err, ctx) => {
    console.error('[TG] Bot error:', err instanceof Error ? err.message : err);
    console.error('[TG] Context:', ctx.updateType, JSON.stringify(ctx.update).slice(0, 200));
  });

  // --- Text message handler ---

  bot.on('text', async (ctx) => {
    try {
    const message = ctx.message as Message.TextMessage;
    console.log('[TG] msg received:', message.from?.username, ':', message.text?.slice(0, 80));
    if (!message.from) return;
    const chatId = String(message.chat.id);
    const userId = String(message.from.id);
    // Detect @mention: literal text OR Telegram mention entity
    const mentionedBot = username
      ? (message.text.toLowerCase().includes(`@${username.toLowerCase()}`) ||
         (message.entities?.some(
           (e) => e.type === 'mention' && message.text.slice(e.offset, e.offset + e.length).toLowerCase() === `@${username.toLowerCase()}`,
         ) ?? false))
      : false;

    const result = await processMessage({
      platform: 'telegram',
      chatId,
      chatTitle: 'title' in message.chat ? message.chat.title : chatId,
      channelId: String(message.chat.id),
      messageId: String(message.message_id),
      userId,
      username: message.from.username ?? message.from.first_name,
      text: message.text,
      timestamp: message.date,
      mentionedBot,
    });
    const settings = getSettings(chatId);

    console.log('[TG] result:', JSON.stringify({
      decision: result.routing.decision,
      mentionedBot,
      hasAnswer: !!result.answer?.canAnswer,
      hasReview: !!result.reviewItemId,
      hasTicket: !!result.ticketId,
      answerText: result.answer?.answer?.slice(0, 50),
    }));

    // Knowledge Q&A reply
    if (result.answer?.canAnswer) {
      const keyboard = result.sessionId
        ? Markup.inlineKeyboard([
            [
              Markup.button.callback('有帮助 👍', `satisfaction:${result.sessionId}:${result.messageRowId}:helpful`),
              Markup.button.callback('没帮助 👎', `satisfaction:${result.sessionId}:${result.messageRowId}:not_helpful`),
            ],
          ])
        : undefined;

      const sentMsg = await ctx.reply(result.answer.answer, {
        reply_parameters: { message_id: message.message_id },
        ...(keyboard ?? {}),
      });
      // Store the bot's reply message_id for future tracking
      if ('message_id' in sentMsg) {
        const replyId = (sentMsg as Record<string, unknown>).message_id;
        if (replyId) {
          // Optional: store bot reply id for future conversation tracking
        }
      }
      return;
    }

    if (result.answer) {
      await ctx.reply(result.answer.answer, { reply_parameters: { message_id: message.message_id } });
      return;
    }

    // Ticket created notification
    if (result.ticketId) {
      await ctx.reply(
        `已创建工单 #${result.ticketId}，管理员会尽快处理。${result.escalationReason ? `\n原因：${result.escalationReason}` : ''}`,
        { reply_parameters: { message_id: message.message_id } },
      );
      return;
    }

    // Suspected ad → send to review group with inline keyboard
    if (result.reviewItemId) {
      const shouldDelete =
        settings.autoDeleteEnabled &&
        (result.classification?.suggestedAction === 'delete' || result.routing.risk === 'high');

      if (shouldDelete) {
        try {
          await ctx.deleteMessage(message.message_id);
        } catch {
          // message may already be deleted
        }
      }

      // Forward to review group if configured
      const reviewGroupId = settings.reviewGroupChatId;
      if (reviewGroupId && !shouldDelete) {
        try {
          const reviewText = buildReviewMessage(result, settings);
          await bot.telegram.sendMessage(reviewGroupId, reviewText, {
            ...Markup.inlineKeyboard([
              [
                Markup.button.callback('确认广告 ✅', `review:${result.reviewItemId}:approved_ad`),
                Markup.button.callback('误报 ❌', `review:${result.reviewItemId}:false_positive`),
              ],
              [
                Markup.button.callback('忽略 ➖', `review:${result.reviewItemId}:ignored`),
                Markup.button.callback('标记知识 📚', `review:${result.reviewItemId}:mark_knowledge`),
              ],
            ]),
          });
          await ctx.reply(`疑似广告已进入审核 #${result.reviewItemId}。`, {
            reply_parameters: { message_id: message.message_id },
          });
        } catch {
          // Fallback: reply inline if forwarding fails
          await ctx.reply(`疑似广告已进入审核 #${result.reviewItemId}。`, {
            reply_parameters: { message_id: message.message_id },
          });
        }
      } else if (!shouldDelete) {
        // No review group configured → inline reply in same chat
        await ctx.reply(`疑似广告已进入审核 #${result.reviewItemId}。管理员请在 Web 控制台处理。`, {
          reply_parameters: { message_id: message.message_id },
        });
      }
    }
    } catch (err) {
      console.error('[TG] text handler error:', err instanceof Error ? err.message : String(err));
    }
  });

  // --- /ad command: manual ad marking by admin ---

  bot.command('ad', async (ctx) => {
    const replyMessage = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    const text = extractReplyText(replyMessage);
    if (!text) {
      await ctx.reply('请回复一条消息来标记为广告。用法：回复消息 + /ad');
      return;
    }

    const result = await processMessage({
      platform: 'telegram',
      chatId: String(ctx.chat.id),
      chatTitle: 'title' in ctx.chat ? ctx.chat.title : String(ctx.chat.id),
      channelId: String(ctx.chat.id),
      messageId: `manual-${Date.now()}`,
      userId: String(ctx.from.id),
      username: ctx.from.username ?? ctx.from.first_name,
      text,
      isAdmin: true,
    });
    await ctx.reply(`已记录漏判样本 #${result.messageRowId}。`);
  });

  // --- /report command: member appeal of deleted message ---

  bot.command('report', async (ctx) => {
    const replyMessage = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    const reportText = extractReplyText(replyMessage);
    const messageText = reportText || ctx.message.text.replace('/report', '').trim();

    if (!messageText) {
      await ctx.reply(
        '请回复被误删的消息并输入 /report 进行申诉。\n用法：回复被删消息 + /report 申诉理由',
      );
      return;
    }

    const result = await processMessage({
      platform: 'telegram',
      chatId: String(ctx.chat.id),
      chatTitle: 'title' in ctx.chat ? ctx.chat.title : String(ctx.chat.id),
      channelId: String(ctx.chat.id),
      messageId: `report-${Date.now()}`,
      userId: String(ctx.from.id),
      username: ctx.from.username ?? ctx.from.first_name,
      text: `[申诉] ${messageText}`,
    });

    await ctx.reply(
      `申诉已提交 #${result.messageRowId}，管理员将进行复核。`,
      { reply_parameters: { message_id: ctx.message.message_id } },
    );
  });

  // --- /resolve command: admin resolves a ticket ---

  bot.command('resolve', async (ctx) => {
    const args = ctx.message.text.split(/\s+/).slice(1);
    if (args.length < 2) {
      await ctx.reply('用法：/resolve #工单ID 回答内容\n例如：/resolve #5 空投将在下周一发放');
      return;
    }

    const ticketMatch = args[0].match(/^#?(\d+)$/);
    if (!ticketMatch) {
      await ctx.reply('请提供有效的工单 ID，例如 /resolve #5 回答内容');
      return;
    }

    const ticketId = Number(ticketMatch[1]);
    const answer = args.slice(1).join(' ');

    const ticket = resolveTicketWithAnswer(ticketId, answer);
    if (!ticket) {
      await ctx.reply(`未找到工单 #${ticketId}`);
      return;
    }

    await ctx.reply(`工单 #${ticketId} 已解决。\n回答：${answer}`);

    // Notify the user who asked the question
    try {
      await bot.telegram.sendMessage(
        ticket.chatId,
        `管理员已回复你的问题（工单 #${ticketId}）：\n\n${answer}`,
      );
    } catch {
      // Non-critical: user notification failure
    }
  });

  bot.launch();

  app.post(`/telegram/webhook/${token}`, (req, res) => {
    bot.handleUpdate(req.body, res);
  });

  return bot;
}

// Export bot instance for use by API routes (e.g., ticket resolution notification)
let botRef: Telegraf | null = null;
export function setBotRef(bot: Telegraf) { botRef = bot; }
export function getBotRef() { return botRef; }

function extractReplyText(message: Message | undefined) {
  if (!message) return '';
  if ('text' in message) return message.text;
  if ('caption' in message && message.caption) return message.caption;
  return '';
}

function buildReviewMessage(
  result: { reviewItemId?: number; routing: { reasons: string[]; risk: string }; classification?: { category?: string; confidence?: number; reason?: string }; answer?: { answer?: string } },
  settings: { title: string; template: string },
) {
  const parts: string[] = [];
  parts.push(`#审核 ${result.reviewItemId}`);
  parts.push(`群组：${settings.title}`);
  parts.push(`模板：${settings.template}`);
  parts.push(`风险：${result.routing.risk}`);
  if (result.classification?.category) parts.push(`分类：${result.classification.category}`);
  if (result.classification?.confidence) parts.push(`置信度：${Math.round(result.classification.confidence * 100)}%`);
  parts.push(`原因：${result.routing.reasons.join('、') || result.classification?.reason || '未提供'}`);
  return parts.join('\n');
}
