import { Server } from "@/types/Server";
import { tsuguUser } from "@/database/userDB";
import { pack, unpack } from 'msgpackr'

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

export function listToBase64(list: Array<ReplyItem>): Buffer {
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

  return Buffer.from(pack(packet))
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
