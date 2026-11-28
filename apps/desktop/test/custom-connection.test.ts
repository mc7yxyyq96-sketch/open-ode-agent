import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { customURLError } from '../src/renderer/src/lib/connections'
import { addConnection, ConnectionError, PROVIDER_PRESETS } from '../../../packages/core/src/index'
import { ZH_CN } from '../src/renderer/src/i18n/zh-CN'

// Fix: clicking the Custom preset did nothing (create with an empty base URL failed validation).
describe('custom connection draft', () => {
  it('flags empty, non-http, credentialed and bad URLs; accepts relay URLs', () => {
    expect(customURLError('')).toMatch(/Enter the base URL/)
    expect(customURLError('   ')).toMatch(/Enter the base URL/)
    expect(customURLError('relay.example.com/v1')).toMatch(/http:\/\/ or https:\/\//)
    expect(customURLError('https://u:p@relay.example.com/v1')).toMatch(/user name and password/)
    expect(customURLError('https://')).toMatch(/valid URL/)
    expect(customURLError('https://newapi.example.com/v1')).toBeUndefined()
    expect(customURLError(' https://sub2.example.com/v1/ ')).toBeUndefined()
    expect(customURLError('http://127.0.0.1:3000/v1')).toBeUndefined()
  })
  it('every draft message has a zh-CN translation', () => {
    for (const s of ['', 'x', 'https://u:p@h.io', 'https://']) expect(ZH_CN[customURLError(s)!]).toBeTruthy()
  })
  it('only Custom lacks a base URL, so only it needs the draft form', () => {
    expect(PROVIDER_PRESETS.filter((p) => !p.baseURL).map((p) => p.id)).toEqual(['custom'])
  })
  it('core: Custom with no URL is rejected (the old silent failure); with a URL and protocol it is created', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-conn-'))
    expect(() => addConnection(home, { preset: 'custom' })).toThrow(ConnectionError)
    const a = addConnection(home, { preset: 'custom', baseURL: 'https://newapi.example.com/v1/', protocol: 'openai-chat' })
    expect(a).toMatchObject({ preset: 'custom', baseURL: 'https://newapi.example.com/v1', protocol: 'openai-chat', models: [] })
    const b = addConnection(home, { preset: 'custom', baseURL: 'https://sub2.example.com/v1', protocol: 'anthropic' })
    expect(b).toMatchObject({ name: 'Custom 2', protocol: 'anthropic' })
    fs.rmSync(home, { recursive: true, force: true })
  })
})
