# Lolook Bot

> **English overview:** A lightweight Telegram group-chat agent I built to catch spam/ads, answer recurring community questions from a local knowledge base, and route borderline messages into an admin review queue before taking action. Runs locally with rule-based fallback or any OpenAI-compatible / DeepSeek model.

这是一个群聊 Agent 的本地测试版，第一阶段用于验证 Telegram 群里的广告识别、知识库问答、管理员审核和经验沉淀。

## 启动

```bash
npm install
npm run dev
```

打开：

```text
http://localhost:5173
```

本地接口：

```text
http://localhost:8787
```

## 可选配置

复制 `.env.example` 为 `.env`，按需填写：

```text
OPENAI_API_KEY=
OPENAI_MODEL=gpt-4.1-mini
TELEGRAM_BOT_TOKEN=
TELEGRAM_BOT_USERNAME=
```

没有 `DEEPSEEK_API_KEY` 或 `OPENAI_API_KEY` 时，系统会使用本地兜底判断，仍可测试完整流程。

默认 LLM Provider 是 DeepSeek：

```text
LLM_PROVIDER=deepseek
DEEPSEEK_BASE_URL=https://api.deepseek.com
DEEPSEEK_MODEL=deepseek-chat
```

## 当前能力

- 消息分流：普通消息、疑似广告、问答消息分开处理。
- 广告识别：明显广告走规则，灰区广告走 LLM 或本地兜底判断。
- 审核队列：测试期只记录和提醒，不自动删除。
- 经验沉淀：管理员确认广告后，会生成待确认的经验模式。
- 知识库：支持手填资料、网页资料、文件上传。
- 知识审核：资料整理后必须确认，才会用于群内回答。
- 高峰保护：每个群有 LLM 调用上限和消息高峰阈值。
- 模型切换：规则、经验、知识库都保存在本地数据库，不绑定具体模型。
- 视觉方向：参考 Open Design 的 dashboard skill 和生成的后台概念图，采用运营后台布局。

## 本地数据

数据保存在：

```text
data/lolook.local.db
```

这是测试数据库。正式部署时应迁移到服务器数据库。

## 验证命令

```bash
npm run check
npm run lint
npm run build
```
