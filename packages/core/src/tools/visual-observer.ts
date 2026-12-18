// These functions are fixed CDP declarations. Do not interpolate page data or
// model text into them. The guest cannot override the isolated world's getters.
export const visualScan = String.raw`function () {
  const issues = []
  const root = document.scrollingElement || document.documentElement
  const width = root.clientWidth || innerWidth, height = root.clientHeight || innerHeight
  const visible = el => el.checkVisibility({opacityProperty:true, visibilityProperty:true})
  const modal = Array.from(document.querySelectorAll(':modal, [aria-modal=true]')).filter(visible).pop()
  function report(code, detail, el) {
    if (issues.length >= 10) return
    const id = el?.getAttribute('id')
    const tag = el?.localName
    const selector = id && /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(id) ? '#' + id :
      tag && /^[a-z][a-z0-9-]{0,31}$/.test(tag) ? tag : undefined
    issues.push({code, detail, selector})
  }
  if (root.scrollWidth > width + 2) {
    report('overflow', 'Page is ' + (root.scrollWidth - width) + ' px wider than the viewport.', root)
  }
  const elements = (modal || document).querySelectorAll('button, [role=button], [role=tab], a[href], input, select, textarea, img')
  if (elements.length > 1500) report('unavailable','Too many elements for the bounded layout check.')
  for (let i = 0; i < Math.min(elements.length, 1500) && issues.length < 10; ++i) {
    const el = elements[i]
    if (!visible(el) || el.closest('[inert], [aria-hidden=true]')) continue
    if (el.localName === 'img') {
      if (el.complete && !el.naturalWidth && (el.hasAttribute('src') || el.hasAttribute('srcset')))
        report('broken-image', 'The image could not be decoded.', el)
      continue
    }
    const rect = el.getBoundingClientRect()
    const left = Math.max(0, rect.left), right = Math.min(width, rect.right)
    const top = Math.max(0, rect.top), bottom = Math.min(height, rect.bottom)
    if (right - left < 5 || bottom - top < 5) continue
    const style = getComputedStyle(el)
    if (el.matches('button, [role=button], [role=tab], a[href]') && el.clientWidth && el.clientHeight &&
        ((el.scrollWidth > el.clientWidth + 2 && /^(hidden|clip)$/.test(style.overflowX)) ||
         (el.scrollHeight > el.clientHeight + 2 && /^(hidden|clip)$/.test(style.overflowY)))) {
      report('clipped', 'Control content is clipped by its bounds.', el)
    }
    if (el.matches(':disabled') || el.closest('[aria-disabled=true]') || style.pointerEvents === 'none') continue
    // Skip controls deliberately outside a clipped container (e.g. carousel).
    let behind = true
    for (const [fx, fy] of [[.5,.5],[.2,.5],[.8,.5],[.5,.2],[.5,.8]]) {
      const x = left + (right-left)*fx, y = top + (bottom-top)*fy
      const hits = document.elementsFromPoint(x,y)
      if (!hits.some(hit => el.contains(hit)) || el.contains(hits[0]) || hits[0]?.control === el) {
        behind = false
        break
      }
    }
    if (behind) report('covered', 'Another element blocks the control.', el)
  }
  return {issues, width, height}
}`

// Comparing text here avoids ever returning a DOM dump or the actual label.
// A second call after mouse movement verifies the same node is still on top.
export const visualStep = String.raw`function (selector, expected, point) {
  const nodes = document.querySelectorAll(selector)
  if (nodes.length !== 1) return {code:'missing'}
  const el = nodes[0]
  const seen = node => node.checkVisibility({opacityProperty:true, visibilityProperty:true})
  if (!seen(el)) return {code:'missing'}
  if (!point) el.scrollIntoView({behavior:'instant', block:'nearest', inline:'nearest'})
  const rect = el.getBoundingClientRect()
  const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right)
  const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom)
  if (right <= left || bottom <= top) return {code:'missing'}
  const x = point?.x ?? (left + right)/2
  const y = point?.y ?? (top + bottom)/2
  const hit = document.elementFromPoint(x, y)
  if (!hit || !el.contains(hit) || (point && globalThis.__odeClickNode !== el)) return {code:'covered'}
  if (expected !== null) {
    const forms = 'input,textarea,option,select,[contenteditable],[role=textbox]'
    if (el.closest(forms) || el.querySelector(forms)) return {code:'missing'}
    if (typeof el.innerText !== 'string' || el.innerText.trim() !== expected) return {code:'mismatch'}
    // Reject content painted outside the target, hidden in transparent
    // descendants, or entirely behind an overlay. Never compare aria-label.
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let count = 0, largest = 0, labelBox
    for (let node; (node = walker.nextNode());) {
      if (++count > 256) return {code:'unavailable'}
      if (!node.textContent.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      const parent = node.parentElement
      const style = getComputedStyle(parent)
      for (const r of range.getClientRects()) {
        if (!r.width || !r.height) continue
        if (!seen(parent) || style.webkitTextFillColor === 'rgba(0, 0, 0, 0)') return {code:'missing'}
        if (r.left < left-2 || r.right > right+2 || r.top < top-3 || r.bottom > bottom+3) return {code:'clipped'}
        const mid = document.elementFromPoint(r.left+r.width/2, r.top+r.height/2)
        if (!mid || !el.contains(mid)) return {code:'covered'}
        if (r.width * r.height > largest) {
          largest = r.width * r.height
          labelBox = [r.left, r.top, r.right, r.bottom]
        }
      }
    }
    return labelBox ? {labelBox} : {code:'missing'}
  }
  if (el.matches(':disabled') || el.closest('[aria-disabled=true],[inert]') ||
      el.matches('input:not([type=button],[type=checkbox],[type=radio],[type=submit]),textarea,select,[contenteditable]'))
    return {code:'disabled'}
  if (!point) Object.defineProperty(globalThis, '__odeClickNode', {value:el, configurable:true})
  return {x,y}
}`

// Decode the real compositor JPEG only in the empty holder's isolated world.
// Keep image bytes off the guest document. Exclude native scrollbar pixels.
export const visualPixels = String.raw`async function (jpeg, width, height, box) {
  const bin = atob(jpeg)
  const bytes = new Uint8Array(bin.length)
  for (let i=0; i<bin.length; ++i) bytes[i] = bin.charCodeAt(i)
  const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/jpeg'}))
  width = Math.min(bitmap.width, width)
  height = Math.min(bitmap.height, height)
  const context = new OffscreenCanvas(width, height).getContext('2d')
  context.drawImage(bitmap,0,0)
  bitmap.close()
  const p = context.getImageData(0,0,width,height).data
  let pixels = 0
  for (let i=4; i<p.length; i+=4) {
    if (Math.abs(p[i]-p[0]) > 8 || Math.abs(p[i+1]-p[1]) > 8 || Math.abs(p[i+2]-p[2]) > 8) pixels++
  }
  // A non-empty screen is not proof that the checked value is painted.
  // A uniform text rectangle can result from white-on-white text or a
  // pointer-transparent opaque overlay. This checks variation, not OCR.
  let ink = false
  if (box) {
    const left = Math.max(0, Math.ceil(box[0])), top = Math.max(0, Math.ceil(box[1]))
    const right = Math.min(width, Math.floor(box[2])), bottom = Math.min(height, Math.floor(box[3]))
    const start = 4 * (top * width + left)
    for (let y=top; y<bottom && !ink; ++y) {
      for (let x=left; x<right; ++x) {
        const i = 4 * (y * width + x)
        if (Math.abs(p[i]-p[start]) > 10 || Math.abs(p[i+1]-p[start+1]) > 10 || Math.abs(p[i+2]-p[start+2]) > 10) {
          ink = true
          break
        }
      }
    }
  }
  return {pixels, ink}
}`
