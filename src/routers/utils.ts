import { AsyncLocalStorage } from 'node:async_hooks';
import * as path from 'node:path';
import type { Request, Response } from 'express';
import { Server } from "@/types/Server";
import { tsuguUser } from "@/database/userDB";
import { pack, unpack } from 'msgpackr'

const { encodeBase64ToBuffer } = require(path.resolve(__dirname, '../../tsugu-wasm-plugin')) as typeof import('../../tsugu-wasm-plugin');

export function generateVerifyCode(): number {
    let verifyCode: number;
    do {
        verifyCode = Math.floor(Math.random() * (99999 - 10000 + 1)) + 10000;
    } while (verifyCode.toString().includes('64') || verifyCode.toString().includes('89'));
    return verifyCode
}

export function isInteger(char: string): boolean {
    const regex = /^(0|[1-9]\d*)$/;
    return regex.test(char);
}

function bufferToBase64(buffer: Buffer): string {
    return buffer.toString('base64');
}

export function listToBase64Old(list: Array<Buffer | string>): Array<{ type: 'string' | 'base64', string: string }> {
    if (!list) {
        return []
    }
    const result: Array<{ type: 'string' | 'base64', string: string }> = []

    for (let i = 0; i < list.length; i++) {
        parseMessage(list[i])
    }
    function parseMessage(message: Buffer | string) {
        if (typeof message == 'string') {
            result.push({
                type: 'string',
                string: message
            })
        }
        else if (message instanceof Buffer) {
            result.push({
                type: 'base64',
                string: bufferToBase64(message)
            })
        }
    }

    return result
}

export interface AudioReply {
  type: 'audio'
  data: Buffer
  mime?: string
}

export interface FileReply {
  type: 'file'
  data: Buffer
  filename: string
  mime?: string
}

export type ReplyItem = string | Buffer | AudioReply | FileReply

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const gif87aSignature = Buffer.from('GIF87a', 'ascii');
const gif89aSignature = Buffer.from('GIF89a', 'ascii');

export function detectImageMime(buffer: Buffer): string {
  if (buffer.subarray(0, 6).equals(gif89aSignature) || buffer.subarray(0, 6).equals(gif87aSignature)) {
    return 'image/gif';
  }
  if (buffer.subarray(0, 8).equals(pngSignature)) {
    return 'image/png';
  }
  return 'image/jpeg';
}

type BackendReplyItem =
  | {
      type: 'text'
      text: string
    }
  | {
      type: 'image'
      mime: string
      data: Buffer
    }
  | {
      type: 'audio'
      mime: string
      data: Buffer
    }
  | {
      type: 'file'
      mime: string
      filename: string
      data: Buffer
    }

export function legacyReplyFromPacket(packet: Buffer): ReturnType<typeof listToBase64Old> {
  const items: BackendReplyItem[] = unpack(packet);
  if (!Array.isArray(items)) throw new TypeError('Invalid backend reply packet');
  return listToBase64Old(items.map(item => {
    if (item?.type === 'text' && typeof item.text === 'string') return item.text;
    if ((item?.type === 'image' || item?.type === 'audio' || item?.type === 'file') && item.data instanceof Uint8Array) {
      return Buffer.isBuffer(item.data) ? item.data : Buffer.from(item.data);
    }
    throw new TypeError('Unsupported legacy reply item');
  }));
}

function isAudioReply(item: ReplyItem): item is AudioReply {
  return item != null && typeof item === 'object' && !Buffer.isBuffer(item) && item.type === 'audio' && Buffer.isBuffer(item.data)
}

function isFileReply(item: ReplyItem): item is FileReply {
  return item != null && typeof item === 'object' && !Buffer.isBuffer(item) && item.type === 'file' && Buffer.isBuffer(item.data) && typeof item.filename === 'string'
}

const LEGACY_B64_PREFIX = Buffer.from('{"type":"base64","string":"', 'utf8');
const LEGACY_B64_SUFFIX = Buffer.from('"}', 'utf8');
const EMPTY_JSON_ARRAY_BUFFER = Buffer.from('[]', 'utf8');
const legacyJsonBuffers = new WeakSet<Buffer>();
const legacyReplyStorage = new AsyncLocalStorage<boolean>();

export function isLegacyJsonBuffer(value: unknown): value is Buffer {
  return Buffer.isBuffer(value) && legacyJsonBuffers.has(value);
}

export function runWithLegacyReplyFormat<T>(enabled: boolean, fn: () => T): T {
  return legacyReplyStorage.run(enabled, fn);
}

function extractBinaryPayload(item: ReplyItem): Buffer | null {
  if (Buffer.isBuffer(item)) return item;
  if (isAudioReply(item)) return item.data;
  if (isFileReply(item)) return item.data;
  return null;
}

/**
 * Directly encodes `ReplyItem[]` into a single pre-allocated UTF-8 JSON Buffer
 * (`[{"type":"string"|"base64","string":"..."}, ...]`) for `legacyTsugu` (port 3001),
 * avoiding the `msgpack.pack -> Buffer.from copy -> msgpack.unpack -> JSON.stringify` round-trip.
 */
export function listToLegacyJsonBuffer(list: Array<ReplyItem>): Buffer {
  if (!list || list.length === 0) {
    const empty = Buffer.from(EMPTY_JSON_ARRAY_BUFFER);
    legacyJsonBuffers.add(empty);
    return empty;
  }

  type EncodedSegment =
    | { kind: 0; buf: Buffer; len: number }
    | { kind: 1; buf: Buffer; b64Len: number };

  const segments = new Array<EncodedSegment>(list.length);
  let totalBytes = 2 + (list.length - 1); // '[' + commas + ']'

  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (typeof item === 'string') {
      const strJson = Buffer.from(`{"type":"string","string":${JSON.stringify(item)}}`, 'utf8');
      segments[i] = { kind: 0, buf: strJson, len: strJson.length };
      totalBytes += strJson.length;
      continue;
    }

    const rawBuf = extractBinaryPayload(item);
    if (rawBuf) {
      const b64Len = Math.floor((rawBuf.length + 2) / 3) * 4;
      segments[i] = { kind: 1, buf: rawBuf, b64Len };
      totalBytes += LEGACY_B64_PREFIX.length + b64Len + LEGACY_B64_SUFFIX.length;
      continue;
    }

    throw new TypeError('Unsupported reply item');
  }

  const out = Buffer.allocUnsafe(totalBytes);
  let pos = 0;
  out[pos++] = 0x5b; // '['

  for (let i = 0; i < segments.length; i++) {
    if (i > 0) out[pos++] = 0x2c; // ','
    const seg = segments[i];
    if (seg.kind === 0) {
      seg.buf.copy(out, pos);
      pos += seg.len;
    } else {
      LEGACY_B64_PREFIX.copy(out, pos);
      pos += LEGACY_B64_PREFIX.length;
      if (seg.b64Len > 0) {
        pos += encodeBase64ToBuffer(seg.buf, out, pos);
      }
      LEGACY_B64_SUFFIX.copy(out, pos);
      pos += LEGACY_B64_SUFFIX.length;
    }
  }

  out[pos++] = 0x5d; // ']'
  const result = pos === totalBytes ? out : out.subarray(0, pos);
  legacyJsonBuffers.add(result);
  return result;
}

export function listToBase64(list: Array<ReplyItem>): Buffer {
  if (legacyReplyStorage.getStore() === true) {
    return listToLegacyJsonBuffer(list);
  }

  const packet: BackendReplyItem[] = list.map(item => {
    if (typeof item === 'string') {
      return {
        type: 'text',
        text: item,
      }
    }

    if (Buffer.isBuffer(item)) {
      return {
        type: 'image',
        mime: detectImageMime(item),
        data: item,
      }
    }

    if (isAudioReply(item)) {
      return {
        type: 'audio',
        mime: item.mime || 'audio/mpeg',
        data: item.data,
      }
    }

    if (isFileReply(item)) {
      return {
        type: 'file',
        mime: item.mime || 'application/octet-stream',
        filename: item.filename,
        data: item.data,
      }
    }

    throw new TypeError('Unsupported reply item')
  })

  const packed: Uint8Array = pack(packet);
  return Buffer.isBuffer(packed)
    ? packed
    : Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength);
}

export function sendBackendReply(req: Request, res: Response, list: Array<ReplyItem>): Response {
  if (req.app?.locals?.legacyTsugu === true) {
    return res.type('application/json').send(listToLegacyJsonBuffer(list));
  }
  return res.send(listToBase64(list));
}


function parseDateLiteral(input: string): Date | null {
    const match = input.trim().match(/^(\d{4})[.-](\d{2})[.-](\d{2})$/)
    if (!match) {
        return null;
    }

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);

    if (
        date.getFullYear() !== year ||
        date.getMonth() + 1 !== month ||
        date.getDate() !== day
    ) {
        return null;
    }

    return date;
}

function getDateStart(date: Date): number {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function getNextDateStart(date: Date): number {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime();
}

export function parseSearchDate(input: string): { rangeStart?: number; rangeEnd?: number } | null {
    const normalizedInput = input.trim().replace(/^＞/, '>').replace(/^＜/, '<');

    const relationMatch = normalizedInput.match(/^([<>])\s*(.+)$/);
    if (relationMatch) {
        const date = parseDateLiteral(relationMatch[2]);
        if (!date) {
            return null;
        }

        if (relationMatch[1] === '>') {
            return { rangeStart: getNextDateStart(date) };
        }

        return { rangeEnd: getDateStart(date) };
    }

    const rangeMatch = normalizedInput.match(/^(\d{4}[.-]\d{2}[.-]\d{2})\s*[-~]\s*(\d{4}[.-]\d{2}[.-]\d{2})$/)
    if (rangeMatch) {
        const startDate = parseDateLiteral(rangeMatch[1]);
        const endDate = parseDateLiteral(rangeMatch[2]);

        if (!startDate || !endDate) {
            return null;
        }

        const rangeStart = Math.min(getDateStart(startDate), getDateStart(endDate));
        const rangeEnd = Math.max(getNextDateStart(startDate), getNextDateStart(endDate));
        return { rangeStart, rangeEnd };
    }

    const date = parseDateLiteral(normalizedInput);
    if (!date) {
        return null;
    }

    return {
        rangeStart: getDateStart(date),
        rangeEnd: getNextDateStart(date),
    };
}
