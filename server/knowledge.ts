import * as cheerio from 'cheerio';
import mammoth from 'mammoth';
import { PDFParse } from 'pdf-parse';
import { db } from './db.ts';
import { draftKnowledgeEntries } from './llm.ts';
import type { MessageInput } from './types.ts';

// ============================================================
// 1. 内容提取器 — 多种来源 → 纯文本
// ============================================================

/** 文件上传提取 (PDF/DOCX/TXT) */
export async function extractTextFromUpload(file: Express.Multer.File) {
  const name = file.originalname.toLowerCase();
  if (name.endsWith('.pdf')) {
    const parser = new PDFParse({ data: file.buffer });
    try {
      const parsed = await parser.getText();
      return parsed.text;
    } finally {
      await parser.destroy();
    }
  }
  if (name.endsWith('.docx')) {
    const parsed = await mammoth.extractRawText({ buffer: file.buffer });
    return parsed.value;
  }
  return file.buffer.toString('utf8');
}

/** 普通网页抓取 */
export async function fetchWebText(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`网页读取失败：${response.status}`);
  const html = await response.text();
  const $ = cheerio.load(html);
  $('script, style, nav, footer, header, aside, .sidebar, .nav, .footer, .header, .ad, .ads').remove();
  return $('body').text().replace(/\s+/g, ' ').trim();
}

/** 增强版网页读取 — 优先提取正文区域 */
export async function fetchWebArticle(url: string) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`网页读取失败：${response.status}`);
  const html = await response.text();
  const $ = cheerio.load(html);

  // 移除干扰元素
  $('script, style, nav, footer, header, aside, .sidebar, .nav, .footer, .header, .ad, .ads, .menu, .comments').remove();

  // 尝试提取正文区域
  const articleSelectors = [
    'article', '[role="main"]', 'main',
    '.post-content', '.article-content', '.entry-content',
    '.markdown-body', '.doc-content', '#content',
    '.content', '.post', '.article',
  ];

  let articleText = '';
  for (const selector of articleSelectors) {
    const el = $(selector);
    if (el.length > 0) {
      articleText = el.text().replace(/\s+/g, ' ').trim();
      if (articleText.length > 200) break; // 找到足够长的正文
      articleText = ''; // 太短，继续找
    }
  }

  // 回退到全 body
  if (!articleText || articleText.length < 100) {
    articleText = $('body').text().replace(/\s+/g, ' ').trim();
  }

  // 提取页面标题
  const title = $('title').text().trim() || $('h1').first().text().trim() || url;

  return { title, content: articleText.slice(0, 50000) };
}

// ============================================================
// 2. Twitter/X 推文抓取
// ============================================================

/**
 * 从 Twitter/X URL 提取推文内容。
 * 策略: 优先使用 Twitter API v2，不可用时爬取 nitter.net 镜像。
 */
export async function fetchTwitterContent(tweetUrl: string): Promise<{
  title: string;
  content: string;
  authorName?: string;
  tweetCount: number;
}> {
  // 解析 URL 获取 tweet ID
  const match = tweetUrl.match(/(?:twitter\.com|x\.com)\/(\w+)\/status\/(\d+)/);
  if (!match) throw new Error('无效的 Twitter/X 链接格式。支持: twitter.com/用户/status/ID 或 x.com/用户/status/ID');

  const username = match[1];
  const tweetId = match[2];

  // 策略 1: Twitter API v2 (需要 TWITTER_BEARER_TOKEN)
  const apiToken = process.env.TWITTER_BEARER_TOKEN;
  if (apiToken) {
    try {
      return await fetchViaTwitterApi(tweetId, username, apiToken);
    } catch (err) {
      console.error('[Twitter] API 调用失败，回退到网页抓取:', err instanceof Error ? err.message : err);
    }
  }

  // 策略 2: 爬取 nitter.net 镜像 (无需 API Key)
  try {
    return await fetchViaNitter(tweetId, username);
  } catch (err) {
    throw new Error(`无法获取推文内容。请确认链接有效，或设置 TWITTER_BEARER_TOKEN 使用官方 API。原因: ${err instanceof Error ? err.message : err}`);
  }
}

async function fetchViaTwitterApi(
  tweetId: string,
  _username: string,
  token: string,
): Promise<{ title: string; content: string; authorName?: string; tweetCount: number }> {
  // 获取单条推文 + 上下文（对话线程）
  const response = await fetch(
    `https://api.twitter.com/2/tweets/${tweetId}?` +
    'tweet.fields=author_id,created_at,conversation_id,in_reply_to_user_id,referenced_tweets&' +
    'expansions=author_id,referenced_tweets.id&' +
    'user.fields=name,username',
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!response.ok) {
    throw new Error(`Twitter API 返回 ${response.status}`);
  }

  const data = (await response.json()) as {
    data?: { text: string; author_id: string; conversation_id: string };
    includes?: { users?: Array<{ name: string; username: string }> };
  };

  const tweetText = data.data?.text ?? '';
  const authorName = data.includes?.users?.[0]?.name;
  const authorUser = data.includes?.users?.[0]?.username;

  // 尝试获取同一条线程的其他推文
  let threadContent = tweetText;
  let tweetCount = 1;

  if (data.data?.conversation_id) {
    try {
      const searchResp = await fetch(
        `https://api.twitter.com/2/tweets/search/recent?` +
        `query=conversation_id:${data.data.conversation_id} from:${authorUser ?? ''}&` +
        'tweet.fields=created_at&max_results=10',
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (searchResp.ok) {
        const searchData = (await searchResp.json()) as { data?: Array<{ text: string }> };
        if (searchData.data?.length) {
          threadContent = searchData.data.map((t) => t.text).join('\n\n---\n\n');
          tweetCount = searchData.data.length;
        }
      }
    } catch {
      // 线程获取失败，仅用单条推文
    }
  }

  return {
    title: `@${authorUser ?? username}: ${tweetText.slice(0, 80)}`,
    content: `来源: Twitter/X @${authorUser ?? username}\n作者: ${authorName ?? username}\n\n${threadContent}`,
    authorName: authorName ?? username,
    tweetCount,
  };
}

async function fetchViaNitter(
  tweetId: string,
  username: string,
): Promise<{ title: string; content: string; authorName?: string; tweetCount: number }> {
  // nitter.net 是 Twitter 的隐私友好镜像，无需 JS 即可抓取
  const nitterUrl = `https://nitter.net/${username}/status/${tweetId}`;

  const response = await fetch(nitterUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; LolookBot/1.0)' },
  });

  if (!response.ok) throw new Error(`无法访问 nitter.net (${response.status})`);

  const html = await response.text();
  const $ = cheerio.load(html);

  // 提取主推文内容
  const mainTweet = $('.main-tweet .tweet-content').text().trim()
    || $('.tweet-content').first().text().trim();

  if (!mainTweet) throw new Error('未能从页面提取推文内容');

  // 提取作者名
  const authorName = $('.fullname').first().text().trim() || username;

  // 尝试提取线程中的其他推文
  const threadTweets: string[] = [mainTweet];
  $('.thread-line .tweet-content').each((_, el) => {
    const text = $(el).text().trim();
    if (text && text !== mainTweet) threadTweets.push(text);
  });

  const content = threadTweets.length > 1
    ? threadTweets.join('\n\n---\n\n')
    : mainTweet;

  return {
    title: `@${username}: ${mainTweet.slice(0, 80)}`,
    content: `来源: Twitter/X @${username}\n作者: ${authorName}\n\n${content}`,
    authorName,
    tweetCount: threadTweets.length,
  };
}

// ============================================================
// 3. 白皮书 URL 读取
// ============================================================

/**
 * 从 URL 下载并解析白皮书 (PDF)。
 * 自动判断 URL 是否指向 PDF，如果不是则尝试从网页中找 PDF 链接。
 */
export async function fetchWhitepaperFromUrl(url: string): Promise<{
  title: string;
  content: string;
  pageCount: number;
}> {
  // 如果是 PDF 直接下载
  if (url.toLowerCase().endsWith('.pdf') || url.includes('.pdf?')) {
    return downloadAndParsePdf(url, url.split('/').pop() ?? 'whitepaper.pdf');
  }

  // 否则先抓取网页，尝试在页面中找到 PDF 链接
  const response = await fetch(url);
  if (!response.ok) throw new Error(`无法访问页面：${response.status}`);

  const html = await response.text();

  // 检查是否其实是 PDF (有些 URL 不包含 .pdf 但返回 PDF 内容)
  const contentType = response.headers.get('content-type') ?? '';
  if (contentType.includes('pdf') || html.startsWith('%PDF')) {
    // 是 PDF，用 buffer 解析
    const buffer = Buffer.from(await response.arrayBuffer());
    return parsePdfBuffer(buffer, url.split('/').pop() ?? 'whitepaper.pdf');
  }

  // 是网页，找 PDF 链接
  const $ = cheerio.load(html);
  const pageTitle = $('title').text().trim() || '白皮书';

  // 查找可能的 PDF 链接
  const pdfLinks: string[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href') ?? '';
    const text = $(el).text().toLowerCase();
    if (/\.pdf/i.test(href) || /whitepaper|白皮书|litepaper|docs|paper/i.test(text)) {
      // 转绝对 URL
      const absoluteUrl = href.startsWith('http')
        ? href
        : new URL(href, url).href;
      if (!pdfLinks.includes(absoluteUrl)) pdfLinks.push(absoluteUrl);
    }
  });

  if (pdfLinks.length === 0) {
    throw new Error('未在此页面中找到 PDF/白皮书链接。请直接提供 PDF 文件或 PDF 链接。');
  }

  // 优先选包含 "whitepaper" 的链接
  const preferred = pdfLinks.find((l) => /whitepaper|白皮书|litepaper/i.test(l)) ?? pdfLinks[0];
  return downloadAndParsePdf(preferred, preferred.split('/').pop() ?? 'whitepaper.pdf');
}

async function downloadAndParsePdf(
  pdfUrl: string,
  filename: string,
): Promise<{ title: string; content: string; pageCount: number }> {
  const response = await fetch(pdfUrl);
  if (!response.ok) throw new Error(`PDF 下载失败：${response.status}`);

  const buffer = Buffer.from(await response.arrayBuffer());
  return parsePdfBuffer(buffer, filename);
}

async function parsePdfBuffer(
  buffer: Buffer,
  filename: string,
): Promise<{ title: string; content: string; pageCount: number }> {
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    const title = result.info?.Title ?? filename.replace(/\.pdf$/i, '');
    return {
      title: typeof title === 'string' ? title : filename,
      content: result.text.slice(0, 80000),
      pageCount: result.numpages ?? 0,
    };
  } finally {
    await parser.destroy();
  }
}

// ============================================================
// 4. 统一整理入口 — 自动整理进知识库
// ============================================================

export interface AutoOrganizeResult {
  sourceId: number;
  title: string;
  entryCount: number;
  entries: Array<{ id: number; question: string }>;
  sourcePreview: string;
}

/**
 * 通用的「读取内容 → LLM 整理 → 写入知识库」流程。
 * 所有来源（网页/推文/白皮书/文件/文本）统一走这个入口。
 */
export async function autoOrganizeContent(
  type: 'url' | 'twitter' | 'whitepaper' | 'file' | 'text',
  rawTitle: string,
  rawContent: string,
  metadata?: Record<string, string>,
): Promise<AutoOrganizeResult> {
  // 写入 knowledge_sources
  const source = db
    .prepare('INSERT INTO knowledge_sources (type, title, content) VALUES (?, ?, ?)')
    .run(type, rawTitle, rawContent);
  const sourceId = Number(source.lastInsertRowid);

  // 构建带元数据的整理 prompt
  let enrichedContent = rawContent;
  if (metadata) {
    const metaLines = Object.entries(metadata)
      .filter(([, v]) => v)
      .map(([k, v]) => `${k}: ${v}`);
    if (metaLines.length > 0) {
      enrichedContent = `[${metaLines.join(' | ')}]\n\n${rawContent}`;
    }
  }

  // LLM 整理为 Q&A
  const drafts = await draftKnowledgeEntries(enrichedContent);
  const insertEntry = db.prepare(`
    INSERT INTO knowledge_entries (source_id, question, answer, tags_json, status)
    VALUES (?, ?, ?, ?, 'pending')
  `);

  const entries: Array<{ id: number; question: string }> = [];
  for (const draft of drafts) {
    const result = insertEntry.run(sourceId, draft.question, draft.answer, JSON.stringify(draft.tags ?? []));
    entries.push({ id: Number(result.lastInsertRowid), question: draft.question });
  }

  return {
    sourceId,
    title: rawTitle,
    entryCount: entries.length,
    entries,
    sourcePreview: rawContent.slice(0, 200),
  };
}

// ============================================================
// 5. 知识检索
// ============================================================

export function getApprovedKnowledge(query: string) {
  const entries = db
    .prepare(
      "SELECT id, question, answer, tags_json FROM knowledge_entries WHERE status = 'approved' ORDER BY id DESC LIMIT 200",
    )
    .all() as Array<{ id: number; question: string; answer: string; tags_json: string }>;

  const queryTerms = tokenize(query);
  return entries
    .map((entry) => ({
      ...entry,
      score: scoreEntry(queryTerms, `${entry.question} ${entry.answer} ${entry.tags_json}`),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
}

// ============================================================
// 6. 旧版兼容函数 (保持已有 API 不走样)
// ============================================================

export async function createKnowledgeSource(type: string, title: string, content: string) {
  const result = await autoOrganizeContent(type as 'text' | 'url', title, content);
  return { sourceId: result.sourceId, drafts: result.entries };
}

export function approveKnowledgeEntry(id: number) {
  db.prepare("UPDATE knowledge_entries SET status = 'approved' WHERE id = ?").run(id);
}

export function rejectKnowledgeEntry(id: number) {
  db.prepare("UPDATE knowledge_entries SET status = 'rejected' WHERE id = ?").run(id);
}

export function updateKnowledgeEntry(id: number, question: string, answer: string, tags: string[]) {
  db.prepare(
    'UPDATE knowledge_entries SET question = ?, answer = ?, tags_json = ? WHERE id = ?',
  ).run(question, answer, JSON.stringify(tags), id);
}

// ============================================================
// 7. 分词 + 评分
// ============================================================

function tokenize(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase();
  const terms = normalized.split(/[^a-z0-9一-龥]+/).filter((term) => term.length >= 2);
  const chineseText = normalized.replace(/[^一-龥]/g, '');
  const chineseBigrams = Array.from({ length: Math.max(chineseText.length - 1, 0) }, (_, index) =>
    chineseText.slice(index, index + 2),
  );
  return Array.from(new Set([...terms, ...chineseBigrams]));
}

function scoreEntry(queryTerms: string[], content: string) {
  if (!queryTerms.length) return 0;
  const lower = content.normalize('NFKC').toLowerCase();
  return queryTerms.reduce((score, term) => score + (lower.includes(term) ? 1 : 0), 0);
}

// ============================================================
// 8. 自动生长
// ============================================================

const questionPattern = /(吗|怎么|如何|哪里|什么时候|多少|为什么|是否|能不能|有没有|what|how|when|where|why|\?|？)/i;

export function detectQAOpportunity(
  questionInput: MessageInput,
  answerInput: MessageInput,
): boolean {
  const isQuestion = questionPattern.test(questionInput.text);
  const isAdmin = answerInput.isAdmin || answerInput.isOfficial;
  const isSubstantive = answerInput.text.trim().length >= 20;
  const notBot = !answerInput.text.includes('当前 LLM 额度');
  return isQuestion && isAdmin && isSubstantive && notBot;
}

export async function suggestKnowledgeFromChat(
  questionInput: MessageInput,
  answerInput: MessageInput,
): Promise<{ sourceId: number } | null> {
  if (!detectQAOpportunity(questionInput, answerInput)) return null;
  const title = `群内问答: ${questionInput.text.slice(0, 60)}`;
  const content = `问题：${questionInput.text}\n回答：${answerInput.text}`;
  return createKnowledgeSource('text', title, content);
}

export function clusterSimilarQuestions(chatId: string, minFrequency = 3, windowHours = 168) {
  const rows = db
    .prepare(
      `SELECT text_excerpt, created_at
       FROM messages
       WHERE chat_id = ? AND created_at >= datetime('now', ? || ' hours')
         AND route IN ('qa_answer', 'qa_deferred', 'allow')
       ORDER BY id DESC LIMIT 500`,
    )
    .all(chatId, String(-windowHours)) as Array<{ text_excerpt: string; created_at: string }>;

  const clusters: Array<{ exemplar: string; count: number; texts: string[] }> = [];

  for (const row of rows) {
    const terms = tokenize(row.text_excerpt);
    if (terms.length < 3) continue;

    let bestMatch: (typeof clusters)[number] | undefined;
    let bestScore = 0;

    for (const cluster of clusters) {
      const clusterTerms = tokenize(cluster.exemplar);
      const overlap = terms.filter((t) => clusterTerms.includes(t)).length;
      const score = overlap / Math.max(clusterTerms.length, 1);
      if (score > bestScore) {
        bestScore = score;
        bestMatch = cluster;
      }
    }

    if (bestMatch && bestScore > 0.5) {
      bestMatch.count++;
      bestMatch.texts.push(row.text_excerpt);
    } else {
      clusters.push({ exemplar: row.text_excerpt, count: 1, texts: [row.text_excerpt] });
    }
  }

  return clusters
    .filter((c) => c.count >= minFrequency)
    .sort((a, b) => b.count - a.count)
    .slice(0, 10)
    .map((c) => ({
      exemplar: c.exemplar,
      frequency: c.count,
      suggestion: `群内近期有 ${c.count} 条相似问题，建议创建知识条目。`,
    }));
}
