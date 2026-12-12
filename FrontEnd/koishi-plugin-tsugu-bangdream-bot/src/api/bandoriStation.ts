import WebSocket, { type RawData } from 'ws'
import { getServerByName, Server } from '../types/Server'

const STATION_URL = 'wss://api.bandoristation.com/'
const CLIENT_NAME = 'BandoriStation'
const REGISTRATION_DELAY = 1_000
const ROOM_LIST_TIMEOUT = 5_000
const HEARTBEAT_INTERVAL = 15_000
const RECONNECT_DELAY = 5_000
const HANDSHAKE_TIMEOUT = 10_000

export interface BandoriStationRoom {
  number: string
  description: string
  time?: number
  source?: string
  userId?: string
  userName?: string
  avatarUrl?: string
  player?: { playerId: number, server: Server }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function asString(value: unknown) {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
}

function decode(value: string | undefined) {
  if (!value) return undefined
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function readRooms(value: unknown): BandoriStationRoom[] {
  const rooms = new Map<string, BandoriStationRoom>()
  for (const entry of Array.isArray(value) ? value : [value]) {
    const room = asRecord(entry)
    if (!room) continue
    const number = asString(room.number ?? room.room_number)?.trim()
    if (!number || !/^\d{5,6}$/.test(number) || rooms.has(number)) continue

    const userInfo = asRecord(room.user_info)
    const sourceInfo = asRecord(room.source_info)
    const playerInfo = asRecord(userInfo?.bandori_player_brief_info)
    const playerId = Number(asString(playerInfo?.user_id))
    const server = typeof playerInfo?.server === 'number' ? playerInfo.server : getServerByName(asString(playerInfo?.server))
    const player = Number.isSafeInteger(playerId) && playerId > 0 && typeof server === 'number' && typeof Server[server] === 'string'
      ? { playerId, server } : undefined
    const timestamp = Number(asString(room.time))
    const time = timestamp < 1e12 ? timestamp * 1_000 : timestamp
    const avatar = asString(userInfo?.avatar)
    rooms.set(number, {
      number,
      description: asString(room.description) ?? decode(asString(room.raw_message)) ?? '',
      time: Number.isFinite(time) && time > 0 ? time : undefined,
      source: decode(asString(sourceInfo?.name ?? room.source)),
      userId: asString(userInfo?.user_id),
      userName: decode(asString(userInfo?.username)),
      avatarUrl: avatar ? `https://asset.bandoristation.com/images/user-avatar/${encodeURIComponent(avatar)}` : undefined,
      player,
    })
  }
  return [...rooms.values()]
}

function readMessage(data: RawData): unknown {
  if (Array.isArray(data)) data = Buffer.concat(data)
  if (!Buffer.isBuffer(data)) data = Buffer.from(data)
  try {
    return JSON.parse(data.toString())
  } catch {
    return undefined
  }
}

export class BandoriStationClient {
  private running = false
  private registered = false
  private hasRoomList = false
  private initialRoomListUntil = 0
  private socket?: WebSocket
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private registrationTimer?: ReturnType<typeof setTimeout>
  private heartbeatTimer?: ReturnType<typeof setInterval>

  constructor(
    private readonly token: string,
    private readonly onRooms: (rooms: BandoriStationRoom[], isHistory: boolean) => void,
    private readonly logger: { warn(message: string): void },
  ) {}

  get roomListReady() {
    return this.hasRoomList && this.socket?.readyState === WebSocket.OPEN
  }

  start() {
    if (this.running) return
    this.running = true
    this.connect()
  }

  stop() {
    this.running = false
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    if (this.socket) this.disconnect(this.socket)
  }

  sendRoom(number: string | number, description: string): boolean {
    if (!this.token.trim()) return false
    if (!this.registered || this.socket?.readyState !== WebSocket.OPEN) {
      this.logger.warn('BandoriStation WebSocket 尚未就绪，已跳过本次车牌上传。')
      return false
    }
    return this.send(this.socket, {
      action: 'sendRoomNumber',
      data: { room_number: String(number), description, type: 'other' },
    })
  }

  private connect() {
    this.reconnectTimer = undefined
    const socket = new WebSocket(STATION_URL, { handshakeTimeout: HANDSHAKE_TIMEOUT })
    this.socket = socket
    socket.on('open', () => {
      if (this.socket !== socket) return
      this.registrationTimer = setTimeout(() => this.register(socket), REGISTRATION_DELAY)
    })
    socket.on('message', (data) => {
      if (this.socket === socket) this.receive(readMessage(data))
    })
    socket.on('close', () => this.disconnect(socket))
    socket.on('error', () => this.connectionFailed(socket))
  }

  private register(socket: WebSocket) {
    if (this.socket !== socket) return
    const setup: { action: string, data: object | null }[] = [
      { action: 'setClient', data: { client: CLIENT_NAME, send_room_number: true } },
      { action: 'getRoomNumberList', data: null },
    ]
    const token = this.token.trim()
    if (token) {
      setup.push(
        { action: 'setAccessPermission', data: { token } },
        { action: 'checkUnreadChat', data: null },
      )
    }
    this.initialRoomListUntil = Date.now() + ROOM_LIST_TIMEOUT
    if (!this.send(socket, setup)) return
    this.registered = true
    this.heartbeatTimer = setInterval(() => {
      this.send(socket, { action: 'heartbeat', data: { client: CLIENT_NAME } })
    }, HEARTBEAT_INTERVAL)
  }

  private send(socket: WebSocket, message: object): boolean {
    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return false
    try {
      socket.send(JSON.stringify(message), (error) => {
        if (error) this.connectionFailed(socket)
      })
      return this.socket === socket
    } catch {
      this.connectionFailed(socket)
      return false
    }
  }

  private receive(message: unknown) {
    if (Array.isArray(message)) {
      const rooms = readRooms(message)
      if (rooms.length || (!message.length && this.initialRoomListUntil > 0)) {
        const isInitialList = this.consumeInitialRoomList()
        this.deliverRooms(rooms, !rooms.length || isInitialList || rooms.length > 5)
      } else {
        for (const entry of message) this.receiveEnvelope(entry)
      }
      return
    }
    this.receiveEnvelope(message)
  }

  private receiveEnvelope(message: unknown) {
    const envelope = asRecord(message)
    if (!envelope) return
    const { action, status } = envelope
    if (status === 'failure' || status === 'error' || status === 'failed' || envelope.result === false) {
      if (action === 'setAccessPermission') this.logger.warn('BandoriStation 拒绝了车牌上传凭据。')
      if (action === 'sendRoomNumber') this.logger.warn('BandoriStation 拒绝了车牌上传请求。')
      if (action === 'sendNotice') this.logger.warn('BandoriStation 返回了失败通知。')
      return
    }

    const fallback = [envelope.data, envelope.rooms, envelope.roomNumberList]
    const arrays = [envelope.response, ...fallback].filter(Array.isArray)
    let rooms = readRooms(envelope.response)
    if (!rooms.length) rooms = readRooms(fallback.flat())

    const isEmptyList = arrays.length > 0 && arrays.every(array => array.length === 0)
    const isListedAction = action === 'sendRoomNumberList' || action === 'getRoomNumberList'
    const isUntaggedList = action == null && arrays.length > 0
      && (rooms.length > 0 || (isEmptyList && this.initialRoomListUntil > 0))
    const isInitialList = (isListedAction || isUntaggedList) && this.consumeInitialRoomList()
    if (!rooms.length) rooms = readRooms(envelope)
    if (!rooms.length && !(isEmptyList && (isListedAction || isUntaggedList))) return
    const isHistory = !rooms.length || isInitialList || action === 'getRoomNumberList' || (action == null && rooms.length > 5)
    this.deliverRooms(rooms, isHistory)
  }

  private consumeInitialRoomList() {
    const isInitialList = this.initialRoomListUntil > 0 && Date.now() <= this.initialRoomListUntil
    this.initialRoomListUntil = 0
    return isInitialList
  }

  private deliverRooms(rooms: BandoriStationRoom[], isHistory: boolean) {
    try {
      this.onRooms(rooms, isHistory)
      if (this.registered) this.hasRoomList = true
    } catch {
      this.logger.warn('BandoriStation 车牌处理失败。')
    }
  }

  private connectionFailed(socket: WebSocket) {
    if (this.socket !== socket) return
    this.logger.warn('BandoriStation WebSocket 连接异常，将自动重连。')
    this.disconnect(socket)
  }

  private disconnect(socket: WebSocket) {
    if (this.socket !== socket) return
    this.socket = undefined
    this.registered = false
    this.hasRoomList = false
    this.initialRoomListUntil = 0
    clearTimeout(this.registrationTimer)
    clearInterval(this.heartbeatTimer)
    if (socket.readyState !== WebSocket.CLOSED) socket.terminate()
    if (this.running) this.reconnectTimer = setTimeout(() => this.connect(), RECONNECT_DELAY)
  }
}
