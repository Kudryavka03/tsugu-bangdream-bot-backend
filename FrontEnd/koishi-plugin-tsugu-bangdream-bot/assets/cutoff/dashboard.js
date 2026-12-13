'use strict'

const el = id => document.getElementById(id)
const names = ['日服', '国际服', '台服', '国服', '韩服']
const dateText = ms => new Date(ms).toLocaleString('zh-CN', { hour12: false })
const shortTime = ms => new Date(ms).toLocaleString('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
})
let current
let working = false
let revision = 0

function node(tag, text, className) {
  const item = document.createElement(tag)
  item.textContent = text
  if (className) item.className = className
  return item
}

function displayTime() {
  const end = current?.expiresAt
  el('expiry').textContent = end ? dateText(end) : '未设置'
  const seconds = Math.ceil((end - Date.now()) / 1000)
  el('remaining').textContent = !end ? '' : seconds <= 0 ? '已过期'
    : '剩余 ' + Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒'
}

function controls() {
  el('controls').disabled = !current || working
  if (!current) return
  const auto = el('autoEvent').checked
  el('eventId').disabled = auto
  el('eventId').required = !auto
  el('eventId').placeholder = auto ? String(current.events.find(e => e.server === 3)?.current?.eventId || '休活中') : '输入 ID'
  const supplied = !!(el('accessToken').value || el('refreshToken').value)
  el('refresh').disabled = !current.canRefresh || current.busy || supplied
  el('clear').disabled = !(current.expiresAt || current.canRefresh)
  el('refreshHint').textContent = supplied ? '请先保存凭据' : current.canRefresh ? '已配置续期凭据' : '需要 Refresh Token'
}

function display(data, reset) {
  if (reset || !current) {
    for (const id of ['enabled', 'autoRefresh', 'autoEvent']) el(id).checked = data[id]
    el('heartbeatSeconds').value = data.heartbeatSeconds
    el('eventId').value = data.autoEvent ? '' : data.eventId ?? ''
    el('accessToken').value = el('refreshToken').value = ''
  }
  current = data
  el('accessToken').placeholder = data.expiresAt ? '已保存，留空保留' : '粘贴 Supabase 登录 JWT'
  el('refreshToken').placeholder = data.canRefresh ? '已保存，留空保留' : '选填，用于续期'
  el('connection').textContent = data.connection
  el('connection').classList.toggle('live', data.connection.startsWith('已订阅'))
  el('lastSync').textContent = data.fetchedAt ? '上次同步 ' + dateText(data.fetchedAt) : '尚未同步'
  el('events').replaceChildren(...data.events.map(({ server, current: event }) => {
    const row = node('div', '', 'row event')
    row.append(node('b', names[server] + (event ? ' · ' + event.eventId + ' 期' : '')),
      node('small', event ? shortTime(event.startAt) + ' – ' + shortTime(event.endAt) : '休活中'))
    return row
  }))
  el('scores').replaceChildren(...data.readings.map(({ tier, pt, time }) => {
    const score = node('div', 'T' + tier, 'score')
    score.append(node('b', pt.toLocaleString('zh-CN') + ' pt'), node('small', new Date(time).toLocaleTimeString('zh-CN')))
    return score
  }))
  if (!data.readings.length) el('scores').append(node('p', '尚未收到档线快照'))
  el('target').textContent = data.target ? '国服 · ' + data.target + ' 期' : ''
  const signals = { joinedAt: '频道订阅', heartbeatAt: '心跳回应', snapshotAt: '读取快照', broadcastAt: '最近广播' }
  el('activity').replaceChildren(...Object.entries(signals).map(([key, label]) => {
    const ms = data.activity[key]
    const item = node('small', label, 'row')
    item.append(node('b', ms ? new Date(ms).toLocaleTimeString('zh-CN') : '—'))
    return item
  }))
  el('lastWrite').textContent = data.writeError || (data.lastWrite ? '上次写入 ' + dateText(data.lastWrite) : '')
  const errors = [data.sessionError, data.scheduleError].filter(Boolean)
  el('warnings').textContent = errors.join('\n')
  el('warnings').hidden = !errors.length
  displayTime()
  controls()
}

async function request(path, input) {
  const res = await fetch('/' + path, input ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  } : {})
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '操作失败')
  return data
}

async function poll() {
  if (working) return
  const version = ++revision
  try {
    const data = await request('status')
    if (version === revision) display(data, false)
  } catch {
    if (version !== revision) return
    el('warnings').textContent = '无法连接本机管理服务，请检查插件状态'
    el('warnings').hidden = false
  }
}

async function change(action, message, body = {}) {
  if (working) return
  revision++
  working = true
  controls()
  el('notice').className = ''
  el('notice').textContent = '处理中…'
  try {
    const result = await request(action, body)
    display(result, action !== 'refresh')
    el('notice').textContent = message
  } catch (error) {
    el('notice').className = 'error'
    el('notice').textContent = error.message
  } finally {
    working = false
    controls()
  }
}

el('settings').addEventListener('submit', event => {
  event.preventDefault()
  const autoEvent = el('autoEvent').checked
  change('settings', '已保存', {
    enabled: el('enabled').checked, autoRefresh: el('autoRefresh').checked,
    accessToken: el('accessToken').value.trim(), refreshToken: el('refreshToken').value.trim(),
    autoEvent, eventId: autoEvent ? null : Number(el('eventId').value),
    heartbeatSeconds: Number(el('heartbeatSeconds').value),
  })
})
el('settings').addEventListener('input', () => {
  el('notice').textContent = ''
  controls()
})
el('autoEvent').addEventListener('change', () => {
  el('eventId').value = el('autoEvent').checked ? '' : current.eventId || current.target || ''
})
el('refresh').addEventListener('click', () => change('refresh', '已刷新 Token'))
el('clear').addEventListener('click', () => {
  if (confirm('清除插件保存的 HHWX 凭据并断开实时连接？')) change('clear', '已清除凭据')
})
poll()
setInterval(poll, 5000)
setInterval(displayTime, 1000)
