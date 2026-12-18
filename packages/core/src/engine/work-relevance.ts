/**
 * Offline retrieval for short approved corrections. Each row is one shared
 * feature across languages. A qualifier can strengthen a topic, but "amount"
 * and "total" alone should never select a previous task. Unknown project names
 * can still match literally. Requests and note vectors stay local to the scan.
 */
const topics = [
  'supplier|suppliers|vendor|vendors|供应商|供货商|供方|厂商',
  'procurement|purchasing|采购|采买|进货',
  'contract|contracts|合同|合约',
  'purchase order|purchase orders|订单|订货单|采购单',
  'quotation|quotations|quote|quotes|询价|报价|比价|报盘',
  'freight|shipping|postage|carriage|delivery charges|delivery fee|运输费|运费|邮费|货运费|配送费|物流费|送货费|运杂费',
  'packing|packaging|包装|打包费',
  'invoice|invoices|invoicing|发票|开票|票据',
  'tax|taxes|vat|税费|税额|税率|含税|未税|增值税',
  'discount|discounts|rebate|折扣|优惠|折让|返利',
  'exchange rate|exchange rates|currency conversion|汇率|币种换算|外汇牌价',
  'refund|refunds|退款|退费',
  'reimbursement|expense claim|报销|差旅费',
  'inventory|stocktaking|stocktake|stock level|stock levels|存货|库存|盘点|盘库|出入库',
  'returns|returned goods|material return|material returns|退料|退库|退货',
  'material issue|material usage|领料|领用|耗材用量',
  'warehouse|warehouses|仓库|库房',
  'cabinet|cabinets|enclosure|enclosures|控制柜|机柜|电柜|箱柜|柜体|配电柜|配电箱',
  'chassis|computer case|机箱|机壳',
  'coating|painting|powder coat|powder coating|喷涂|涂装|喷粉|喷塑|喷漆|表面喷粉',
  'steel sheet|sheet metal|钣金|金属薄板|钢板',
  'dimensions|measurements|dimension|尺码|尺寸|长宽高',
  'volume|capacity|容积|体积|容量',
  'surface area|表面积|展开面积',
  'repair|maintenance|repairs|维修|检修|保养',
  'drawing|drawings|cad|图纸|工程图|制图',
  'battery|batteries|电池|电芯',
  'charging|recharging|充电|停充',
  'timezone|timezones|time zone|time zones|时区|当地时间|本地时间',
  'calendar|日历|行事历',
  'schedule|scheduling|timetable|日程|排期|进度表',
  'meeting|meetings|conference call|会议|例会|开会',
  'minutes of meeting|meeting minutes|会议纪要|会议记录|例会摘要',
  'deadline|deadlines|due date|due dates|截止时间|截至日期|截止日期|到期日|最后期限',
  'mailbox|inbox|收件箱|邮箱',
  'email|emails|e mail|电子邮件|邮件|电邮',
  'attachment|attachments|附件|随附文件',
  'recipient|recipients|addressee|收件人|接收人',
  'citation|citations|references|bibliography|引文|参考文献|引用来源|参考资料',
  'deduplication|deduplicate|dedupe|duplicates|重复记录|重复行|重复项|去重|查重',
  'missing values|nulls|null values|blank cells|空值|空白格|缺失值|空单元格',
  'conversion factor|unit conversion|单位换算|换算单位|计量单位',
  'redaction|redact|masking|anonymize|anonymization|脱敏|匿名化|打码|遮盖',
  'personal data|personal information|pii|个人信息|个人资料|隐私数据',
  'credential|credentials|secrets|api key|api keys|令牌|口令|密钥|凭据',
  'permission|permissions|authorization|access control|权限|授权|访问控制',
  'browser|browsers|浏览器|网页浏览',
  'redirect|redirects|redirection|重定向|页面跳转',
  'pagination|paging|分页|翻页',
  'timeout|timeouts|timed out|超时|逾时',
  'retry|retries|retrying|重试|再试',
  'cache|caches|caching|缓存|快取',
  'template|templates|模板|模版|样板',
  'release|releases|发版|发布',
  'database|databases|数据库|资料库',
  'schema migration|migrations|migration|数据迁移|迁移',
  'rollback|roll back|revert|回滚|回退|撤回变更',
  'branch|branches|分支',
  'merge|merging|合并代码|合并分支|代码合并',
  'conflict|conflicts|冲突',
  'unit test|unit tests|单测|单元测试',
  'regression|regressions|回归测试|回归用例',
  'deployment|deploy|deploying|部署|上线',
  'build|builds|compile|compilation|编译|构建',
  'backup|backups|back up|备份|备援',
  'password|passwords|密码|登录口令',
]
const qualifiers = [
  'price|prices|pricing|cost|costs|charges|fee|fees|成本|费用|价格|单价|总价|金额|计价|价钱|造价|花费',
  'void|voided|cancelled|canceled|reversed|invalid|撤销|已撤|作废|无效|冲销',
  'posted|过账|已入账',
  'limit|limits|cap|quota|threshold|限额|上限|超限|阈值|额度',
  'budget|budgeting|预算|经费',
  'duration|elapsed time|耗时|时长',
  'quantity|quantities|count|counts|数量|数目|件数',
  'date|dates|日期|年月日',
  'version|versions|revision|版本|修订版',
  'failure|failures|error|errors|failed|失败|报错|错误',
]
const stopWords = new Set(('this that from them they with have only before after about their your what when where which ' +
  'must should shall would could make take keep need want please always never using while just into every first last then current ' +
  'include exclude included excluded again check review verify validate read calculate compare total totals update updated new ' +
  'report reports create export generate document documents file files table tables sheet sheets spreadsheet data columns rows original ' +
  'word excel powerpoint pdf pptx docx xlsx html csv markdown summary summarize list show find give save write send explain ' +
  'help analyze analyse details previous latest process apply note notes follow following certain required').split(' '))

// Vocabulary entries contain literal words and spaces. Prefer the longest phrase
// so "meeting minutes" is one signal, not two independent votes.
const aliases = new Map<string, string>()
for (const [prefix, groups] of [['topic', topics], ['qualifier', qualifiers]] as const) {
  for (const group of groups) {
    const terms = group.split('|')
    for (const term of terms) aliases.set(term, prefix + ':' + terms[0])
  }
}
const lexicon = new RegExp([...aliases.keys()].sort((a, b) => b.length - a.length)
  .map(term => /^[a-z]/.test(term) ? '\\b' + term + '\\b' : term).join('|'), 'gu')
const boilerplate = /导出|输出|生成|请用|请帮|帮我|给我|报告|检查|核对|核查|核算|复核|确认|文件|原始|重新|查阅|查看|比较|任务|需要|合计|汇总|统计|计算|整理|表格|文档|工作表|更新|数据|明细|清单|结果|是否|按照|根据|要求|注意|处理|内容|以上|所有|本次|上次|有效|计入|不要|排除|分别|包括|使用|之前|之后|进行|相关|提供|分析|情况|记录|重复|再次|查询|一下|如何|怎么|怎样|问题|帮忙|看下|查下|算算|多少|这次|这批|最新|当前|复算|查找|有关|提取/gu
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u

type Vector = Map<string, number>
function vector(text: string): Vector {
  const out: Vector = new Map()
  const normalized = text.replace(/https?:\/\/[^\s<>，。！？、；]+/giu, ' ').normalize('NFKC').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
  const rest = normalized.replace(lexicon, word => {
    const key = aliases.get(word)!
    out.set(key, key.startsWith('topic:') ? 3 : 1.5)
    out.set('literal:' + word, 0.75)
    return ' '
  }).replace(boilerplate, ' ').replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu, ' $& ')
  for (const [token] of rest.matchAll(/[\p{L}\p{N}]+/gu)) {
    if (cjk.test(token)) {
      const chars = Array.from(token)
      for (let i = 1; i < chars.length; i++) out.set('pair:' + chars[i - 1] + chars[i], 1)
    } else if (token.length >= 4 && token.length <= 64 && /\p{L}/u.test(token) && !stopWords.has(token)) {
      out.set('word:' + token, 2)
    }
  }
  return out
}

function magnitude(v: Vector) {
  let square = 0
  for (const x of v.values()) square += x * x
  return Math.sqrt(square)
}

type Note = { title: string; text: string }
function concepts(v: Vector) {
  return [...v.keys()].filter(k => k.startsWith('topic:') || k.startsWith('qualifier:'))
}

// Each note may participate in many pairwise checks in the same editor list.
// A weak key avoids extending its lifetime or mixing notes across scans.
const features = new WeakMap<Note, Note & { headings: string[]; all: Set<string> }>()
function subjectOf(note: Note) {
  const previous = features.get(note)
  const { title, text } = note
  if (previous && previous.title === title && previous.text === text) return previous
  const keys = concepts(vector(title))
  const headings = keys.filter(k => k.startsWith('topic:'))
  const result = { title, text, headings, all: new Set([...keys, ...concepts(vector(text))]) }
  features.set(note, result)
  return result
}

/** Conservative topic evidence for an editor to flag a possible conflict.
 * Deciding if two instructions disagree is a separate step. */
export function overlapLesson(a: Note, b: Note) {
  const one = subjectOf(a), two = subjectOf(b)
  if (!one.headings.some(k => two.headings.includes(k))) return false
  if (one.headings.some(k => !two.all.has(k)) && two.headings.some(k => !one.all.has(k))) return false
  let shared = 0
  for (const k of one.all) if (two.all.has(k)) shared++
  return shared >= 2 && shared * 2 >= Math.max(one.all.size, two.all.size)
}

/** Prepare once for a single scan of currently eligible lessons. Higher ranks
 * mean a closer sparse cosine match, with additional weight for title hits. */
export function lessonRanker(request: string) {
  const query = vector(request.slice(0, 32000).split(/<attached_file\b/i, 1)[0]!)
  const norm = magnitude(query)
  const subjects = concepts(query).filter(k => k.startsWith('topic:')).length
  const hasContext = [...query.keys()].some(k => k.startsWith('word:') || k.startsWith('pair:'))
  return (title: string, text: string): number => {
    if (!norm) return 0
    const heading = vector(title)
    const lesson = vector(text)
    for (const [key, weight] of heading) lesson.set(key, weight * 1.5)
    let dot = 0, topics = 0, modifiers = 0, words = 0, pairs = 0
    let headingMatch = false, exactTopic = false, literalHeading = false
    for (const [key, weight] of lesson) {
      const value = query.get(key)
      if (!value) continue
      dot += value * weight
      if (key.startsWith('topic:')) {
        topics++
        if (heading.has(key)) headingMatch = true
      } else if (key.startsWith('qualifier:')) modifiers++
      else if (key.startsWith('word:') || key.startsWith('pair:')) {
        if (heading.has(key)) literalHeading = true
        if (key.startsWith('word:')) words++
        else pairs++
      } else if (aliases.get(key.slice('literal:'.length))?.startsWith('topic:')) exactTopic = true
    }
    const lexical = pairs >= 2 || words >= 2 || (words === 1 && (literalHeading || query.size === 1 || headingMatch))
    // Distinct, unshared subjects on both sides often indicate different tasks,
    // even where they share several broad terms, e.g. vendor quotes for freight
    // versus vendor quotes for coating.
    if (subjects > topics && concepts(heading).some(k => k.startsWith('topic:') && !query.has(k))) return 0
    // A one-topic request can match a title synonym or a precise term in a
    // body. When extra context is present require independent support.
    const focused = subjects === 1 && !hasContext && (headingMatch || exactTopic)
    if (!(lexical || topics > 1 || (topics === 1 && (focused || (headingMatch && modifiers > 0))))) return 0
    return dot / (norm * magnitude(lesson))
  }
}

export function rankLesson(request: string, title: string, text: string): number {
  return lessonRanker(request)(title, text)
}
