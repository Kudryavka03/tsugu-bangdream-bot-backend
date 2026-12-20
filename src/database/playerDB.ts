import { MongoClient } from 'mongodb';
import { TimingPlanDB } from './timingPlanDB'
import { TeamRunDB } from './teamRunDB'
import { Server } from '@/types/Server';
import { Event, getPresentEvent } from '@/types/Event';
import { Song, defaultSongMetaSkill } from '@/types/Song';
import { eventTypeList, kernelAreaItemId, legacyAreaItemId, localAreaItemId, playerDetail, ptLiveVariants } from '@/teamBuilder/types';
import { TeamProfileError, type TeamProfileUpdate } from '@/teamBuilder/profile';

function teamEvent(eventId: number) {
  const event = new Event(eventId)
  if (!event.isExist) throw new TeamProfileError('活动不存在')
  if (!ptLiveVariants.has(event.eventType)) {
    throw new TeamProfileError(`活动 ${eventId} 不支持该计算模式`)
  }
  return event
}

export class PlayerDB {
  private db
  readonly timingPlans: TimingPlanDB
  readonly teamRuns: TeamRunDB

  constructor(uri: string, dbName: string) {
    this.db = new MongoClient(uri).db(dbName)
    this.timingPlans = new TimingPlanDB(this.db)
    this.teamRuns = new TeamRunDB(this.db)
  }

  private getCollection() {
    return this.db.collection('players');
  }

  async verifyBinding(platform: string, userId: string, server: Server, playerId: number) {
    const source = platform === 'onebot' || platform === 'chronocat' ? 'red' : platform
    const bound = await this.db.collection('users_1').findOne({
      _id: `${source}:${userId}`,
      userPlayerList: { $elemMatch: { server, playerId } },
    }, { projection: { _id: 1 } })
    if (!bound) throw new TeamProfileError('当前账号未绑定该服务器的玩家，请先使用「绑定玩家」。')
  }


  async calculationContext(playerId: number, server: Server, eventId?: number) {
    if (!eventId) {
      const current = await this.getCollection().findOne(
        { _id: { $in: [playerId, String(playerId)] } },
        { projection: { currentEvent: 1 }, sort: { _id: 1 } },
      )
      eventId = Number(current?.currentEvent || getPresentEvent(server)?.eventId)
    }
    if (!Number.isSafeInteger(eventId) || eventId < 1) throw new TeamProfileError('请先指定活动序号。')
    return { eventId, eventType: teamEvent(eventId).eventType }
  }

  async updCurrentEvent(playerId: number, server: Server, eventId?: number, reset = false) {
    const data = await this.getPlayer(playerId)
    if (reset && !data.currentEvent) throw new TeamProfileError('未选择活动，请发送 组队计算+活动id')
    eventId = Number(eventId || data.currentEvent || getPresentEvent(server)?.eventId)
    if (!Number.isSafeInteger(eventId) || eventId <= 0) {
      throw new TeamProfileError('未选择活动，请发送 组队计算+活动id')
    }
    const event = teamEvent(eventId)
    const count = event.eventType === 'medley' ? 3 : 1
    const songs = reset ? [] : (data.eventSongs[eventId] ?? []).slice(0, count)
    if (songs.length < count) {
      await event.initFull(false).catch(() => { throw new TeamProfileError(`无法获取活动 ${eventId} 预设歌曲`) })
      const entries: Array<{ musicId: number, seq?: number }> =
        event.musics?.[server]?.length ? event.musics[server] : event.musics?.[Server.jp] ?? []
      // Bestdori sometimes returns the preset out of play order.
      const ordered = [...entries].sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity))
      while (songs.length < count) {
        const id = ordered[songs.length]?.musicId
        // PT-only events may not have ranking songs. Match the web editor's
        // fallback without substituting a song for a broken ranking preset.
        if (!id && !eventTypeList.includes(event.eventType)) {
          if (!new Song(306).difficulty?.[3]) throw new TeamProfileError('缺少默认谱面 306 EX，请用 --songs 临时选曲。')
          songs.push({ songId: 306, difficulty: 3 })
          continue
        }
        if (!id) throw new TeamProfileError(`活动 ${eventId} 缺少第 ${songs.length + 1} 首预设歌曲`)
        const song = new Song(id)
        if (!song.isExist) throw new TeamProfileError(`未收录活动歌曲 ${id}`)
        const difficulties = Object.keys(song.difficulty).map(Number)
        if (!difficulties.length) throw new TeamProfileError(`歌曲 ${id} 暂无可选难度`)
        const hasMeta = difficulties.every(diff => song.meta?.[diff]?.[defaultSongMetaSkill.duration])
        const difficulty = hasMeta ? song.getMaxMetaDiffId(false) : song.difficulty[3] ? 3 : difficulties[0]
        songs.push({ songId: id, difficulty })
      }
    }

    // Only persist the selection being changed, never a full stale player snapshot.
    const changes: Record<string, unknown> = {}
    if (eventId !== data.currentEvent) changes.currentEvent = eventId
    if (reset || data.eventSongs[eventId]?.length !== count) changes[`eventSongs.${eventId}`] = songs
    if (Object.keys(changes).length) {
      await this.getCollection().updateOne({ _id: data._id ?? playerId }, { $set: changes })
    }
    data.currentEvent = eventId
    data.eventSongs[eventId] = songs
    return data
  }

  async updateSong(playerId: number, mask: number | undefined, songId: number, difficulty: number) {
    const data = await this.getPlayer(playerId)
    const eventId = data.currentEvent
    const selections = data.eventSongs[eventId]
    if (!eventId || !selections?.length) throw new TeamProfileError('请先发送「组队计算 活动ID」选择活动。')
    const medley = teamEvent(eventId).eventType === 'medley'
    if (mask === undefined && medley) {
      throw new TeamProfileError('组曲需要指定曲位，例如「选择歌曲 1 232 ex」。可用 13 同时修改第一、三首，或用 all 修改全部。')
    }
    const song = new Song(songId)
    if (!song.difficulty?.[difficulty]) throw new TeamProfileError('歌曲或难度不存在')
    const selectedMask = mask ?? 1
    const changes: Record<string, unknown> = {}
    const count = medley ? Math.min(3, selections.length) : 1
    for (let i = 0; i < count; i++) {
      if (selectedMask & (1 << i)) changes[`eventSongs.${eventId}.${i}`] = { songId, difficulty }
    }
    if (!Object.keys(changes).length) throw new TeamProfileError('所选曲目位置超出当前活动范围')
    await this.getCollection().updateOne({ _id: data._id ?? playerId }, { $set: changes })
  }

  async updateProfile(playerId: number, { cards = [], bonuses = [], areaItems = [] }: TeamProfileUpdate) {
    const player = await this.getPlayer(playerId)
    const changes: Record<string, unknown> = {}
    const aliases: Record<string, string> = {}
    for (const { id, ...growth } of cards) {
      for (const [key, value] of Object.entries(growth)) {
        changes[`cardList.${id}.${key}`] = value
      }
    }
    for (const { characterId, potential, characterTask } of bonuses) {
      changes[`characterBouns.${characterId}`] = { potential, characterTask }
    }
    for (const { id, level } of areaItems) {
      const canonical = kernelAreaItemId(id)
      changes[`areaItem.${canonical}`] = { level }
      // Clean up legacy local alias IDs so stale entries do not linger when profiles migrate.
      const legacy = legacyAreaItemId(canonical)
      if (legacy !== undefined && legacy !== canonical) aliases[`areaItem.${legacy}`] = ''
    }
    if (Object.keys(changes).length) {
      const update = Object.keys(aliases).length ? { $set: changes, $unset: aliases } : { $set: changes }
      await this.getCollection().updateOne({ _id: player._id ?? playerId }, update)
    }
  }

  async delCard(playerId: number, list: number[]) {
    if (!list.length) return
    const player = await this.getPlayer(playerId)
    const fields = Object.fromEntries(list.map(id => [`cardList.${id}`, '']))
    await this.getCollection().updateOne({ _id: player._id ?? playerId }, { $unset: fields })
  }

  async clearCards(playerId: number) {
    const player = await this.getPlayer(playerId)
    await this.getCollection().updateOne({ _id: player._id ?? playerId }, { $set: { cardList: {} } })
  }

  async getPlayer(playerId: number): Promise<playerDetail> {
    const data = new playerDetail(playerId)
    const res = await this.getCollection().findOne(
      { _id: { $in: [playerId, String(playerId)] } }, { sort: { _id: 1 } },
    )
    data.init(res)
    data._id = res?._id ?? playerId
    if (!res) {
      await this.getCollection().updateOne({ _id: playerId }, { $setOnInsert: data }, { upsert: true })
    }
    return data
  }
}
