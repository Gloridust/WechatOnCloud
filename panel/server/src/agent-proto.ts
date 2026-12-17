// 面板 ↔ woc-agent 的帧格式（与 panel/agent/proto.go 一致）：
//   [u32 BE 头长][u32 BE 载荷长][JSON 头][载荷]
// 单独成文件、没有副作用，便于单元测试（agent-proto.test.ts）。

export const MAX_HEAD = 4 << 20;
export const MAX_PAYLOAD = 80 << 20;

export interface Frame {
  head: Record<string, any>;
  payload: Buffer;
}

export function encodeFrame(head: object, payload?: Buffer): Buffer {
  const hb = Buffer.from(JSON.stringify(head), 'utf8');
  const p = payload || Buffer.alloc(0);
  const hdr = Buffer.alloc(8);
  hdr.writeUInt32BE(hb.length, 0);
  hdr.writeUInt32BE(p.length, 4);
  return Buffer.concat([hdr, hb, p]);
}

// 流式拆帧。只在凑够一整帧时才拼接：取回几十 MB 的剪贴板图片时，若每来一段都把已收的拼一遍会是平方级的拷贝。
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private buffered = 0;

  /** 喂入一段数据，返回这次凑齐的帧（可能 0 个或多个）；帧不合法时抛错，之后这个解码器不应再用。 */
  push(b: Buffer): Frame[] {
    const out: Frame[] = [];
    if (b.length) {
      this.chunks.push(b);
      this.buffered += b.length;
    }
    while (this.buffered >= 8) {
      if (this.chunks[0].length < 8) this.chunks = [Buffer.concat(this.chunks, this.buffered)];
      const h = this.chunks[0].readUInt32BE(0);
      const p = this.chunks[0].readUInt32BE(4);
      if (!h || h > MAX_HEAD || p > MAX_PAYLOAD) throw new Error(`不合法的帧（头 ${h}、载荷 ${p}）`);
      const need = 8 + h + p;
      if (this.buffered < need) break;
      const buf = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.buffered);
      const rest = buf.subarray(need);
      this.chunks = rest.length ? [rest] : [];
      this.buffered = rest.length;
      let head: any;
      try {
        head = JSON.parse(buf.subarray(8, 8 + h).toString('utf8'));
      } catch {
        throw new Error('不合法的 JSON 帧头');
      }
      if (!head || typeof head !== 'object') throw new Error('帧头不是 JSON 对象');
      out.push({ head, payload: buf.subarray(8 + h, need) });
    }
    return out;
  }
}
