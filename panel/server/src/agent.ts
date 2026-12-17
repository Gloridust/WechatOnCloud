// 实例内输入代理 woc-agent 的面板侧（agent 本体见 panel/agent/）。
//
// 为什么要它：打字、按键、粘贴此前每一下都要 docker exec 起 sh + xclip + xdotool（几十到上百毫秒，弱机更多），
// 打字时与 VNC 直发的按键互相抢跑（#155 #151 #201），xclip 遇上大内容还会和 Xvnc 一起卡死（#165 #159）。
// agent 是常驻在实例里的一个小程序，面板与它之间是一条有序的帧通道（docker exec 的 stdin / stdout），
// 每个操作只是一次读写，剪贴板由它自己持有、正确实现分段传输。
//
// 投放：二进制跟着面板镜像走（/app/agent/woc-agent，与面板同架构 = 与实例同架构），第一次用到时
// putArchive 拷进实例的 /tmp（按内容哈希命名，旧版本顺手删掉），再以 abc 身份经 exec 拉起。
// 不依赖实例镜像里的任何东西（静态编译），所以老实例不用「升级实例」就能用上；修输入类问题只需更新面板。
// 拉不起来（面板镜像里没有、架构不对、容器还没就绪……）就返回 null，调用方退回原来的 exec 路径（架构守则 R5）。
//
// 边界（R3）：实例里只多一个 ~4MB 的文件（同名覆盖，旧版本启动时删除）；面板内存里每个实例一条连接，
// 待回应的请求有超时；agent 的日志逐行转进实例日志并限流。

import Docker from 'dockerode';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { PassThrough, type Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { appendInstanceLog, appendPanelLog } from './logs.js';
import { tarSingleFile } from './tar.js';
import { encodeFrame, FrameDecoder } from './agent-proto.js';
import type { Instance } from './store.js';

const docker = new Docker();

const AGENT_BIN = process.env.WOC_AGENT_BIN || fileURLToPath(new URL('../agent/woc-agent', import.meta.url));
// 逃生开关：WOC_AGENT=0 全部退回旧路径（新机制出问题时，改 .env 后 docker compose up -d 即可）
const ENABLED = !/^(0|false|off|no)$/i.test((process.env.WOC_AGENT || '').trim());
const PROTO = 1;

export class AgentError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface AgentReply {
  head: Record<string, any>;
  payload: Buffer;
}

let binCache: { buf: Buffer; hash: string } | null | undefined;
function agentBinary(): { buf: Buffer; hash: string } | null {
  if (binCache !== undefined) return binCache;
  try {
    const buf = readFileSync(AGENT_BIN);
    binCache = { buf, hash: createHash('sha256').update(buf).digest('hex').slice(0, 12) };
  } catch (e: any) {
    binCache = null;
    appendPanelLog('WARN', `面板镜像里没有实例输入代理 woc-agent（${AGENT_BIN}：${e?.code || e?.message || e}），输入走旧路径`);
  }
  return binCache;
}

class Session {
  private nextId = 1;
  private pending = new Map<number, { resolve: (r: AgentReply) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private decoder = new FrameDecoder();
  private errTail = '';
  closed = false;
  version = '';
  caps: string[] = [];
  readonly startedAt = Date.now();

  constructor(
    readonly inst: Instance,
    private stream: Duplex,
  ) {
    const out = new PassThrough();
    const err = new PassThrough();
    docker.modem.demuxStream(stream, out, err);
    out.on('data', (b: Buffer) => this.onData(b));
    err.on('data', (b: Buffer) => this.onStderr(b));
    const end = (why: string) => this.close(why);
    stream.on('end', () => end('agent 进程已退出'));
    stream.on('close', () => end('与 agent 的连接已关闭'));
    stream.on('error', (e: any) => end(`与 agent 的连接出错：${e?.message || e}`));
  }

  private onData(b: Buffer): void {
    let frames;
    try {
      frames = this.decoder.push(b);
    } catch (e: any) {
      this.close(`agent 回了${e?.message || '不合法的数据'}`);
      return;
    }
    for (const { head, payload } of frames) {
      const w = this.pending.get(Number(head.id));
      if (!w) continue;
      this.pending.delete(Number(head.id));
      clearTimeout(w.timer);
      if (head.ok) w.resolve({ head, payload });
      else w.reject(new AgentError(String(head.code || 'internal'), String(head.error || 'agent 操作失败')));
    }
  }

  get busy(): boolean {
    return this.pending.size > 0;
  }

  // agent 的 stderr 逐行进实例日志：每条会话最多 50 行，免得出问题时刷爆（R3）
  private logged = 0;
  private onStderr(b: Buffer): void {
    const text = this.errTail + b.toString('utf8');
    const lines = text.split('\n');
    this.errTail = lines.pop() || '';
    for (const line of lines) {
      if (!line.trim() || this.logged >= 50) continue;
      this.logged++;
      appendInstanceLog(this.inst.id, `[agent] ${line.replace(/^woc-agent: /, '').slice(0, 300)}`);
      if (this.logged === 50) appendInstanceLog(this.inst.id, '[agent] 日志过多，本次会话之后的不再记录');
    }
  }

  request(op: string, fields: Record<string, unknown>, payload: Buffer | undefined, timeoutMs: number): Promise<AgentReply> {
    if (this.closed) return Promise.reject(new AgentError('closed', '与 agent 的连接已关闭'));
    const id = this.nextId++;
    return new Promise<AgentReply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new AgentError('timeout', `agent ${timeoutMs / 1000} 秒没有回应（${op}）`));
        // 回应可能只是来晚了，但后面的回应会全部错位等待：直接断开，下次重新拉起
        this.close(`${op} 超时`);
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.stream.write(encodeFrame({ id, op, ...fields }, payload));
      } catch (e: any) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(new AgentError('closed', `写入 agent 失败：${e?.message || e}`));
      }
    });
  }

  close(why: string): void {
    if (this.closed) return;
    this.closed = true;
    // 已经发出去、还没等到回应的请求：agent 可能已经做完了（只是回应没回来），记为 lost——调用方不能当成没做而重做一遍
    for (const [, w] of this.pending) {
      clearTimeout(w.timer);
      w.reject(new AgentError('lost', why));
    }
    this.pending.clear();
    try {
      this.stream.end(); // stdin 关闭 → agent 收尾（剪贴板交给 xclip）后退出
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      try {
        this.stream.destroy();
      } catch {
        /* ignore */
      }
    }, 3000).unref?.();
    if (sessions.get(this.inst.id)?.session === this) sessions.delete(this.inst.id);
  }
}

// 一次性 exec，收集输出（只给启动前的检查用）
async function execOnce(c: Docker.Container, cmd: string[], user: string): Promise<string> {
  const exec = await c.exec({ Cmd: cmd, AttachStdout: true, AttachStderr: true, Tty: false, User: user });
  const stream = await exec.start({ hijack: true, stdin: false });
  return new Promise<string>((resolve, reject) => {
    let out = '';
    const sink = new PassThrough();
    sink.on('data', (b: Buffer) => (out += b.toString('utf8')));
    docker.modem.demuxStream(stream, sink, new PassThrough());
    stream.on('end', () => resolve(out));
    stream.on('error', reject);
  });
}

// 拉起有总时限：docker exec / putArchive 在容器卡住时可能一直不返回，不能让所有输入都挂在这里等（到点即退回旧路径）
const START_TIMEOUT_MS = 15_000;
function startSession(inst: Instance): Promise<Session> {
  let timedOut = false;
  const started = startSessionInner(inst, () => timedOut);
  return new Promise<Session>((resolve, reject) => {
    const t = setTimeout(() => {
      timedOut = true;
      reject(new AgentError('timeout', `${START_TIMEOUT_MS / 1000} 秒内没能启动`));
    }, START_TIMEOUT_MS);
    t.unref?.();
    started.then(
      (s) => {
        clearTimeout(t);
        if (timedOut) s.close('启动超时后才就绪，丢弃');
        else resolve(s);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

async function startSessionInner(inst: Instance, cancelled: () => boolean): Promise<Session> {
  const bin = agentBinary();
  if (!bin) throw new AgentError('unavailable', '面板镜像里没有 woc-agent');
  const c = docker.getContainer(inst.containerName);
  const name = `woc-agent-${bin.hash}`;
  const path = `/tmp/${name}`;
  // 检查是否已拷过这一版，顺手删掉旧版本（文件属 abc，abc 自己能删）
  const probe = await execOnce(
    c,
    ['sh', '-c', `for f in /tmp/woc-agent-*; do [ "$f" = ${path} ] || rm -f "$f" 2>/dev/null; done; [ -x ${path} ] && echo present || true`],
    'abc',
  );
  if (!probe.includes('present')) {
    await c.putArchive(tarSingleFile(name, bin.buf, 0o755), { path: '/tmp' });
  }
  if (cancelled()) throw new AgentError('timeout', '启动超时');
  const exec = await c.exec({
    Cmd: [path, '--stdio'],
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
    User: 'abc',
  });
  const stream = (await exec.start({ hijack: true, stdin: true })) as unknown as Duplex;
  const s = new Session(inst, stream);
  try {
    const r = await s.request('hello', { proto: PROTO }, undefined, 5000);
    if (Number(r.head.proto) !== PROTO) throw new AgentError('proto', `agent 协议版本不符（${r.head.proto}）`);
    s.version = String(r.head.version || '');
    s.caps = Array.isArray(r.head.caps) ? r.head.caps.map(String) : [];
    return s;
  } catch (e) {
    s.close('握手失败');
    throw e;
  }
}

interface Slot {
  session: Session | null;
  starting: Promise<Session> | null;
}
const sessions = new Map<string, Slot>();
// 连续拉起失败的实例冷却一段时间、期间走旧路径，免得每打一个字都白试一次
const startFailures = new Map<string, number[]>();
const cooldownUntil = new Map<string, number>();
const COOLDOWN_MS = 10 * 60 * 1000;
const lastError = new Map<string, string>();

function noteStartFailure(inst: Instance, e: any): void {
  const now = Date.now();
  const list = (startFailures.get(inst.id) || []).filter((t) => now - t < COOLDOWN_MS);
  list.push(now);
  startFailures.set(inst.id, list);
  const msg = e?.message || String(e);
  lastError.set(inst.id, msg);
  if (list.length >= 3) {
    cooldownUntil.set(inst.id, now + COOLDOWN_MS);
    startFailures.delete(inst.id);
    appendInstanceLog(inst.id, `[agent] 连续 ${list.length} 次没能启动输入代理（${msg}），${COOLDOWN_MS / 60000} 分钟内输入走旧路径`);
  } else {
    appendInstanceLog(inst.id, `[agent] 启动输入代理失败（${msg}），本次输入走旧路径`);
  }
}

async function getSession(inst: Instance): Promise<Session | null> {
  if (!ENABLED || !agentBinary()) return null;
  if ((cooldownUntil.get(inst.id) || 0) > Date.now()) return null;
  let slot = sessions.get(inst.id);
  if (slot?.session && !slot.session.closed) return slot.session;
  if (!slot) {
    slot = { session: null, starting: null };
    sessions.set(inst.id, slot);
  }
  if (!slot.starting) {
    const s0 = slot;
    s0.starting = startSession(inst)
      .then(
        (s) => {
          s0.session = s;
          sessions.set(inst.id, s0);
          startFailures.delete(inst.id);
          lastError.delete(inst.id);
          appendInstanceLog(inst.id, `[agent] 输入代理已就绪（${s.version}）`);
          return s;
        },
        (e) => {
          // 失败只记一次（同时在等这次启动的请求可能有好几个）
          if (sessions.get(inst.id) === s0 && !s0.session) sessions.delete(inst.id);
          noteStartFailure(inst, e);
          throw e;
        },
      )
      .finally(() => {
        s0.starting = null;
      });
  }
  try {
    return await slot.starting!;
  } catch {
    return null;
  }
}

export function agentEnabled(): boolean {
  return ENABLED && !!agentBinary();
}

/**
 * 经 agent 执行一个操作。返回 null = agent 用不了（没启用 / 拉不起来），调用方走旧路径；
 * 抛 AgentError = agent 执行了但失败，按 code 决定告诉用户还是退回旧路径（见 isUserFacing）。
 */
export async function agentCall(
  inst: Instance,
  op: string,
  fields: Record<string, unknown>,
  payload?: Buffer,
  timeoutMs = 6000,
): Promise<AgentReply | null> {
  const s = await getSession(inst);
  if (!s) return null;
  try {
    return await s.request(op, fields, payload, timeoutMs);
  } catch (e: any) {
    if (e instanceof AgentError) lastError.set(inst.id, `${op}：${e.message}`);
    throw e;
  }
}

// 这些错误是「用户该知道」的结果（没有焦点、剪贴板里没图……），不是 agent 坏了，不应退回旧路径重做一遍
const USER_FACING = new Set(['no_focus', 'no_image', 'too_large', 'bad_request']);
export function isUserFacing(e: unknown): e is AgentError {
  return e instanceof AgentError && USER_FACING.has(e.code);
}

export function closeAgent(instId: string, why = '实例停止'): void {
  sessions.get(instId)?.session?.close(why);
  sessions.delete(instId);
}

// 诊断包 / 日志用：每个实例的 agent 状态
export function agentStatus(instId: string): string {
  if (!ENABLED) return '已关闭（WOC_AGENT=0）';
  const bin = agentBinary();
  if (!bin) return '面板镜像里没有 woc-agent';
  const s = sessions.get(instId)?.session;
  const cd = cooldownUntil.get(instId) || 0;
  const err = lastError.get(instId);
  if (s && !s.closed) return `运行中 ${s.version}（${Math.round((Date.now() - s.startedAt) / 60000)} 分钟）${err ? `；最近错误：${err}` : ''}`;
  if (cd > Date.now()) return `冷却中（${Math.ceil((cd - Date.now()) / 60000)} 分钟后再试）${err ? `；${err}` : ''}`;
  return `未启动（版本 ${bin.hash}）${err ? `；最近错误：${err}` : ''}`;
}

// 心跳：每分钟 ping 一次活着的会话，既让 socket 代理之类的中间层不因空闲断开，也及早发现失联的会话
setInterval(() => {
  for (const [, slot] of sessions) {
    const s = slot.session;
    // 有请求在途时不插 ping：agent 是顺序执行的，ping 会排在大图读取之类的后面，等不到就把好好的会话断了
    if (!s || s.closed || s.busy) continue;
    s.request('ping', {}, undefined, 15_000).catch(() => {});
  }
}, 60_000).unref();
