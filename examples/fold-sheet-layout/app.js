const el = id => document.getElementById(id)
const fit = (size, part) => Math.floor((size - 20 + 4) / (part + 4))
function draw() {
  let [w,h,n] = ['width','height','qty'].map(id => el(id).valueAsNumber)
  el('sheet').replaceChildren()
  if (![w,h,n].every(v => Number.isInteger(v) && v > 0) || n > 999999 || w > 2500 || h > 2500) return clear('请检查尺寸和件数。')
  const normal = fit(2500,w) * fit(1250,h)
  const turned = fit(2500,h) * fit(1250,w)
  const allowed = el('rotate').checked
  const rotate = allowed && turned > normal
  if (rotate) [w,h] = [h,w]
  const cols = fit(2500,w), rows = fit(1250,h)
  const count = cols * rows
  if (!count) return clear('整板放不下。')
  el('pc').textContent = count + ' 件'
  el('sheets').textContent = Math.ceil(n / count) + ' 张'
  el('rate').textContent = (100 * count * w * h / (2500 * 1250)).toFixed(2) + '%'
  el('grid').textContent = cols + ' 列 × ' + rows + ' 行'
  el('pattern').textContent = rotate ? '已旋转 90°' : '原方向'
  const saved = normal ? Math.ceil(n / normal) - Math.ceil(n / count) : 0
  el('info').textContent = !allowed ? '已锁定原方向。无纹向要求时可勾选旋转。'
    : rotate && !normal ? '原方向无法排入，旋转后每板可放 ' + count + ' 件。'
    : rotate ? '每板多放 ' + (count-normal) + ' 件，本单' + (saved ? '节约 ' + saved + ' 张板材。' : '用板量不变。')
    : '旋转后件数没有增加，保留原方向。'
  if(count > 240) {
    el('grid').textContent += ' · 省略图形'
    return
  }
  for (let i=0;i<count;i++) {
    const x=10 + (i%cols)*(w+4), y=10 + Math.floor(i/cols)*(h+4)
    const rect = document.createElementNS('http://www.w3.org/2000/svg','rect')
    for (const [key,value] of Object.entries({x,y,width:w,height:h})) rect.setAttribute(key,String(value))
    el('sheet').append(rect)
    if (w<140 || h<80) continue
    const text = document.createElementNS('http://www.w3.org/2000/svg','text')
    text.setAttribute('x',x+w/2)
    text.setAttribute('y',y+h/2+17)
    text.textContent = String(i+1).padStart(2,'0')
    el('sheet').append(text)
  }
}
function clear(message){
  for(const key of ['grid','pattern','rate','pc','sheets']) el(key).textContent = '—'
  el('info').textContent=message
}
el('run').addEventListener('click',draw)
for (const input of document.querySelectorAll('input')) input.addEventListener('input',draw)
draw()
