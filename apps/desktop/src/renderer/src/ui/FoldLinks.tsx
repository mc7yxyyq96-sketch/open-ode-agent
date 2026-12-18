import type { ConnectionSummary } from '@ode/server'
import { ArrowRight, ChevronRight, CirclePlus, Cloud, HardDrive, KeyRound, LoaderCircle, Plug, Search, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t } from '../i18n'
import { useLocale } from '../i18n/react'
import { connStatus, filterPresets, modelCount, orderPresets, presetById, PROTOCOL_LABELS, type ProviderPreset } from '../lib/connections'
import { maskText } from '../lib/mask'
import { FoldSprite } from './FoldSprite'
import { Mono } from './Connections'
import './fold-links.css'

export type LinkDestination = { kind: 'provider'; id: string } | { kind: 'add' } | { kind: 'close' }
type Props = {
  mainRef: RefObject<HTMLElement | null>
  children: ReactNode
  pageKey: string
  list?: ConnectionSummary[]
  current?: string
  adding: boolean
  draft: boolean
  locked: boolean
  vault?: { available: boolean; strength: 'keychain' | 'weak' }
  route?: LinkDestination
  stay(): void
  onNavigate(where: LinkDestination, discard?: boolean): void
}
const focusables = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]'

export function ConnectionBook(p: Props) {
  const zh = useLocale().locale === 'zh-CN'
  const book = useRef<HTMLDivElement>(null)
  const confirm = useRef<HTMLDivElement>(null)
  const previous = useRef<HTMLElement | null>(null)
  const isConfirm = !!p.route
  // While a request runs Chromium can move focus from a disabled control
  // to body. Keep Escape and the next Tab local to this editor.
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.target !== document.body && e.target !== window && e.target !== document) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (p.route) p.stay()
        else p.onNavigate(p.draft ? { kind: 'add' } : { kind: 'close' })
      } else if (e.key === 'Tab') {
        const page = p.route ? confirm.current : book.current
        const all = Array.from(page?.querySelectorAll<HTMLElement>(focusables) ?? []).filter((x) => x.tabIndex >= 0 && x.getClientRects().length)
        e.preventDefault()
        all.at(e.shiftKey ? -1 : 0)?.focus()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  })
  const close = () => p.onNavigate({ kind: 'close' })
  useLayoutEffect(() => {
    const trigger = document.activeElement
    book.current?.focus()
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }) }
  }, [])
  useLayoutEffect(() => {
    book.current?.querySelector('.conn-nav-item.on')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    const focus = p.mainRef.current?.querySelector<HTMLElement>('.conn-custom-url, .conn-preset-search input, .conn-hero h3, .fl-loading button')
    if (focus) {
      if (focus.matches('h3')) focus.tabIndex = -1
      focus.focus({ preventScroll: true })
    } else book.current?.focus()
  }, [p.pageKey, p.mainRef])
  useLayoutEffect(() => {
    if (isConfirm) {
      confirm.current?.querySelector('button')?.focus()
    } else if (previous.current?.isConnected) {
      previous.current.focus({ preventScroll: true })
      previous.current = null
    }
  }, [isConfirm])
  return <div className="overlay fold-links-overlay" onPointerDown={(e) => {
    if (e.target === e.currentTarget) { e.preventDefault(); close() }
  }}>
    <div ref={book} className="conn-page fold-links pop-in" role="dialog" aria-label={t('Connections')} aria-modal="true" tabIndex={-1}
      onFocusCapture={(e) => { if (!isConfirm) previous.current = e.target }}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing) return
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          if (isConfirm) p.stay()
          else if (p.draft) p.onNavigate({ kind: 'add' })
          else close()
        } else if (e.key === 'Tab') {
          const root = isConfirm ? confirm.current : book.current
          const nodes = Array.from(root?.querySelectorAll<HTMLElement>(focusables) ?? []).filter((x) => x.tabIndex >= 0 && !x.closest('[hidden],[inert]') && x.getClientRects().length)
          const index = nodes.indexOf(document.activeElement as HTMLElement)
          if (index < 0 || (e.shiftKey ? !index : index === nodes.length - 1)) {
            e.preventDefault()
            nodes.at(e.shiftKey ? -1 : 0)?.focus()
          }
        }
      }}>
      <nav className="conn-nav" aria-label={t('Your connections')} inert={isConfirm}>
        <div className="fl-sign"><FoldSprite size={48} /><h2>{t('Connections')}</h2></div>
        <button type="button" className="conn-add-btn" aria-pressed={p.adding} disabled={p.locked || !p.list}
          onClick={() => p.onNavigate({ kind: 'add' })}><CirclePlus size={16} />{t('Add connection')}</button>
        <div className="fl-index" tabIndex={-1}>
          {!!p.list?.length && <div className="fl-label">{zh ? '已添加' : 'Saved'}<span>{p.list.length}</span></div>}
          {p.list?.map((c) => {
            const status = connStatus(c)
            const active = c.id === p.current && !p.adding
            const preset = presetById(c.preset)
            const name = maskText(c.name)
            return <button type="button" key={c.id} data-conn={c.id} className={'conn-nav-item' + (active ? ' on' : '')}
              aria-current={active} disabled={p.locked} title={name + ' · ' + status.detail}
              onClick={() => p.onNavigate({ kind: 'provider', id: c.id })}>
              <Mono name={preset?.id === 'custom' ? name : preset?.label ?? name} tint={preset?.tint ?? 'var(--fold-hill)'} size="sm" />
              <span className="conn-nav-text">
                <bdi className="ellipsis">{name}</bdi>
                <span className="conn-nav-sub"><i className={'conn-dot tone-' + status.tone} aria-hidden="true" />{status.label}
                  <span title={t('Models turned on')}>{modelCount(c)}</span>
                </span>
              </span>
            </button>
          })}
          {p.list?.length === 0 && <p className="fl-empty">{zh ? '添加的连接会保存在这里。' : 'Your saved connections will appear here.'}</p>}
        </div>
        <div className="fl-vault">
          <svg aria-hidden="true" viewBox="0 0 236 82" preserveAspectRatio="none">
            <path d="M-4 19 53 34 129 14 241 33V87H-4Z" opacity=".08" />
            <path d="M-4 43 93 21 176 39 241 11V87H-4Z" opacity=".1" />
          </svg>
          <span><KeyRound size={14} />{!p.vault ? (zh ? '正在检查密钥存储…' : 'Checking key storage…') : !p.vault.available ? (zh ? '密钥存储不可用' : 'Key storage unavailable')
            : p.vault.strength === 'keychain' ? (zh ? '系统钥匙串' : 'System keychain') : (zh ? '本机存储 · 无钥匙串' : 'Local storage · no keychain')}</span>
        </div>
      </nav>
      <main ref={p.mainRef} className="conn-main" inert={isConfirm}>{p.children}</main>
      <button className="icon-btn fl-close" type="button" onClick={close} title={t('Close (Esc)')} disabled={p.locked || isConfirm} aria-label={t('Close connections')}><X size={18} /></button>
      {p.route && <div className="fl-shade">
        <div className="fl-discard" ref={confirm} role="alertdialog" aria-modal="true" aria-labelledby="fl-unsaved">
          <h3 id="fl-unsaved">{zh ? '放弃未保存的更改？' : 'Discard unsaved changes?'}</h3>
          <div>
            <button className="btn" onClick={p.stay}>{zh ? '继续编辑' : 'Keep editing'}</button>
            <button className="btn danger" disabled={p.locked} onClick={() => p.onNavigate(p.route!, true)}>{zh ? '放弃更改' : 'Discard changes'}</button>
          </div>
        </div>
      </div>}
    </div>
  </div>
}

type DirectoryProps = { query: string; setQuery(s: string): void; creating: string; onPick(p: ProviderPreset): void }
export function FoldDirectory({ query, setQuery, creating, onPick }: DirectoryProps) {
  const locale = useLocale().locale
  const zh = locale === 'zh-CN'
  const [local, setLocal] = useState(false)
  const search = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const custom = presetById('custom')!
  const hits = orderPresets(filterPresets(query), locale).filter((p) => p.id !== 'custom')
  const results = query.trim() ? hits : hits.filter((p) => !!p.local === local)
  const title = zh ? '选择模型服务' : 'Choose a provider'
  return <section className="conn-gallery fl-directory" aria-label={title}>
    <h3>{title}</h3>
    <div className="fl-actions">
      <label className="search-field conn-preset-search">
        <Search size={15} />
        <input ref={search} placeholder={t('Search providers')} value={query} spellCheck={false} autoComplete="off" aria-label={t('Search providers')}
          onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape' && query) { e.preventDefault(); setQuery('') }
            if (e.key === 'ArrowDown') { e.preventDefault(); list.current?.querySelector('button')?.focus() }
          }} />
        {query && <button type="button" aria-label={zh ? '清空搜索' : 'Clear search'} onClick={() => { setQuery(''); search.current?.focus() }}><X size={14} /></button>}
      </label>
      <button type="button" className="conn-preset fl-own" data-preset="custom" disabled={!!creating} onClick={() => onPick(custom)}>
        <Plug size={15} />{zh ? '自定义接口' : 'Custom endpoint'} <ArrowRight size={13} />
      </button>
    </div>
    <div className="fl-scope">
      {!query.trim() ? <>
        <button type="button" aria-pressed={!local} onClick={() => setLocal(false)}><Cloud size={15} />{zh ? '云端服务' : 'Cloud'}</button>
        <button type="button" aria-pressed={local} onClick={() => setLocal(true)}><HardDrive size={15} />{zh ? '本地服务' : 'Local'}</button>
      </> : <span role="status">{zh ? '搜索结果' : 'Results'} · {results.length}</span>}
      <span className="grow" />
      {!query.trim() && <span>{zh ? '协议' : 'Protocol'}</span>}
    </div>
    <div className="fl-options" ref={list} onKeyDown={(e) => {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return
      const buttons = Array.from(list.current?.querySelectorAll('button') ?? [])
      const index = buttons.indexOf(e.target as HTMLButtonElement) + (e.key === 'ArrowUp' ? -1 : 1)
      e.preventDefault()
      if (index < 0) search.current?.focus()
      else buttons[index]?.focus()
    }}>
      {results.map((p) => <button className="conn-preset" type="button" data-preset={p.id} key={p.id} disabled={!!creating}
        onClick={() => onPick(p)} title={t(p.blurb)}>
        <Mono name={p.label} tint={p.tint} />
        <span className="conn-preset-text">
          <span className="conn-preset-title">{p.label}</span>
          <span className="fl-caption">{p.local ? p.baseURL : t(p.blurb)}</span>
        </span>
        <bdi>{PROTOCOL_LABELS[p.protocol]}</bdi>
        {creating === p.id ? <LoaderCircle size={16} className="spin" /> : <ChevronRight size={15} />}
      </button>)}
      {!results.length && <div className="conn-none">
        <FoldSprite size={72} /><strong>{zh ? '没有找到匹配的服务' : 'No matching providers'}</strong>
        <button type="button" disabled={!!creating} onClick={() => onPick(custom)}>{zh ? '使用自定义接口' : 'Use a custom endpoint'}<ArrowRight size={14} /></button>
      </div>}
    </div>
    {creating && <span role="status" className="fl-wait">{zh ? '正在添加连接…' : 'Adding connection…'}</span>}
  </section>
}
