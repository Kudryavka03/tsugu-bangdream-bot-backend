import { createServer, type IncomingMessage } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Logger } from 'koishi'
import type { CutoffLive } from './cutoffLive'

async function readSettings(req: IncomingMessage) {
  const parts: Buffer[] = []
  let length = 0
  for await (const part of req) {
    length += part.length
    if (length > 40_000) throw new Error()
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}

// 只绑定 IPv4 回环。校验 Host、Origin 和 JSON 类型，避免其它网页改动本机会话。
export function startCutoffDashboard(port: number, live: Pick<CutoffLive, 'status' | 'change'>, logger: Logger) {
  const server = createServer({ requestTimeout: 15_000 }, async (req, res) => {
    const host = req.socket.localPort === 80 ? '127.0.0.1' : '127.0.0.1:' + req.socket.localPort
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('Referrer-Policy', 'no-referrer')
    function reply(status: number, body: object) {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(body))
    }
    const homepage = req.method === 'GET' && req.url === '/'
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== 'http://' + host)
      || (!homepage && req.headers['sec-fetch-site'] && !['none', 'same-origin'].includes(String(req.headers['sec-fetch-site'])))) {
      return reply(403, { error: '请在本机直接打开管理首页' })
    }
    if (req.method === 'GET') {
      if (req.url === '/status') return reply(200, live.status())
      const asset = req.url === '/' ? 'index.html' : req.url === '/dashboard.js' ? 'dashboard.js'
        : req.url === '/dashboard.css' ? 'dashboard.css' : null
      if (asset) {
        try {
          const body = await readFile(join(__dirname, '../assets/cutoff', asset))
          const mime = asset.endsWith('.html') ? 'text/html' : asset.endsWith('.js') ? 'text/javascript' : 'text/css'
          res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' })
          res.end(body)
        } catch {
          reply(500, { error: '管理页面文件加载失败' })
        }
        return
      }
    }
    const action = req.url?.slice(1)
    if (req.method !== 'POST' || !['settings', 'refresh', 'clear'].includes(action)) return reply(404, { error: '页面不存在' })
    if (req.headers.origin !== 'http://' + host || req.headers['content-type']?.split(';')[0] !== 'application/json') {
      return reply(403, { error: '请求来源或格式无效' })
    }
    let body: object
    try {
      body = await readSettings(req)
    } catch {
      return reply(400, { error: '请求内容无效或过长' })
    }
    try {
      await live.change(action as 'settings' | 'refresh' | 'clear', body)
      reply(200, live.status())
    } catch (err) {
      reply(400, { error: err instanceof Error ? err.message : '操作失败' })
    }
  })
  server.on('error', () => logger.warn('档线首页启动失败，请检查本机端口 %d 是否可用', port))
  server.listen(port, '127.0.0.1', () => logger.info('档线管理首页 http://127.0.0.1:%d/', port))
  return server
}
