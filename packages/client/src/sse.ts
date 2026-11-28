export interface SSEMessage {
  event: string
  data: string
  id?: string
}

/** Incremental text/event-stream parser (handles chunks split anywhere). */
export class SSEParser {
  private buf = ''
  private data: string[] = []
  private event = ''
  private id: string | undefined
  constructor(private onMessage: (m: SSEMessage) => void) {}
  push(chunk: string) {
    this.buf += chunk
    let i: number
    while ((i = this.buf.search(/\r\n|\r|\n/)) >= 0) {
      const line = this.buf.slice(0, i)
      const nl = this.buf[i] === '\r' && this.buf[i + 1] === '\n' ? 2 : 1
      // A lone trailing \r may be the first half of \r\n: wait for more input.
      if (this.buf[i] === '\r' && i + 1 === this.buf.length) break
      this.buf = this.buf.slice(i + nl)
      this.line(line)
    }
  }
  private line(line: string) {
    if (line === '') {
      if (this.data.length) this.onMessage({ event: this.event || 'message', data: this.data.join('\n'), id: this.id })
      this.data = []
      this.event = ''
      return
    }
    if (line.startsWith(':')) return
    const c = line.indexOf(':')
    const field = c < 0 ? line : line.slice(0, c)
    let value = c < 0 ? '' : line.slice(c + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'data') this.data.push(value)
    else if (field === 'event') this.event = value
    else if (field === 'id') this.id = value
  }
}
