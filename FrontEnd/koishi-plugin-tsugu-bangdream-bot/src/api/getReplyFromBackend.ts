// @ts-nocheck
import axios from "axios";
import type { AxiosRequestConfig } from "axios";
import * as koishi_1 from "koishi";
import { unpack } from 'msgpackr'
import { requestWithTiming } from './requestWithTiming';
import { readReplyPanel } from './replyPanel';
export const getReplyFromBackendLogger = new koishi_1.Logger('tsugu-getReplyFromBackend');
export function base64ToList(basd64List): Array<string | Buffer> {
    const result = [];
    for (let i = 0; i < basd64List.length; i++) {
        const element = basd64List[i];
        if (element.type == 'string') {
            result.push(element.string);
        }
        else if (element.type == 'base64') {
            result.push(Buffer.from(element.string, 'base64'));
        }
    }
    return result;
}
async function sendPostRequest(url, data) {
    try {
        const response = await requestWithTiming('POST', url, (client) => client.post(url, data), getReplyFromBackendLogger, data);
        const result = response.data;
        switch (response.status) {
            case 200:
                // 将下载的 JSON 文件转换为对象
                return result;
            case 400:
                return [{
                        type: 'string',
                        string: `错误: 请求参数错误, 可能因为版本与后端服务器版本不一致`
                    }];
            case 404:
                return [{
                        type: 'string',
                        string: `错误: 无法连接至后端服务器`
                    }];
            case 422:
                return [{
                        type: 'string',
                        string: `错误: 无效的请求 (${result})`
                    }];
            case 500:
                return [{
                        type: 'string',
                        string: `内部错误`
                    }];
            default:
                return [{
                        type: 'string',
                        string: `错误: 未知错误`
                    }];
        }
    }
    catch (error) {
        // 在此处处理错误
        if (axios.isAxiosError(error)) {
            // 处理由 Axios 抛出的错误
            console.error('Axios Error:', error.message);
            return [{
                    type: 'string',
                    string: '错误: 后端服务器连接出错'
                }];
        }
        else {
            // 处理其他错误
            console.error('Error:', error.message);
        }
        return [{
                type: 'string',
                string: '内部错误'
            }];
    }
}
export async function getReplyFromBackendOld(url, data) {
    const result = await sendPostRequest(url, data);
    return base64ToList(result);
}
export type RankingHint =
  | { kind: 'song-event'; eventId: number; matchedEventId?: number }
  | { kind: 'song-choices'; eventId: number; songs: { id: number; title: string }[] }
  | { kind: 'medley'; eventId: number }
  | { kind: 'monthly-empty' }
export interface BackendReplyMetadata {
  panel?: boolean
  validTiers?: number[]
  rankingHint?: RankingHint
}
export async function getTypedReplyFromBackend(
  url: string,
  data: unknown,
  headers?: AxiosRequestConfig['headers'],
  metadata?: BackendReplyMetadata,
): Promise<BackendMessage[] | null> {
  const response = await requestWithTiming('POST', url, (client) => client.post<ArrayBuffer>(url, data, {
    headers,
    responseType: 'arraybuffer',
    validateStatus: () => true,
  }), getReplyFromBackendLogger, data)

  if (response.status !== 200) {
    return [`错误: 后端返回状态码 ${response.status}`]
  }

  const bytes = Buffer.from(response.data)
  const contentType = response.headers?.['content-type']?.split(';')[0].trim().toLowerCase()
  if (contentType === 'application/json') {
    if (metadata) metadata.panel = true
    return readReplyPanel(bytes)
  }
  const packet = unpack(bytes) as BackendReplyItem[]
  if (metadata && packet.length === 1 && packet[0].type === 'text') {
    if (Array.isArray(packet[0].validTiers)) metadata.validTiers = packet[0].validTiers
    if (packet[0].rankingHint) metadata.rankingHint = packet[0].rankingHint
  }

  return packet.map(item => {
    if (item.type === 'text') {
      return item.text
    }
    if (item.type === 'audio') {
      return {
        type: 'audio',
        mime: item.mime || 'audio/mpeg',
        data: Buffer.from(item.data),
      }
    }
    if (item.type === 'file') {
      return {
        type: 'file',
        mime: item.mime || 'application/octet-stream',
        filename: item.filename || 'file.bin',
        data: Buffer.from(item.data),
      }
    }
    return Buffer.from(item.data)
  })
}
export async function getReplyFromBackend(
  url: string,
  data: unknown,
  headers?: AxiosRequestConfig['headers'],
  metadata?: BackendReplyMetadata,
): Promise<Array<string | Buffer>> {
  const list = await getTypedReplyFromBackend(url, data, headers, metadata)
  if (list === null) return []
  return list.map(item => typeof item === 'string' || Buffer.isBuffer(item) ? item : item.data)
}
export type BackendMessage =
  | string
  | Buffer
  | { type: 'audio'; mime: string; data: Buffer }
  | { type: 'file'; mime: string; filename: string; data: Buffer }
type BackendReplyItem =
  | {
      type: 'text'
      text: string
      validTiers?: number[]
      rankingHint?: RankingHint
    }
  | {
      type: 'image'
      mime: string
      data: Uint8Array
    }
  | {
      type: 'audio'
      mime: string
      data: Uint8Array
    }
  | {
      type: 'file'
      mime: string
      filename?: string
      data: Uint8Array
    }
