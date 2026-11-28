// zh-CN translations for BL-291 Session Affinity & Sticky Cache Engine
export const ZH_AFFINITY: Record<string, string> = {
  'Session affinity (sticky cache)': '会话亲和（提高缓存命中）',
  'Sends a hashed per-chat affinity key so relays keep your conversation and sub-agents on the same upstream cache pool; automatically strips unsupported body fields on 400.':
    '发送单向哈希会话亲和键，让中转站将同一对话及其子智能体路由到同一上游缓存池；遇到 400 未知字段时自动剥离并重试。',
  'Session affinity turned on': '已开启会话亲和',
  'Session affinity turned off': '已关闭会话亲和',
}
