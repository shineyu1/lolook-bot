import { useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  AlertTriangle,
  BookOpenCheck,
  BrainCircuit,
  Check,
  Database,
  FileUp,
  Gauge,
  Home,
  Layers,
  MessageSquareText,
  PanelLeftClose,
  RefreshCw,
  Send,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  X,
} from 'lucide-react'
import './App.css'

type Summary = {
  openReviews: number
  approvedKnowledge: number
  pendingKnowledge: number
  llmToday: number
  messagesToday: number
}

type Review = {
  id: number
  category: string
  confidence: number
  reason: string
  suggestedAction: string
  status: string
  createdAt: string
  text: string
  username?: string
}

type KnowledgeEntry = {
  id: number
  sourceId: number
  question: string
  answer: string
  tagsJson: string
  status: string
  createdAt: string
}

type ExperiencePattern = {
  id: number
  category: string
  pattern: string
  cuesJson: string
  action: string
  status: string
  createdAt: string
}

type GroupSettings = {
  chatId: string
  title: string
  platform: 'telegram' | 'discord'
  template: 'general' | 'web3'
  reviewGroupChatId: string
  qaChannelIds: string[]
  officialUserIds: string[]
  adminUserIds: string[]
  whitelistUserIds: string[]
  whitelistDomains: string[]
  blockedDomains: string[]
  blockedKeywords: string[]
  softAdPhrases: string[]
  allowedPromotionChannelIds: string[]
  autoDeleteEnabled: boolean
  highTrafficMessagesPerMinute: number
  llmMinuteLimit: number
  llmHourLimit: number
  llmDayLimit: number
  strictness: 'quiet' | 'normal' | 'strict'
  qaAutoReplyEnabled: boolean
  unknownAnswerMode: 'say_unknown' | 'admin_review'
}

type TemplateInfo = {
  name: 'general' | 'web3'
  label: string
  description: string
}

type DashboardData = {
  summary: Summary
  reviews: Review[]
  knowledge: KnowledgeEntry[]
  experiences: ExperiencePattern[]
  settings: GroupSettings[]
}

type SimResult = {
  routing: {
    decision: string
    risk: string
    reasons: string[]
    shouldUseLlm: boolean
  }
  classification?: {
    category: string
    confidence: number
    reason: string
    suggestedAction: string
  }
  answer?: {
    canAnswer: boolean
    answer: string
    sources: string[]
  }
  reviewItemId?: number
  agentUsed?: boolean
  agentSource?: 'openclaw' | 'llm' | 'heuristic' | 'none'
  agentReasoning?: string
}

type ToolCallLog = {
  id: number
  agent_decision_id: number | null
  tool_name: string
  input_params: string
  output_summary: string
  duration_ms: number
  success: number
  created_at: string
}

type AgentDecisionLog = {
  id: number
  message_row_id: number
  tools_called: string
  reasoning_steps: string
  decision: string
  confidence: number
  latency_ms: number
  created_at: string
}

type DailyStat = {
  chat_id: string
  date: string
  total_messages: number
  blocked_count: number
  reviewed_count: number
  approved_ad_count: number
  false_positive_count: number
  llm_calls: number
  knowledge_added: number
}

type ServiceMetrics = {
  totalSessions: number
  activeSessions: number
  openTickets: number
  resolvedToday: number
  avgResolutionMinutes: number
  satisfactionRate: number
  intentDistribution: Record<string, number>
  topUnansweredQuestions: Array<{ question: string; count: number }>
}

type ServiceTicket = {
  id: number
  session_id: number
  question: string
  intent: string
  status: string
  username?: string
  assigned_to?: string
  resolution?: string
  created_at: string
  resolved_at?: string
}

const sampleMessages = [
  '0x742d35Cc6634C0532925a3b844Bc9e7595f0bEb1 这个地址刚发了空投，快来领！',
  '有人要低价会员吗？我这边有渠道，私聊。',
  '刚建了个资料交流群，想进的看我主页。',
  '这个项目什么时候开放申请？',
  '谢谢，了解了。',
]

function App() {
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [activeChatId, setActiveChatId] = useState('local-test')
  const [settingsDraft, setSettingsDraft] = useState<GroupSettings | null>(null)
  const [templates, setTemplates] = useState<TemplateInfo[]>([])
  const [simText, setSimText] = useState(sampleMessages[0])
  const [simChannel, setSimChannel] = useState('general')
  const [mentionedBot, setMentionedBot] = useState(false)
  const [simResult, setSimResult] = useState<SimResult | null>(null)
  const [knowledgeTitle, setKnowledgeTitle] = useState('项目说明')
  const [knowledgeText, setKnowledgeText] = useState('')
  const [urlValue, setUrlValue] = useState('')
  const [twitterUrl, setTwitterUrl] = useState('')
  const [whitepaperUrl, setWhitepaperUrl] = useState('')
  const [editingKnowledge, setEditingKnowledge] = useState<Record<number, KnowledgeEntry>>({})
  const [agentDecisions, setAgentDecisions] = useState<AgentDecisionLog[]>([])
  const [stats, setStats] = useState<DailyStat[]>([])
  const [serviceMetrics, setServiceMetrics] = useState<ServiceMetrics | null>(null)
  const [tickets, setTickets] = useState<ServiceTicket[]>([])
  const [toolLogs, setToolLogs] = useState<ToolCallLog[]>([])
  const [strategyConfig, setStrategyConfig] = useState<Record<string, string>>({})

  const openReviews = useMemo(() => data?.reviews.filter((item) => item.status === 'open') ?? [], [data])
  const pendingKnowledge = useMemo(() => data?.knowledge.filter((item) => item.status === 'pending') ?? [], [data])
  const suggestedExperiences = useMemo(
    () => data?.experiences.filter((item) => item.status === 'suggested') ?? [],
    [data],
  )

  async function loadDashboard() {
    setLoading(true)
    const response = await fetch('/api/dashboard')
    const nextData = (await response.json()) as DashboardData
    const activeSettings = nextData.settings.find((item) => item.chatId === activeChatId) ?? nextData.settings[0] ?? null
    setData(nextData)
    setActiveChatId(activeSettings?.chatId ?? 'local-test')
    setSettingsDraft(activeSettings)
    setLoading(false)
  }

  async function loadTemplates() {
    const response = await fetch('/api/templates')
    setTemplates((await response.json()) as TemplateInfo[])
  }

  async function loadAgentDecisions() {
    const response = await fetch('/api/agent/decisions')
    setAgentDecisions((await response.json()) as AgentDecisionLog[])
  }

  async function loadStats() {
    try {
      const response = await fetch(`/api/stats/${activeChatId}?days=14`)
      setStats((await response.json()) as DailyStat[])
    } catch {
      setStats([])
    }
  }

  async function loadServiceMetrics() {
    try {
      const response = await fetch(`/api/metrics/service/${activeChatId}`)
      setServiceMetrics((await response.json()) as ServiceMetrics)
    } catch {
      setServiceMetrics(null)
    }
  }

  async function loadTickets() {
    try {
      const response = await fetch(`/api/tickets/${activeChatId}`)
      setTickets((await response.json()) as ServiceTicket[])
    } catch {
      setTickets([])
    }
  }

  async function loadConfig() {
    try {
      const response = await fetch(`/api/config/${activeChatId === 'local-test' ? activeChatId : '*'}`)
      setStrategyConfig((await response.json()) as Record<string, string>)
    } catch { /* ignore */ }
  }

  async function saveConfigItem(key: string, value: string) {
    await fetch(`/api/config/${activeChatId === 'local-test' ? activeChatId : '*'}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value }),
    })
    setNotice(`${key} 已更新`)
    await loadConfig()
  }

  async function loadToolLogs() {
    try {
      const response = await fetch('/api/tools/logs')
      setToolLogs((await response.json()) as ToolCallLog[])
    } catch {
      setToolLogs([])
    }
  }

  async function resolveTicketApi(ticketId: number) {
    const answer = prompt('请输入回复内容：')
    if (!answer) return
    await fetch(`/api/tickets/${ticketId}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answer }),
    })
    setNotice('工单已解决。')
    await loadTickets()
    await loadServiceMetrics()
  }

  useEffect(() => {
    void loadDashboard()
    void loadTemplates()
    void loadAgentDecisions()
    void loadStats()
    void loadServiceMetrics()
    void loadTickets()
    void loadToolLogs()
    void loadConfig()
  }, [])

  // Reload stats when active chat group changes
  useEffect(() => {
    if (activeChatId) {
      void loadStats()
      void loadServiceMetrics()
      void loadTickets()
      void loadToolLogs()
      void loadConfig()
    }
  }, [activeChatId])

  async function applyTemplate(templateName: 'general' | 'web3') {
    if (!settingsDraft) return
    await fetch(`/api/settings/${settingsDraft.chatId}/template`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template: templateName }),
    })
    setNotice(`已应用「${templateName === 'web3' ? 'Web3 社群' : '通用群管'}」模板。`)
    await loadDashboard()
  }

  async function simulateMessage() {
    if (!settingsDraft) return
    setNotice('')
    const response = await fetch('/api/messages/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        platform: settingsDraft.platform,
        chatId: settingsDraft.chatId,
        chatTitle: settingsDraft.title,
        channelId: simChannel,
        messageId: `sandbox-${Date.now()}`,
        userId: 'sandbox-user',
        username: 'sandbox-user',
        text: simText,
        mentionedBot,
      }),
    })
    const result = (await response.json()) as SimResult
    setSimResult(result)
    await loadDashboard()
    await loadAgentDecisions()
  }

  async function addKnowledgeText() {
    if (!knowledgeText.trim()) return
    await fetch('/api/knowledge/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: knowledgeTitle, content: knowledgeText }),
    })
    setKnowledgeText('')
    setNotice('资料已整理为待确认知识条目。')
    await loadDashboard()
  }

  async function addKnowledgeUrl() {
    if (!urlValue.trim()) return
    await fetch('/api/knowledge/url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: urlValue }),
    })
    setUrlValue('')
    setNotice('网页资料已整理为待确认知识条目。')
    await loadDashboard()
  }

  async function addKnowledgeTwitter() {
    if (!twitterUrl.trim()) return
    await fetch('/api/knowledge/twitter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: twitterUrl }),
    })
    setTwitterUrl('')
    setNotice('推文内容已整理为待确认知识条目。')
    await loadDashboard()
  }

  async function addKnowledgeWhitepaper() {
    if (!whitepaperUrl.trim()) return
    await fetch('/api/knowledge/whitepaper', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: whitepaperUrl }),
    })
    setWhitepaperUrl('')
    setNotice('白皮书内容已整理为待确认知识条目。')
    await loadDashboard()
  }

  async function uploadFile(file: File | null) {
    if (!file) return
    const formData = new FormData()
    formData.append('file', file)
    await fetch('/api/knowledge/upload', { method: 'POST', body: formData })
    setNotice('文件资料已整理为待确认知识条目。')
    await loadDashboard()
  }

  async function saveKnowledgeEntry(entry: KnowledgeEntry) {
    await fetch(`/api/knowledge/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: entry.question, answer: entry.answer, tags: parseTags(entry.tagsJson) }),
    })
    setEditingKnowledge((current) => {
      const next = { ...current }
      delete next[entry.id]
      return next
    })
    setNotice('知识条目已更新。')
    await loadDashboard()
  }

  async function setKnowledgeStatus(id: number, action: 'approve' | 'reject') {
    await fetch(`/api/knowledge/${id}/${action}`, { method: 'POST' })
    setNotice(action === 'approve' ? '知识条目已启用。' : '知识条目已驳回。')
    await loadDashboard()
  }

  async function setExperienceStatus(id: number, status: 'approved' | 'rejected') {
    await fetch(`/api/experiences/${id}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    })
    setNotice(status === 'approved' ? '经验建议已确认。' : '经验建议已忽略。')
    await loadDashboard()
  }

  async function saveSettings() {
    if (!settingsDraft) return
    await fetch(`/api/settings/${settingsDraft.chatId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settingsDraft),
    })
    setNotice('群规则已保存。')
    await loadDashboard()
  }

  if (loading && !data) {
    return <main className="loading">正在加载控制台...</main>
  }

  return (
    <main className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="bot-mark">AI</span>
          <div>
            <strong>群聊 Agent 控制台</strong>
            <span>{settingsDraft?.template === 'web3' ? 'Web3 模式' : '通用模式'}</span>
          </div>
        </div>
        <nav>
          <a href="#overview" className="active"><Home size={17} />概览</a>
          <a href="#sandbox"><MessageSquareText size={17} />消息沙盒</a>
          <a href="#knowledge"><Database size={17} />知识库 <b>{pendingKnowledge.length}</b></a>
          <a href="#experiences"><BookOpenCheck size={17} />经验库 <b>{suggestedExperiences.length}</b></a>
          <a href="#service"><MessageSquareText size={17} />客服服务 <b>{serviceMetrics?.openTickets ?? 0}</b></a>
          <a href="#agent-log"><BrainCircuit size={17} />Agent 日志</a>
          <a href="#tool-logs"><Gauge size={17} />工具调用</a>
          <a href="#strategy"><Settings size={17} />策略配置</a>
          <a href="#settings"><Settings size={17} />规则设置</a>
          <a href="#limits"><SlidersHorizontal size={17} />模型与额度</a>
        </nav>
        <div className="sidebar-card">
          <span>当前群组</span>
          <select
            value={activeChatId}
            onChange={(event) => {
              const nextChatId = event.target.value
              setActiveChatId(nextChatId)
              setSettingsDraft(data?.settings.find((item) => item.chatId === nextChatId) ?? null)
            }}
          >
            {data?.settings.map((item) => (
              <option key={item.chatId} value={item.chatId}>{item.title}</option>
            ))}
          </select>
          <small>平台：{settingsDraft?.platform ?? 'telegram'}</small>
          <button type="button" onClick={() => void loadDashboard()}>刷新数据</button>
        </div>
        <div className="sidebar-card">
          <span>规则模板</span>
          <select
            value={settingsDraft?.template ?? 'general'}
            onChange={(event) => void applyTemplate(event.target.value as 'general' | 'web3')}
          >
            {templates.map((t) => (
              <option key={t.name} value={t.name}>{t.label}</option>
            ))}
          </select>
          <small>{templates.find((t) => t.name === settingsDraft?.template)?.description}</small>
        </div>
        <div className="sidebar-card">
          <span>审核入口</span>
          <small>请配置 Telegram 审核群 ID，可疑消息将推送至审核群（含 inline keyboard 快捷操作）。</small>
        </div>
      </aside>

      <section className="workspace">
        <header className="topbar">
          <div className="topbar-title">
            <div>
              <h1>运营概览</h1>
              <p>
                规则、审核、知识库和模型额度集中管理。
                {settingsDraft?.template === 'web3' && '当前使用 Web3 模板，启用了钱包/合约/空投诈骗等专属检测。'}
              </p>
            </div>
          </div>
          <div className="topbar-actions">
            <div className="quota-box">
              <span>今日 LLM 调用</span>
              <strong>{data?.summary.llmToday ?? 0} / {settingsDraft?.llmDayLimit ?? 2000}</strong>
              <i style={{ width: `${Math.min(((data?.summary.llmToday ?? 0) / (settingsDraft?.llmDayLimit ?? 2000)) * 100, 100)}%` }} />
            </div>
            <button className="icon-button" type="button" onClick={() => void loadDashboard()} aria-label="刷新">
              <RefreshCw size={18} />
            </button>
            <div className="service-pill"><span />服务正常</div>
          </div>
        </header>

        {notice ? <div className="notice">{notice}</div> : null}

        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="section-head">
            <div>
              <h2>策略架构：三层 Agent 决策</h2>
              <p>每一条消息经过「规则引擎 → Agent 决策 → 审核执行」三级处理。Agent 层优先使用 OpenClaw 技能系统，不可用时自动回退。</p>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12, marginTop: 12 }}>
            <div style={{ padding: 14, background: '#f0fdf4', borderRadius: 8, border: '1px solid #bbf7d0', fontSize: 13 }}>
              <strong style={{ color: '#16a34a' }}>Tier 1 · OpenClaw</strong>
              <p style={{ margin: '6px 0 0', color: '#475569' }}>Gateway 技能引擎，调用 ad-classifier / knowledge-qa / rule-advisor 技能。工具编排 + 多步推理。</p>
              <small style={{ color: '#94a3b8' }}>状态：{agentDecisions.some(d => d.tools_called?.includes('openclaw-skill')) ? '活跃' : '待启动（回退至 Tier 2）'}</small>
            </div>
            <div style={{ padding: 14, background: '#fefce8', borderRadius: 8, border: '1px solid #fef08a', fontSize: 13 }}>
              <strong style={{ color: '#ca8a04' }}>Tier 2 · Direct LLM</strong>
              <p style={{ margin: '6px 0 0', color: '#475569' }}>自建 Agent Loop，LLM function calling 驱动。查用户历史 → 查相似案例 → 综合判断。最多 3 步。</p>
              <small style={{ color: '#94a3b8' }}>状态：{agentDecisions.length > 0 ? `${agentDecisions.length} 条已记录` : '就绪'}</small>
            </div>
            <div style={{ padding: 14, background: '#eff6ff', borderRadius: 8, border: '1px solid #bfdbfe', fontSize: 13 }}>
              <strong style={{ color: '#2563eb' }}>Tier 3 · 规则保底</strong>
              <p style={{ margin: '6px 0 0', color: '#475569' }}>确定性规则引擎。20 个检测器（critical/web3/general/soft），毫秒级响应，零成本。</p>
              <small style={{ color: '#94a3b8' }}>状态：始终在线</small>
            </div>
          </div>
        </section>

        <section id="overview" className="metric-grid">
          <Metric icon={<MessageSquareText />} label="今日消息总数" value={data?.summary.messagesToday ?? 0} meta="接入群消息" />
          <Metric icon={<AlertTriangle />} label="待审核广告" value={openReviews.length} meta="Telegram 内审核" tone="amber" />
          <Metric icon={<ShieldCheck />} label="疑似广告" value={data?.summary.openReviews ?? 0} meta="等待处理" tone="red" />
          <Metric icon={<BookOpenCheck />} label="已启用知识" value={data?.summary.approvedKnowledge ?? 0} meta="可用于回答" />
          <Metric icon={<Gauge />} label="今日 LLM" value={data?.summary.llmToday ?? 0} meta={`日限额 ${settingsDraft?.llmDayLimit ?? 2000}`} tone="blue" />
          <Metric icon={<PanelLeftClose />} label="高峰阈值" value={settingsDraft?.highTrafficMessagesPerMinute ?? 80} meta="消息/分钟" tone="green" />
        </section>

        <div className="charts-row" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 16 }}>
          <ChartPanel
            title="LLM 调用趋势 (14天)"
            data={stats.map((s) => ({ label: s.date.slice(5), value: s.llm_calls }))}
            color="#2563eb"
          />
          <ChartPanel
            title="消息量趋势 (14天)"
            data={stats.map((s) => ({ label: s.date.slice(5), value: s.total_messages }))}
            color="#059669"
          />
          <ChartPanel
            title="审核准确率趋势 (14天)"
            data={stats.map((s) => {
              const total = s.approved_ad_count + s.false_positive_count
              const rate = total > 0 ? Math.round((s.approved_ad_count / total) * 100) : 0
              return { label: s.date.slice(5), value: rate }
            })}
            color="#f97316"
          />
        </div>

        <section className="panel" style={{ marginBottom: 16 }}>
          <div className="section-head">
            <div>
              <h2>策略评估指标</h2>
              <p>持续监测 AI Agent 服务质量，驱动提示词、工作流、知识库的迭代优化。</p>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12 }}>
            {(() => {
              const total = openReviews.length + (data?.reviews.filter(r => r.status !== 'open').length ?? 0)
              const approved = data?.reviews.filter(r => r.status === 'approved_ad').length ?? 0
              const fp = data?.reviews.filter(r => r.status === 'false_positive').length ?? 0
              const accuracy = approved + fp > 0 ? Math.round((approved / (approved + fp)) * 100) : 0
              const totalQ = data?.knowledge.length ?? 0
              const approvedQ = data?.summary.approvedKnowledge ?? 0
              const coverage = totalQ > 0 ? Math.round((approvedQ / totalQ) * 100) : 0
              return (
                <>
                  <KpiBox label="审核准确率" value={`${accuracy}%`} target="> 90%" status={accuracy >= 90 ? 'good' : accuracy >= 70 ? 'warn' : 'bad'} detail={`确认 ${approved} / 误报 ${fp}`} />
                  <KpiBox label="知识覆盖率" value={`${coverage}%`} target="> 60%" status={coverage >= 60 ? 'good' : coverage >= 30 ? 'warn' : 'bad'} detail={`${approvedQ} 条已启用 / ${totalQ} 条总计`} />
                  <KpiBox label="LLM 效率" value={`${data?.summary.llmToday ?? 0}次`} target={`< ${settingsDraft?.llmDayLimit ?? 2000}`} status={(data?.summary.llmToday ?? 0) < (settingsDraft?.llmDayLimit ?? 2000) ? 'good' : 'warn'} detail={`日限额 ${settingsDraft?.llmDayLimit ?? 2000}`} />
                  <KpiBox label="待处理审核" value={`${openReviews.length}条`} target="< 20" status={openReviews.length < 20 ? 'good' : openReviews.length < 50 ? 'warn' : 'bad'} detail={`总计 ${total} 条审核记录`} />
                </>
              )
            })()}
          </div>
        </section>

        <div className="operations-grid" style={{ gridTemplateColumns: '1fr' }}>
          <SandboxPanel
            simText={simText}
            simChannel={simChannel}
            mentionedBot={mentionedBot}
            simResult={simResult}
            onText={setSimText}
            onChannel={setSimChannel}
            onMentioned={setMentionedBot}
            onRun={() => void simulateMessage()}
          />
        </div>

        <section id="knowledge" className="panel">
          <div className="section-head">
            <div>
              <h2>知识库 <span>确认后才会用于群内回答</span></h2>
              <p>支持手填资料、网页链接和文件上传。系统也会从群聊中自动推荐知识条目。</p>
            </div>
          </div>
          <div className="knowledge-tools">
            <label>
              标题
              <input value={knowledgeTitle} onChange={(event) => setKnowledgeTitle(event.target.value)} />
            </label>
            <label>
              手填资料
              <textarea value={knowledgeText} onChange={(event) => setKnowledgeText(event.target.value)} rows={5} />
            </label>
            <button className="primary-button" type="button" onClick={() => void addKnowledgeText()}>
              <BookOpenCheck size={16} />
              整理资料
            </button>
            <label>
              网页链接
              <input value={urlValue} onChange={(event) => setUrlValue(event.target.value)} placeholder="https://..." />
            </label>
            <button type="button" onClick={() => void addKnowledgeUrl()}>
              <Database size={16} />
              读取网页
            </button>
            <label>
              Twitter/X 链接
              <input value={twitterUrl} onChange={(event) => setTwitterUrl(event.target.value)} placeholder="https://x.com/用户/status/..." />
            </label>
            <button type="button" onClick={() => void addKnowledgeTwitter()}>
              <MessageSquareText size={16} />
              读取推文
            </button>
            <label>
              白皮书链接
              <input value={whitepaperUrl} onChange={(event) => setWhitepaperUrl(event.target.value)} placeholder="https://...whitepaper.pdf" />
            </label>
            <button type="button" onClick={() => void addKnowledgeWhitepaper()}>
              <BookOpenCheck size={16} />
              读取白皮书
            </button>
            <label className="file-picker">
              <FileUp size={16} />
              上传文件
              <input type="file" accept=".txt,.md,.pdf,.docx" onChange={(event) => void uploadFile(event.target.files?.[0] ?? null)} />
            </label>
          </div>
          <div className="knowledge-list">
            {pendingKnowledge.length ? (
              pendingKnowledge.map((entry) => {
                const draft = editingKnowledge[entry.id] ?? entry
                const editing = Boolean(editingKnowledge[entry.id])
                return (
                  <article className="knowledge-row" key={entry.id}>
                    <div className="knowledge-edit">
                      {editing ? (
                        <>
                          <input
                            value={draft.question}
                            onChange={(event) =>
                              setEditingKnowledge((current) => ({ ...current, [entry.id]: { ...draft, question: event.target.value } }))
                            }
                          />
                          <textarea
                            value={draft.answer}
                            rows={3}
                            onChange={(event) =>
                              setEditingKnowledge((current) => ({ ...current, [entry.id]: { ...draft, answer: event.target.value } }))
                            }
                          />
                        </>
                      ) : (
                        <>
                          <strong>{entry.question}</strong>
                          <p>{entry.answer}</p>
                        </>
                      )}
                    </div>
                    <div className="row-actions">
                      {editing ? (
                        <button type="button" onClick={() => void saveKnowledgeEntry(draft)}>保存</button>
                      ) : (
                        <button type="button" onClick={() => setEditingKnowledge((current) => ({ ...current, [entry.id]: entry }))}>编辑</button>
                      )}
                      <button type="button" onClick={() => void setKnowledgeStatus(entry.id, 'approve')}><Check size={15} />启用</button>
                      <button type="button" onClick={() => void setKnowledgeStatus(entry.id, 'reject')}><X size={15} />驳回</button>
                    </div>
                  </article>
                )
              })
            ) : (
              <EmptyState text="暂无待确认知识条目。" />
            )}
          </div>
        </section>

        <section id="experiences" className="panel">
          <div className="section-head">
            <div>
              <h2>经验库 <span>{suggestedExperiences.length} 条建议</span></h2>
              <p>管理员确认广告后，系统会沉淀经验建议。Agent 也会主动建议新规则。</p>
            </div>
          </div>
          <div className="knowledge-list">
            {suggestedExperiences.length ? (
              suggestedExperiences.map((item) => (
                <article className="knowledge-row" key={item.id}>
                  <div>
                    <strong>{item.category}</strong>
                    <p>{item.pattern}</p>
                    <small>建议动作：{item.action}</small>
                  </div>
                  <div className="row-actions">
                    <button type="button" onClick={() => void setExperienceStatus(item.id, 'approved')}><Check size={15} />确认</button>
                    <button type="button" onClick={() => void setExperienceStatus(item.id, 'rejected')}><X size={15} />忽略</button>
                  </div>
                </article>
              ))
            ) : (
              <EmptyState text="暂无新的经验建议。" />
            )}
          </div>
        </section>

        <section id="agent-log" className="panel">
          <div className="section-head">
            <div>
              <h2>Agent 决策日志 <span>最近 {agentDecisions.length} 条</span></h2>
              <p>记录 Agent 每次决策的工具调用、推理步骤和结果。</p>
            </div>
            <button className="secondary-button" type="button" onClick={() => void loadAgentDecisions()}>
              <RefreshCw size={14} /> 刷新
            </button>
          </div>
          {agentDecisions.length ? (
            <div className="agent-log-list" style={{ display: 'grid', gap: 8 }}>
              {agentDecisions.slice(0, 20).map((decision) => (
                <article key={decision.id} className="knowledge-row">
                  <div>
                    <div className="row-meta" style={{ marginBottom: 6 }}>
                      <span>#{decision.message_row_id}</span>
                      <span className="risk-chip">{decision.decision}</span>
                      <span>{Math.round(decision.confidence * 100)}%</span>
                      <span>{decision.latency_ms}ms</span>
                    </div>
                    <p style={{ fontSize: 13, margin: 0 }}>
                      {parseJsonArray(decision.reasoning_steps).join(' → ') || '无推理步骤'}
                    </p>
                    <small>工具：{parseJsonArray(decision.tools_called).join(', ') || '无'}</small>
                  </div>
                  <small>{new Date(decision.created_at).toLocaleString()}</small>
                </article>
              ))}
            </div>
          ) : (
            <EmptyState text="暂无 Agent 决策记录。发送灰区消息后将自动记录。" />
          )}
        </section>

        <section id="tool-logs" className="panel">
          <div className="section-head">
            <div>
              <h2>工具调用日志 <span>最近 {toolLogs.length} 条</span></h2>
              <p>Agent 调用的每个工具都有完整记录。输入参数、输出摘要、耗时、是否成功。</p>
            </div>
            <button className="secondary-button" type="button" onClick={() => void loadToolLogs()}>
              <RefreshCw size={14} /> 刷新
            </button>
          </div>
          {toolLogs.length ? (
            <div style={{ display: 'grid', gap: 6 }}>
              {toolLogs.slice(0, 30).map((log) => (
                <article key={log.id} className="knowledge-row" style={{ gridTemplateColumns: '140px minmax(0, 1fr) auto' }}>
                  <div className="row-meta" style={{ gap: 4, flexWrap: 'wrap' }}>
                    <span>{log.tool_name}</span>
                    <span className={log.success ? '' : 'risk-chip'}>{log.success ? '成功' : '失败'}</span>
                    <span style={{ fontSize: 11, color: '#94a3b8' }}>{log.duration_ms}ms</span>
                  </div>
                  <div>
                    <p style={{ fontSize: 12, margin: 0, color: '#475569' }}>
                      {tryParseJson(log.input_params).slice(0, 150)}{' → '}
                      {tryParseJson(log.output_summary).slice(0, 100)}
                    </p>
                  </div>
                  <small style={{ color: '#94a3b8' }}>{new Date(log.created_at + 'Z').toLocaleTimeString()}</small>
                </article>
              ))}
            </div>
          ) : (
            <EmptyState text="暂无工具调用记录。Agent 调用工具后将自动记录。" />
          )}
        </section>

        <section id="service" className="panel">
          <div className="section-head">
            <div>
              <h2>客服服务 <span>{serviceMetrics?.openTickets ?? 0} 个待处理工单</span></h2>
              <p>会话管理、工单追踪、满意度监控。意图分类驱动差异化服务策略。</p>
            </div>
            <button className="secondary-button" type="button" onClick={() => { void loadServiceMetrics(); void loadTickets(); }}>
              <RefreshCw size={14} /> 刷新
            </button>
          </div>

          {/* Service KPIs */}
          {serviceMetrics ? (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 12, marginBottom: 16 }}>
              <KpiBox label="总会话数" value={`${serviceMetrics.totalSessions}`} target="-" status="good" detail={`活跃 ${serviceMetrics.activeSessions}`} />
              <KpiBox label="待处理工单" value={`${serviceMetrics.openTickets}`} target="< 10" status={serviceMetrics.openTickets < 10 ? 'good' : serviceMetrics.openTickets < 20 ? 'warn' : 'bad'} detail={`今日解决 ${serviceMetrics.resolvedToday}`} />
              <KpiBox label="满意度" value={`${serviceMetrics.satisfactionRate}%`} target="> 80%" status={serviceMetrics.satisfactionRate >= 80 ? 'good' : serviceMetrics.satisfactionRate >= 50 ? 'warn' : 'bad'} detail={`近7天反馈`} />
              <KpiBox label="平均解决时间" value={`${serviceMetrics.avgResolutionMinutes}分钟`} target="< 30min" status={serviceMetrics.avgResolutionMinutes < 30 ? 'good' : serviceMetrics.avgResolutionMinutes < 60 ? 'warn' : 'bad'} detail={`已解决工单`} />
            </div>
          ) : null}

          {/* Intent Distribution */}
          {serviceMetrics?.intentDistribution ? (
            <div className="charts-row" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 16 }}>
              <div className="panel" style={{ padding: 12 }}>
                <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>意图分布</h3>
                {Object.entries(serviceMetrics.intentDistribution).length > 0 ? (
                  <div style={{ display: 'flex', alignItems: 'end', gap: 8, height: 80 }}>
                    {Object.entries(serviceMetrics.intentDistribution).map(([intent, count]) => {
                      const max = Math.max(...Object.values(serviceMetrics.intentDistribution), 1)
                      const labels: Record<string, string> = { pre_sale: '售前', post_sale: '售后', technical: '技术', complaint: '投诉', chitchat: '闲聊' }
                      const colors: Record<string, string> = { pre_sale: '#2563eb', post_sale: '#f97316', technical: '#8b5cf6', complaint: '#ef4444', chitchat: '#94a3b8' }
                      return (
                        <div key={intent} style={{ flex: 1, textAlign: 'center' }}>
                          <small style={{ fontSize: 10 }}>{count}</small>
                          <div style={{ height: `${(count / max) * 60}px`, background: colors[intent] ?? '#cbd5e1', borderRadius: '3px 3px 0 0', opacity: 0.7, margin: '2px 0' }} />
                          <small style={{ fontSize: 10, color: '#64748b' }}>{labels[intent] ?? intent}</small>
                        </div>
                      )
                    })}
                  </div>
                ) : <EmptyState text="暂无意图数据" />}
              </div>

              {/* Top Unanswered Questions */}
              <div className="panel" style={{ padding: 12 }}>
                <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>高频未解决问题</h3>
                {serviceMetrics.topUnansweredQuestions?.length > 0 ? (
                  <div style={{ display: 'grid', gap: 4 }}>
                    {serviceMetrics.topUnansweredQuestions.slice(0, 5).map((q, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 0', borderBottom: '1px solid #f1f5f9' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 300 }}>{q.question}</span>
                        <span style={{ color: '#ef4444', fontWeight: 600 }}>×{q.count}</span>
                      </div>
                    ))}
                  </div>
                ) : <EmptyState text="暂无高频未解决问题" />}
              </div>
            </div>
          ) : null}

          {/* Ticket List */}
          <h3 style={{ fontSize: 14, margin: '0 0 8px' }}>工单列表</h3>
          <div className="knowledge-list">
            {tickets.length ? (
              tickets.slice(0, 15).map((ticket) => (
                <article className="knowledge-row" key={ticket.id}>
                  <div>
                    <div className="row-meta" style={{ marginBottom: 4 }}>
                      <span>#{ticket.id}</span>
                      <span className="risk-chip">{intentLabel(ticket.intent)}</span>
                      <span style={{ color: ticket.status === 'open' ? '#ef4444' : ticket.status === 'in_progress' ? '#f97316' : '#16a34a' }}>{ticket.status}</span>
                    </div>
                    <p style={{ fontSize: 13, margin: '4px 0' }}>{ticket.question}</p>
                    <small>用户：{ticket.username ?? 'unknown'} · {new Date(ticket.created_at).toLocaleString()}</small>
                    {ticket.resolution ? <small style={{ display: 'block', color: '#16a34a' }}>已回复：{ticket.resolution.slice(0, 100)}</small> : null}
                  </div>
                  <div className="row-actions">
                    {ticket.status !== 'resolved' && ticket.status !== 'closed' ? (
                      <button type="button" onClick={() => void resolveTicketApi(ticket.id)}>回复</button>
                    ) : null}
                  </div>
                </article>
              ))
            ) : (
              <EmptyState text="暂无工单" />
            )}
          </div>
        </section>

        <section id="strategy" className="panel">
          <div className="section-head">
            <div>
              <h2>策略配置</h2>
              <p>调整 Agent 的回复风格、话术模板和升级规则。修改即时生效，无需重启。</p>
            </div>
          </div>
          <div className="settings-grid">
            <ConfigField label="回复风格" value={strategyConfig.replyStyle ?? 'warm'} onChange={(v) => void saveConfigItem('replyStyle', v)} type="select" options={[{v:'warm',l:'亲和'},{v:'professional',l:'专业'},{v:'casual',l:'轻松'}]} />
            <ConfigField label="问候语模板" value={strategyConfig.greetingTemplate ?? ''} onChange={(v) => void saveConfigItem('greetingTemplate', v)} />
            <ConfigField label="未知问题模板" value={strategyConfig.unknownTemplate ?? ''} onChange={(v) => void saveConfigItem('unknownTemplate', v)} />
            <ConfigField label="投诉安抚模板" value={strategyConfig.complaintTemplate ?? ''} onChange={(v) => void saveConfigItem('complaintTemplate', v)} />
            <ConfigField label="升级触发关键词" value={strategyConfig.escalationKeywords ?? ''} onChange={(v) => void saveConfigItem('escalationKeywords', v)} />
            <ConfigField label="自动回复问候" value={strategyConfig.autoReplyGreeting ?? 'true'} onChange={(v) => void saveConfigItem('autoReplyGreeting', v)} type="select" options={[{v:'true',l:'开启'},{v:'false',l:'关闭'}]} />
          </div>
          <div className="settings-block" style={{ marginTop: 16 }}>
            <h3>回复人设 (System Prompt)</h3>
            <label>
              <textarea
                rows={6}
                value={strategyConfig.replyPersona ?? ''}
                onChange={(event) => void saveConfigItem('replyPersona', event.target.value)}
                style={{ fontFamily: 'monospace', fontSize: 13 }}
              />
            </label>
            <small style={{ color: '#94a3b8', marginTop: 4, display: 'block' }}>这是 Agent 的核心人格设定。修改后所有 @回复 立即生效。</small>
          </div>
        </section>

        {settingsDraft ? (
          <SettingsPanel settings={settingsDraft} onChange={setSettingsDraft} onSave={() => void saveSettings()} />
        ) : (
          <section className="panel"><EmptyState text="没有找到群规则。" /></section>
        )}
      </section>
    </main>
  )
}

function Metric({ icon, label, value, meta, tone }: { icon: ReactNode; label: string; value: number; meta: string; tone?: 'amber' | 'red' | 'blue' | 'green' }) {
  return (
    <article className={`metric ${tone ?? ''}`}>
      <span>{icon}</span>
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
        <small>{meta}</small>
      </div>
    </article>
  )
}

function ChartPanel({ title, data, color }: { title: string; data: Array<{ label: string; value: number }>; color: string }) {
  const max = Math.max(...data.map((d) => d.value), 1)
  return (
    <div className="panel">
      <div className="section-head">
        <h2 style={{ fontSize: 16 }}>{title}</h2>
      </div>
      <div style={{ display: 'flex', alignItems: 'end', gap: 4, height: 120, padding: '0 4px' }}>
        {data.map((d, i) => (
          <div key={i} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
            <small style={{ fontSize: 10, color: '#66758a' }}>{d.value}</small>
            <div
              style={{
                width: '100%',
                height: `${Math.max((d.value / max) * 90, 2)}px`,
                background: color,
                borderRadius: '3px 3px 0 0',
                opacity: 0.75,
              }}
            />
            <small style={{ fontSize: 9, color: '#94a3b8' }}>{d.label}</small>
          </div>
        ))}
      </div>
    </div>
  )
}

function SandboxPanel({
  simText,
  simChannel,
  mentionedBot,
  simResult,
  onText,
  onChannel,
  onMentioned,
  onRun,
}: {
  simText: string
  simChannel: string
  mentionedBot: boolean
  simResult: SimResult | null
  onText: (value: string) => void
  onChannel: (value: string) => void
  onMentioned: (value: boolean) => void
  onRun: () => void
}) {
  return (
    <section id="sandbox" className="panel">
      <div className="section-head">
        <div>
          <h2>消息沙盒 <span>只模拟，不执行群操作</span></h2>
          <p>验证广告规则、Agent 决策、问答触发和 LLM 额度保护。支持 Web3 和通用场景。</p>
        </div>
      </div>
      <div className="form-grid compact">
        <label>
          平台
          <select value="telegram" disabled><option>Telegram</option></select>
        </label>
        <label>
          频道 ID
          <input value={simChannel} onChange={(event) => onChannel(event.target.value)} />
        </label>
        <label className="checkbox-row form-check">
          <input type="checkbox" checked={mentionedBot} onChange={(event) => onMentioned(event.target.checked)} />
          @ 机器人
        </label>
      </div>
      <textarea value={simText} onChange={(event) => onText(event.target.value)} rows={5} maxLength={2000} />
      <div className="sim-footer"><span>{simText.length}/2000</span></div>
      <button className="primary-button full-button" type="button" onClick={onRun}><Send size={16} />运行判断</button>
      {simResult ? (
        <div className={`result-box ${simResult.routing.decision === 'review_ad' ? 'danger' : ''}`}>
          <strong>结果：{decisionText(simResult.routing.decision)}</strong>
          <span>风险：{simResult.routing.risk}</span>
          <span>是否调用 LLM：{simResult.routing.shouldUseLlm ? '是' : '否'}</span>
          {simResult.agentUsed !== undefined ? <span>Agent 决策：{simResult.agentUsed ? '是' : '否（规则直判）'}</span> : null}
          {simResult.agentReasoning ? <span>Agent 推理：{simResult.agentReasoning}</span> : null}
          {simResult.classification ? <span>判定：{simResult.classification.category}，{Math.round(simResult.classification.confidence * 100)}%</span> : null}
          {simResult.answer ? <span>回答：{simResult.answer.answer}</span> : null}
          <span>原因：{simResult.routing.reasons.join('、') || '无'}</span>
        </div>
      ) : null}
      <div className="sample-row">
        {sampleMessages.map((sample) => (
          <button key={sample} type="button" onClick={() => onText(sample)}>{sample}</button>
        ))}
      </div>
    </section>
  )
}

function SettingsPanel({ settings, onChange, onSave }: { settings: GroupSettings; onChange: (next: GroupSettings) => void; onSave: () => void }) {
  return (
    <section id="settings" className="panel">
      <div className="section-head">
        <div>
          <h2>规则设置</h2>
          <p>模板：{settings.template === 'web3' ? 'Web3 社群（含钱包/合约/空投检测）' : '通用群管'}</p>
        </div>
        <button className="primary-button" type="button" onClick={onSave}><Settings size={16} />保存规则</button>
      </div>
      <div className="settings-block">
        <h3>群组与身份</h3>
        <div className="settings-grid">
          <TextField label="群名称" value={settings.title} onChange={(title) => onChange({ ...settings, title })} />
          <TextField label="审核群 Chat ID" value={settings.reviewGroupChatId} onChange={(value) => onChange({ ...settings, reviewGroupChatId: value })} />
          <TextField label="问答频道 ID" value={settings.qaChannelIds.join(', ')} onChange={(value) => onChange({ ...settings, qaChannelIds: splitList(value) })} />
          <TextField label="允许推广频道 ID" value={settings.allowedPromotionChannelIds.join(', ')} onChange={(value) => onChange({ ...settings, allowedPromotionChannelIds: splitList(value) })} />
          <TextField label="官方账号 ID" value={settings.officialUserIds.join(', ')} onChange={(value) => onChange({ ...settings, officialUserIds: splitList(value) })} />
          <TextField label="管理员 ID" value={settings.adminUserIds.join(', ')} onChange={(value) => onChange({ ...settings, adminUserIds: splitList(value) })} />
          <TextField label="白名单用户 ID" value={settings.whitelistUserIds.join(', ')} onChange={(value) => onChange({ ...settings, whitelistUserIds: splitList(value) })} />
        </div>
      </div>
      <div className="settings-block">
        <h3>广告规则</h3>
        <div className="settings-grid">
          <TextField label="白名单域名" value={settings.whitelistDomains.join(', ')} onChange={(value) => onChange({ ...settings, whitelistDomains: splitList(value) })} />
          <TextField label="黑名单域名" value={settings.blockedDomains.join(', ')} onChange={(value) => onChange({ ...settings, blockedDomains: splitList(value) })} />
          <TextField label="黑名单关键词" value={settings.blockedKeywords.join(', ')} onChange={(value) => onChange({ ...settings, blockedKeywords: splitList(value) })} />
          <TextField label="软广话术" value={settings.softAdPhrases.join(', ')} onChange={(value) => onChange({ ...settings, softAdPhrases: splitList(value) })} />
          <label>
            严格程度
            <select value={settings.strictness} onChange={(event) => onChange({ ...settings, strictness: event.target.value as GroupSettings['strictness'] })}>
              <option value="quiet">宽松</option>
              <option value="normal">正常</option>
              <option value="strict">严格</option>
            </select>
          </label>
          <label className="checkbox-row form-check">
            <input type="checkbox" checked={settings.autoDeleteEnabled} onChange={(event) => onChange({ ...settings, autoDeleteEnabled: event.target.checked })} />
            开启高风险自动删除
          </label>
        </div>
      </div>
      <div id="limits" className="settings-block">
        <h3>问答与额度</h3>
        <div className="settings-grid">
          <NumberField label="高峰阈值 / 分钟" value={settings.highTrafficMessagesPerMinute} onChange={(value) => onChange({ ...settings, highTrafficMessagesPerMinute: value })} />
          <NumberField label="LLM 每分钟上限" value={settings.llmMinuteLimit} onChange={(value) => onChange({ ...settings, llmMinuteLimit: value })} />
          <NumberField label="LLM 每小时上限" value={settings.llmHourLimit} onChange={(value) => onChange({ ...settings, llmHourLimit: value })} />
          <NumberField label="LLM 每日上限" value={settings.llmDayLimit} onChange={(value) => onChange({ ...settings, llmDayLimit: value })} />
          <label className="checkbox-row form-check">
            <input type="checkbox" checked={settings.qaAutoReplyEnabled} onChange={(event) => onChange({ ...settings, qaAutoReplyEnabled: event.target.checked })} />
            问答频道自动回答
          </label>
          <label>
            没有答案时
            <select value={settings.unknownAnswerMode} onChange={(event) => onChange({ ...settings, unknownAnswerMode: event.target.value as GroupSettings['unknownAnswerMode'] })}>
              <option value="say_unknown">明确说明资料里没有</option>
              <option value="admin_review">进入管理员补充</option>
            </select>
          </label>
        </div>
      </div>
    </section>
  )
}

function TextField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label>
      {label}
      <input value={value} onChange={(event) => onChange(event.target.value)} />
    </label>
  )
}

function ConfigField({ label, value, onChange, type, options }: { label: string; value: string; onChange: (v: string) => void; type?: string; options?: Array<{v:string;l:string}> }) {
  return (
    <label>
      {label}
      {type === 'select' && options ? (
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map(o => <option key={o.v} value={o.v}>{o.l}</option>)}
        </select>
      ) : (
        <input value={value} onChange={(e) => onChange(e.target.value)} />
      )}
    </label>
  )
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <label>
      {label}
      <input type="number" value={value} onChange={(event) => onChange(Number(event.target.value))} />
    </label>
  )
}

function EmptyState({ text }: { text: string }) {
  return <div className="empty-state">{text}</div>
}

function intentLabel(intent: string) {
  const map: Record<string, string> = {
    pre_sale: '售前咨询',
    post_sale: '售后支持',
    technical: '技术问题',
    complaint: '投诉建议',
    chitchat: '闲聊',
  }
  return map[intent] ?? intent
}

function splitList(value: string) {
  return value.split(',').map((item) => item.trim()).filter(Boolean)
}

function parseTags(tagsJson: string) {
  try {
    const parsed = JSON.parse(tagsJson)
    return Array.isArray(parsed) ? parsed.map(String) : []
  } catch {
    return []
  }
}

function parseJsonArray(value: string) {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function tryParseJson(value: string) {
  try {
    const parsed = JSON.parse(value)
    if (typeof parsed === 'string') return parsed
    return JSON.stringify(parsed).slice(0, 200)
  } catch {
    return value.slice(0, 200)
  }
}

function decisionText(decision: string) {
  const map: Record<string, string> = {
    allow: '放行',
    review_ad: '进入审核',
    llm_ad_check: 'Agent 判断中',
    qa_answer: '知识库回答',
    qa_deferred: '问答降级',
    ignore: '忽略',
  }
  return map[decision] ?? decision
}

function KpiBox({ label, value, target, status, detail }: { label: string; value: string; target: string; status: 'good' | 'warn' | 'bad'; detail: string }) {
  const colors = { good: { bg: '#f0fdf4', border: '#bbf7d0', text: '#16a34a' }, warn: { bg: '#fefce8', border: '#fef08a', text: '#ca8a04' }, bad: { bg: '#fef2f2', border: '#fecaca', text: '#dc2626' } }
  const c = colors[status]
  return (
    <div style={{ padding: 14, background: c.bg, borderRadius: 8, border: `1px solid ${c.border}` }}>
      <small style={{ color: '#64748b', fontSize: 12 }}>{label}</small>
      <strong style={{ display: 'block', fontSize: 24, margin: '4px 0', color: c.text }}>{value}</strong>
      <small style={{ color: '#94a3b8', fontSize: 11 }}>目标：{target}</small>
      <small style={{ display: 'block', color: '#64748b', fontSize: 11, marginTop: 2 }}>{detail}</small>
    </div>
  )
}

export default App
