import { useLayoutEffect, useRef, useState } from 'react'
import type { ChatItem } from '@ode/client'
import { hasFoldReply, type FoldMotion } from '../lib/fold-motion'
import { FoldSprite } from './FoldSprite'
import './fold-motion.css'

/** A session-keyed FoldLeaf owns this signal. Mounting with an old seq must not replay it. */
export function useFoldDelivery(busy: boolean, done: number | undefined, items: ChatItem[]) {
  const last = useRef({ busy, done })
  const [delivered, setDelivered] = useState<number>()
  useLayoutEffect(() => {
    const prev = last.current
    last.current = { busy, done }
    if (!busy && prev.busy && done !== undefined && done !== prev.done && hasFoldReply(items)) {
      setDelivered(done)
    }
  }, [busy, done, items])
  useLayoutEffect(() => {
    if (delivered === undefined) return
    if (busy || done !== delivered) return setDelivered(undefined)
    const timer = window.setTimeout(() => setDelivered(undefined), 1750)
    return () => window.clearTimeout(timer)
  }, [busy, done, delivered])
  return !busy && done !== undefined && delivered === done
}

function Book() {
  return (
    <g transform="rotate(-4 90 143)">
      <path fill="#6c668e" d="M12 116 92 129 170 116 160 165 91 178 24 165Z" />
      <path fill="#d6d2e9" d="m17 113 75 14 73-14-8 48-66 14-65-14Z" />
      <path fill="#fcf5e6" d="M19 107Q55 104 91 124L91 172Q62 155 28 157Z" />
      <path fill="#fffcf6" d="M91 124Q123 104 162 107L154 157Q119 155 91 172Z" />
      <path fill="#efa47a" d="M128 146 139 145 136 173 131 169 125 175Z" />
      <g stroke="#9d90b3" strokeLinecap="round" fill="none" strokeWidth="3" opacity=".56">
        <path d="M35 121Q54 121 78 133M38 131Q53 131 78 143M40 141Q55 142 68 148" />
        <path d="M105 133Q127 121 146 121M105 143Q122 133 131 133M105 153Q112 149 120 147" />
      </g>
      <path className="fm-page" fill="#eeeafb" d="M91 124Q121 98 154 98L148 149Q114 151 91 172Z" />
      <path fill="none" stroke="#d3c9df" strokeWidth="2" d="M91 124V172" />
    </g>
  )
}

function Lens() {
  return (
    <g className="fm-lens" transform="translate(8 2)">
      <path stroke="#625881" strokeWidth="13" strokeLinecap="round" d="m129 119 31 38" />
      <path stroke="#8e7bb5" strokeWidth="4" strokeLinecap="round" d="m134 122 26 32" />
      <circle cx="105" cy="97" r="35" fill="#d4effe" fillOpacity=".41" stroke="#665b85" strokeWidth="7" />
      <circle cx="105" cy="97" r="31" fill="none" stroke="#fff" strokeOpacity=".84" strokeWidth="2" />
      <path d="M83 89Q86 80 94 77" stroke="white" strokeWidth="5" strokeLinecap="round" fill="none" />
    </g>
  )
}

function Terminal() {
  return (
    <g transform="rotate(-3 90 149)">
      <rect x="24" y="113" rx="7" width="132" height="63" fill="#554e6c" />
      <rect x="24" y="110" rx="7" width="132" height="63" fill="#37324b" stroke="#c3b9d6" strokeWidth="2" />
      <circle cx="36" cy="120" r="2.5" fill="#f0ae88" />
      <circle cx="45" cy="120" r="2.5" fill="#f7d79e" />
      <circle cx="54" cy="120" r="2.5" fill="#89cdb8" />
      <g strokeLinecap="round" strokeWidth="3.5" fill="none" strokeLinejoin="round">
        <path d="m38 134 6 5-6 5" stroke="#8fcfbb" />
        <path d="M55 139H83M94 139H116" stroke="#d3c7f1" />
        <path d="M55 154H72M83 154H99" stroke="#9bacc9" />
        <path className="fm-cursor" d="M110 157H120" stroke="#fff" />
      </g>
    </g>
  )
}

function Letter({ code }: { code: boolean }) {
  return (
    <g transform="rotate(-5 93 145)">
      <path fill="#b1a7d4" d="M28 118H152L145 177H36Z" />
      <path fill="#fffdf6" d="M30 111H151L144 173H38Z" />
      {code && <path d="m60 125-12 9 12 9m12-22-6 26m13-22 12 9-12 9" fill="none" stroke="#718fa1" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" />}
      <g stroke="#af9fd4" strokeLinecap="round" fill="none" strokeWidth="4">
        {!code && <path d="M48 127H112M50 140H96" />}
        <path className="fm-ink" d="M53 155H108" />
      </g>
      <g className="fm-pencil">
        <path fill="#41344e" d="m109 156 7-22 14 12Z" />
        <path fill="#f7d3ab" d="m115 151 1-17 14 12Z" />
        <path fill="#d48b53" d="m116 134 40-52 14 11-40 53Z" />
        <path fill="#ffcb81" d="m116 134 40-52 8 6-41 53Z" />
        <path fill="#ed9d98" d="m156 82 5-6q3-3 6 0l8 6q3 3 0 6l-5 6Z" />
        <path stroke="#e6e2ee" d="m154 85 14 11" strokeWidth="6" />
      </g>
    </g>
  )
}

function Accessory({ pose }: { pose: FoldMotion }) {
  if (pose === 'paused') return (
    <g>
      <circle cx="150" cy="131" r="25" fill="#6c608e" stroke="#fffcf6" strokeWidth="2" />
      <path d="M144 122V140M156 122V140" stroke="#fffcf6" strokeWidth="6" strokeLinecap="round" />
    </g>
  )
  if (pose === 'reading') return <Book />
  if (pose === 'searching') return <Lens />
  if (pose === 'terminal') return <Terminal />
  if (pose === 'editing' || pose === 'writing') return <Letter code={pose === 'editing'} />
  if (pose === 'waiting') return (
    <g className="fm-wait" transform="rotate(11 158 33)">
      <path fill="#f6c28f" d="M135 15Q135 9 141 9H176L186 19V48Q186 54 180 54H154L143 63V54H141Q135 54 135 48Z" />
      <path fill="#fff4d0" d="M176 9V19H186Z" />
      <path stroke="#674834" strokeWidth="5" strokeLinecap="round" d="M160 21V33M160 42V42.4" />
    </g>
  )
  if (pose === 'working' || pose === 'thinking') return (
    <g fill="#8d79bc" className="fm-dots">
      <circle cx="143" cy="24" r="3" />
      <circle cx="158" cy="17" r="4" />
      <circle cx="176" cy="10" r="5" />
      {pose === 'thinking' && <path d="m12 53 4-11 4 11 10 4-10 4-4 11-4-11-10-4Z" />}
    </g>
  )
  return null
}

export function Performer({ pose }: { pose: FoldMotion }) {
  const tint = pose === 'waiting' ? 'orange' : pose === 'reading' || pose === 'searching' ? 'blue' : pose === 'terminal' || pose === 'editing' ? 'green' : 'lilac'
  return (
    <div className="fold-performer" aria-hidden="true">
      <FoldSprite color={tint} size={158} active={pose !== 'idle' && pose !== 'delivered' && pose !== 'waiting' && pose !== 'paused'} />
      {pose !== 'idle' && pose !== 'delivered' && (
        <svg className="fm-prop" viewBox="0 0 180 180"><Accessory pose={pose} /></svg>
      )}
    </div>
  )
}
