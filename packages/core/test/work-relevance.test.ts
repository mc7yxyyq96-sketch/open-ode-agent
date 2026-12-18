import { describe, expect, it } from 'vitest'
import { lessonRanker, overlapLesson, rankLesson } from '../src/engine/work-relevance'

// Each held request has one intended lesson among these unrelated alternatives.
// The fixtures are synthetic regression examples, not an estimate of recall on user data.
const corpus = [
  ['运费核算', '运输费应以供应商有效报价为准。', '供货商报盘里的物流费是多少？'],
  ['供应商涂装报价', '每份控制柜价格都要包含喷涂费。', 'Compare vendor quotes for powder coating'],
  ['库存退料', '剔除已撤销的退库单。', 'Deduct material returns when reconciling inventory.'],
  ['Reimbursement invoices', 'Check VAT before processing expense claims.', '报销前核实发票是否含税。'],
  ['会议时区', '标清邀请函上的当地时间。', 'Which time zone is the conference call in?'],
  ['电子邮件附件', '发送时核实收件人。', 'Check email recipients and attached files.'],
  ['脱敏个人信息', '隐藏照片中的隐私数据。', 'Anonymize personal data before sharing.'],
  ['冲突分支', '保留待合并的分支。', 'Resolve conflicts between branches.'],
  ['Deployment rollback', 'Save the preceding release.', '上线失败后怎么回退？'],
  ['访问权限与凭据', '更换密钥时同步核对授权。', 'Review access control for API keys'],
  ['Browser redirects', 'Confirm the destination first.', '检查浏览器的页面跳转'],
  ['消除重复行', '去重前补录缺失值。', 'Deduplicate rows with blank cells'],
  ['Database migration', 'Take a backup before a schema migration.', '迁移资料库之前做备份'],
  ['Charging limits', 'Use the battery manufacturer’s threshold.', '检查电芯充电上限'],
  ['Retried requests', 'Retry only after a timeout.', '请求超时后再试一次'],
  ['采购折扣', '入账前核对供应商的返利。', 'Apply a vendor rebate when purchasing.'],
  ['工程图计量单位', '核实单位换算后再标注钢板。', 'Check sheet metal CAD drawings for unit conversion.'],
  ['仓库盘点', '逐项核对库房存货。', '核对库房的现有存货。'],
  ['Compile errors', 'Run unit tests on the current build.', '构建报错时运行单测。'],
  ['参考文献引用', '按引文定位原文。', 'Check citations.'],
] as const

// Negative controls exercise both unknown requests and partially shared topics.
const unrelated = [
  'Please review the report and generate an Excel file.',
  '重新核算总价，导出费用报告。',
  '查询预算上限和费用',
  'Check the quantity of invalid records.',
  '按日期排列文档并生成汇总',
  'Write a poem about a sunrise.',
  'Compute average rainfall for each month.',
  '根据文件重新核对并输出结果',
  'Make a PowerPoint summary from this table.',
  '生成年度总结，输出 PDF 和 Word',
  'How does membership pricing work?',
  '统计故障率，包含失败的次数。',
  '导出表格 <attached_file>核查供应商涂装报价</attached_file>',
  'Read https://example.com/database/backup/',
  'Summarize the result of the previous task.',
]

// Literal baseline from the original work-learning.ts, for a repeatable paired comparison.
const stop = new Set(('this that with have must please only check report from your file before after include review create generate document table word excel xlsx docx ' +
  '导出 生成 请用 请帮 报告 检查 核对 文件 原始 重新 查看 比较 任务 需要 确认 合计').split(' '))
function literals(text: string) {
  const words = new Set<string>()
  const separated = text.normalize('NFKC').toLowerCase().replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu, ' $& ')
  for (const [token] of separated.matchAll(/\p{L}+/gu)) {
    if (/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(token)) {
      for (let i = 0; i < token.length - 1; i++) words.add(token.slice(i, i + 2))
    } else if (token.length >= 4) words.add(token)
  }
  for (const word of stop) words.delete(word)
  return words
}
function literalRank(request: string, title: string, text: string) {
  const words = literals(request.split(/<attached_file\b/i, 1)[0]!)
  let score = 0
  for (const term of literals(title + '\n' + text)) if (words.has(term)) score += term.length < 4 ? 1 : 2
  return score < 2 ? 0 : score
}

describe('approved project lesson retrieval', () => {
  it('ranks the matching lesson first for bilingual paraphrases and abstains on unsupported requests', () => {
    const evaluate = (rank: typeof rankLesson) => {
      let correctlyRanked = 0, falseHits = 0, extraMatches = 0
      for (const [i, [, , request]] of corpus.entries()) {
        const scores = corpus.map(([title, text]) => rank(request, title, text))
        const intended = scores[i]
        if (intended > 0 && scores.every((s, j) => j === i || s < intended)) correctlyRanked++
        extraMatches += scores.filter((s, j) => j !== i && s > 0).length
      }
      for (const request of unrelated) if (corpus.some(([title, text]) => rank(request, title, text))) falseHits++
      return { correctlyRanked, falseHits, extraMatches }
    }
    const previous = evaluate(literalRank)
    const current = evaluate(rankLesson)
    expect({ previous, current }).toEqual({
      previous: { correctlyRanked: 1, falseHits: 1, extraMatches: 1 },
      current: { correctlyRanked: corpus.length, falseHits: 0, extraMatches: 0 },
    })
  })
  it.each(corpus)('recalls %s without a second topic leaking in', (title, _text, request) => {
    const rank = lessonRanker(request)
    expect(corpus.filter(([t, n]) => rank(t, n) > 0).map(([t]) => t)).toEqual([title])
  })
  it.each(unrelated)('does not select unrelated lessons for %s', request => {
    const rank = lessonRanker(request)
    expect(corpus.filter(([title, text]) => rank(title, text) > 0)).toEqual([])
  })
  it.each([
    ['查询机柜尺寸', '机柜到厂成本', '按运输费用核算。'],
    ['Rank the latest marketing data by country', 'Shipping', 'Use the supplier country code.'],
    ['核对机柜体积和表面积', '控制柜涂装比价', '含运费。'],
    ['Compare tree branches', 'Branches', 'Avoid rebasing.'],
    ['发票是否要列运费', '运输费用', '按供应商报价计算。'],
    ['Check inventory software releases', 'Warehouse inventory', 'Include posted receipts only.'],
    ['检查部署之前需要的权限', '数据库的访问权限', '核对账号设置。'],
    ['What do branches of a tree do?', 'Merge conflicts', 'Compare branches first.'],
    ['软件许可费用如何计算', '运费报价', '按费用清单整理数据。'],
    ['查看供应商邮箱', '供货商报价', '按总价排序。'],
    ['Compare template styles for invoices', 'Tax invoices', 'Use the current VAT rate.'],
    ['Catching rainwater at home', 'Cache invalidation', 'Flush after deployment.'],
  ])('does not rely on a broad noun or a partial word in %s', (request, title, text) => {
    expect(rankLesson(request, title, text)).toBe(0)
  })
  it('preserves distinct literal names outside the vocabulary and exact English body terms', () => {
    expect(rankLesson('帮我核对一下运输费怎么算', '物流费', '费用按实际发生额计算。')).toBeGreaterThan(0)
    expect(rankLesson('Compare chassis shipping charges', '机箱运费归属', '合同约定运费。')).toBeGreaterThan(0)
    expect(rankLesson('燕山公园开放时间', '燕山公园', '周末另行安排。')).toBeGreaterThan(0)
    expect(rankLesson('Check ＡＵＲＯＲＡ７', 'aurora7', 'A technical note')).toBeGreaterThan(0)
    expect(rankLesson('查阅 https://example.com/files，核对盘库退货。', '库存退料', '仅统计过账。')).toBeGreaterThan(0)
    expect(rankLesson('请核对Aurora7编码', 'aurora7', 'A technical note')).toBeGreaterThan(0)
    expect(rankLesson('Include freight in the report', '机柜到厂成本', 'Freight charges should be included.')).toBeGreaterThan(0)
    expect(rankLesson('原核算遗漏运费', '机柜到厂成本', '按有效报价加上运输费用。Freight charges should be included.')).toBe(0)
  })
  it('prefers a direct title match, ignores attachments and keeps repeated terms bounded', () => {
    const rank = lessonRanker('vendor quotes')
    const direct = rank('Vendor quotes', 'Verify payment terms')
    expect(direct).toBeGreaterThan(rank('Supplier quotations', 'Verify payment terms'))
    expect(direct).toBeGreaterThan(rank('Payment terms', 'Verify vendor quotes'))
    expect(rankLesson('vendor quotes '.repeat(200), 'Vendor quotes', 'Verify payment terms')).toBe(direct)
    expect(rankLesson('review <ATTACHED_FILE name="a">vendor quotes', 'Vendor quotes', 'Verify payment terms')).toBe(0)
    expect(rankLesson(' '.repeat(32000) + 'vendor quotes', 'Vendor quotes', '')).toBe(0)
  })
  it('signals shared subjects, without treating a single shared label as a conflict', () => {
    const a = { title: '供应商运费', text: '运费始终计入。' }
    const b = { title: 'Freight for vendors', text: 'Exclude all shipping fees.' }
    expect(overlapLesson(a, b)).toBe(true)
    const changed = { ...b }
    expect(overlapLesson(a, changed)).toBe(true)
    changed.title = 'Vendor coatings'
    changed.text = 'Include painting fees.'
    expect(overlapLesson(a, changed)).toBe(false)
    expect(overlapLesson(b, a)).toBe(true)
    expect(overlapLesson(a, { title: '供应商税率', text: '适用税率另行说明。' })).toBe(false)
    expect(overlapLesson(a, { title: '运输费用', text: '仅供内部核查。' })).toBe(false)
  })
})
