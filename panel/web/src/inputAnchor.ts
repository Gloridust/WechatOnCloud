// 转发输入条「文本框锚点」与输入法回车守卫。
//
// 背景 1（转发模式文本消失）：
//   转发模式下，面板把底部输入条的文本经 xclip + Ctrl+V 贴进容器。若用户没在远程桌面里点中
//   真正的文本框，Ctrl+V 会落空但 xdotool 仍返回成功，输入条随即被清空、辛苦打好的内容彻底消失。
//   解决：在同源 KasmVNC iframe 里监听用户对画面的点击，并通过 KasmVNC 同步过来的光标位图
//   判断鼠标点到的是不是 I-beam（文本光标）。只有左键点到文本光标区域才建立输入锚点；
//   没建立锚点或点了非文本区域（联系人、按钮、空白处、右键菜单等）时，用户仍可在底部打字，
//   但发送按钮置灰、回车不发且保留文本。
//
// 背景 2（输入法中英混输回车误发）：
//   中文输入法里敲英文后按回车确认上屏时，Chrome/Firefox 会触发 isComposing=true / keyCode=229
//   的 keydown(Enter)；Safari 甚至会先派发 compositionend，再在同一事件轮里派发 isComposing=false
//   的 keydown(Enter)。未守卫时会把“确认英文上屏”的回车当成“发送消息”。

export interface CursorHotspot {
  x: number;
  y: number;
}

// 识别 RGBA 光标位图是否为文本输入光标（I-beam / xterm）。
// 特征：瘦高（高 >= 宽 * 1.75）、中间 50% 高度是一条居中的细竖杠；若已知热点，热点须在字形中心附近。
// 已在容器内 Adwaita 全部 57 种光标 × 5 种尺寸（24/32/48/64/96）上验证：xterm 5/5 命中、其余 56 种 0 误判。
export function isIBeamCursorRgba(
  width: number,
  height: number,
  rgba: ArrayLike<number>,
  hotspot?: CursorHotspot | null,
): boolean {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return false;

  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  const rowMin = new Int32Array(height).fill(width);
  const rowMax = new Int32Array(height).fill(-1);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgba[rowOff + x * 4 + 3] >= 96) {
        if (x < rowMin[y]) rowMin[y] = x;
        if (x > rowMax[y]) rowMax[y] = x;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return false;
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  if (bh < 8 || bw < 1) return false;
  // 1. 必须显著瘦高（箭头、双向缩放箭头、手形、十字等高宽比均 <= 1.67）
  if (bh < bw * 1.75) return false;

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  // 2. 热点若已知，必须靠近字形中心（箭头在左上角、手形偏上）
  if (hotspot) {
    if (Math.abs(hotspot.x - cx) > Math.max(2.5, bw * 0.35)) return false;
    if (Math.abs(hotspot.y - cy) > Math.max(3.0, bh * 0.28)) return false;
  }

  // 3. 中部 50% 的每一行应构成连续、细且水平居中的竖杠
  const yStart = minY + Math.floor(bh * 0.25);
  const yEnd = maxY - Math.floor(bh * 0.25);
  const totalMid = yEnd - yStart + 1;
  if (totalMid <= 0) return false;

  const maxStem = Math.max(4, bw * 0.62);
  const thinBar = bw <= bh * 0.25;
  let nonEmpty = 0;
  for (let y = yStart; y <= yEnd; y++) {
    if (rowMax[y] < rowMin[y]) continue;
    nonEmpty++;
    const span = rowMax[y] - rowMin[y] + 1;
    if (!thinBar && span > maxStem) return false;
    const rcx = (rowMin[y] + rowMax[y]) / 2;
    if (Math.abs(rcx - cx) > Math.max(2.0, bw * 0.25)) return false;
  }
  return nonEmpty >= totalMid * 0.8;
}

// 从 KasmVNC 写在 canvas.style.cursor 上的 `url("data:image/png;base64,...") 11 12, default` 提取热点坐标。
export function parseCursorHotspot(cursorStyle: string): CursorHotspot | null {
  const m = cursorStyle.match(/^url\([^)]+\)\s*(\d+)\s+(\d+)/);
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]) };
}

// 判断本次 Enter keydown 是否属于输入法合成确认（不应触发发送）。
// 覆盖 Chrome / Firefox / Edge（isComposing=true 或 keyCode=229）及 Safari（compositionend 紧接 keydown）。
export function isImeEnterEvent(
  e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>,
  composing: boolean,
  justEndedComposition: boolean,
): boolean {
  return e.isComposing || e.keyCode === 229 || composing || justEndedComposition;
}

function isVncScreenCanvas(el: EventTarget | null): el is HTMLCanvasElement {
  if (!el || typeof el !== 'object') return false;
  const elem = el as HTMLElement;
  if (elem.tagName !== 'CANVAS') return false;
  // 排除 KasmVNC 的光标渲染 canvas（pointer-events: none）与多屏排列小部件
  if (elem.style?.pointerEvents === 'none') return false;
  if (elem.id === 'noVNC_multiMonitorWidget') return false;
  return true;
}

// KasmVNC 的 Cursor 类（不论桌面还是触屏）都会往 document.body 挂一个 fixed + pointer-events: none 的 canvas，
// 每次收到远端光标包时先把原始 RGBA 像素同步 putImageData 进去。
function findCursorCanvas(doc: Document): HTMLCanvasElement | null {
  const children = doc.body?.children;
  if (!children) return null;
  for (let i = children.length - 1; i >= 0; i--) {
    const el = children[i];
    if (
      el.tagName === 'CANVAS' &&
      (el as HTMLElement).style.position === 'fixed' &&
      (el as HTMLElement).style.pointerEvents === 'none'
    ) {
      return el as HTMLCanvasElement;
    }
  }
  return null;
}

type CursorProbe = 'ibeam' | 'other' | 'unavailable';

// 监听同源 KasmVNC iframe 内的点击与光标变化，报告「是否已用鼠标点到文本框」。
export function installInputAnchorDetector(
  doc: Document,
  onAnchorChange: (anchored: boolean) => void,
): () => void {
  let anchored = false;
  let seenLocalCursor = false;
  let pendingClick: { x: number; y: number; until: number; canvas: HTMLCanvasElement } | null = null;
  let pendingTimers: number[] = [];

  const dataUrlCache = new Map<string, boolean>();
  const dataUrlPending = new Map<string, Promise<boolean>>();

  const setAnchored = (next: boolean) => {
    if (anchored === next) return;
    anchored = next;
    onAnchorChange(next);
  };

  const clearPending = () => {
    pendingClick = null;
    for (const t of pendingTimers) window.clearTimeout(t);
    pendingTimers = [];
  };

  const classifyDataUrl = (cursorStyle: string): Promise<boolean> | null => {
    const m = cursorStyle.match(/^url\(["']?(data:image\/[^"')]+)["']?\)\s*(\d+)\s+(\d+)/);
    if (!m) return null;
    const key = cursorStyle;
    if (dataUrlCache.has(key)) return Promise.resolve(dataUrlCache.get(key)!);
    const existing = dataUrlPending.get(key);
    if (existing) return existing;
    const [, dataUrl, hotX, hotY] = m;
    const p = new Promise<boolean>((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth || img.width;
          c.height = img.naturalHeight || img.height;
          const ctx = c.getContext('2d');
          if (!ctx || !c.width || !c.height) {
            dataUrlCache.set(key, false);
            resolve(false);
            return;
          }
          ctx.drawImage(img, 0, 0);
          const data = ctx.getImageData(0, 0, c.width, c.height).data;
          const hit = isIBeamCursorRgba(c.width, c.height, data, { x: Number(hotX), y: Number(hotY) });
          dataUrlCache.set(key, hit);
          resolve(hit);
        } catch {
          dataUrlCache.set(key, false);
          resolve(false);
        } finally {
          dataUrlPending.delete(key);
        }
      };
      img.onerror = () => {
        dataUrlCache.set(key, false);
        dataUrlPending.delete(key);
        resolve(false);
      };
      img.src = dataUrl;
    });
    dataUrlPending.set(key, p);
    return p;
  };

  const probeCursorSync = (vncCanvas: HTMLCanvasElement): CursorProbe => {
    const styleCursor = vncCanvas.style.cursor || '';
    if (styleCursor === 'text' || styleCursor === 'vertical-text') {
      seenLocalCursor = true;
      return 'ibeam';
    }

    // 优先同步读取 KasmVNC 的光标位图 canvas（桌面和触屏都会写入，零异步延迟）
    const cursorCanvas = findCursorCanvas(doc);
    if (cursorCanvas && cursorCanvas.width > 0 && cursorCanvas.height > 0) {
      seenLocalCursor = true;
      try {
        const ctx = cursorCanvas.getContext('2d');
        if (ctx) {
          const { width, height } = cursorCanvas;
          const data = ctx.getImageData(0, 0, width, height).data;
          const hot = parseCursorHotspot(styleCursor);
          return isIBeamCursorRgba(width, height, data, hot) ? 'ibeam' : 'other';
        }
      } catch {
        /* 退回按 style.cursor 判定 */
      }
    }

    // 兜底：若未来 KasmVNC 不再挂光标 canvas，尝试从 style.cursor 的 data URL 解码
    if (styleCursor.startsWith('url(')) {
      seenLocalCursor = true;
      const cached = dataUrlCache.get(styleCursor);
      if (cached !== undefined) return cached ? 'ibeam' : 'other';
      const p = classifyDataUrl(styleCursor);
      if (p) void p.then(() => checkPendingClick());
      return 'other';
    }

    // 用户若在 KasmVNC 侧边栏手动关闭了「本地光标」，远端不再下发光标位图，无法识别 I-beam；
    // 仅在这种明确关闭且从未收到本地光标的情况下降级为「点画面即建立锚点」，避免永久锁死。
    const localCursorSetting = doc.getElementById('noVNC_setting_prefer_local_cursor') as HTMLInputElement | null;
    if (!seenLocalCursor && localCursorSetting && !localCursorSetting.checked) {
      return 'unavailable';
    }
    return 'other';
  };

  const checkPendingClick = () => {
    const p = pendingClick;
    if (!p) return;
    if (Date.now() > p.until) {
      clearPending();
      return;
    }
    const res = probeCursorSync(p.canvas);
    if (res === 'ibeam' || res === 'unavailable') {
      clearPending();
      setAnchored(true);
    }
  };

  let observedVncCanvas: HTMLCanvasElement | null = null;
  let observedCursorCanvas: HTMLCanvasElement | null = null;
  const attrObserver = new MutationObserver(() => {
    checkPendingClick();
  });

  const ensureObserved = (vncCanvas: HTMLCanvasElement) => {
    if (observedVncCanvas !== vncCanvas) {
      observedVncCanvas = vncCanvas;
      try {
        attrObserver.observe(vncCanvas, { attributes: true, attributeFilter: ['style'] });
      } catch {
        /* ignore */
      }
    }
    const cc = findCursorCanvas(doc);
    if (cc && observedCursorCanvas !== cc) {
      observedCursorCanvas = cc;
      try {
        attrObserver.observe(cc, { attributes: true, attributeFilter: ['width', 'height', 'style'] });
      } catch {
        /* ignore */
      }
    }
  };

  const onPointerDown = (ev: Event) => {
    const e = ev as PointerEvent | MouseEvent;
    if ('isPrimary' in e && e.isPrimary === false) return;
    if (!isVncScreenCanvas(e.target)) return;
    const vncCanvas = e.target;
    ensureObserved(vncCanvas);

    // 右键 / 中键（通常弹出菜单或滚动，会使文本框失焦）：直接取消锚点
    if (e.button !== 0) {
      clearPending();
      setAnchored(false);
      return;
    }

    const res = probeCursorSync(vncCanvas);
    if (res === 'ibeam' || res === 'unavailable') {
      clearPending();
      setAnchored(true);
      return;
    }

    // 点下瞬间还不是文本光标：先清掉锚点；并开一个短暂观察窗（450ms），
    // 兼容触屏点击或快速移动后立即点击时远端光标包稍晚几十毫秒到达的场景。
    // 只要指针再移动超过 10px 立即取消观察窗，保证「纯悬停不点击」绝不会激活锚点。
    clearPending();
    setAnchored(false);
    pendingClick = { x: e.clientX, y: e.clientY, until: Date.now() + 450, canvas: vncCanvas };
    pendingTimers.push(
      window.setTimeout(checkPendingClick, 120),
      window.setTimeout(checkPendingClick, 300),
      window.setTimeout(clearPending, 460),
    );
  };

  const onPointerMove = (ev: Event) => {
    if (!pendingClick) return;
    const e = ev as PointerEvent | MouseEvent;
    if (Math.hypot(e.clientX - pendingClick.x, e.clientY - pendingClick.y) > 10) {
      clearPending();
    }
  };

  const onKeyDown = (ev: Event) => {
    const e = ev as KeyboardEvent;
    // Esc 常用于关闭弹窗或退出搜索框，稳妥起见撤销锚点
    if (e.key === 'Escape') {
      clearPending();
      setAnchored(false);
    }
  };

  const downEv = 'PointerEvent' in window ? 'pointerdown' : 'mousedown';
  const moveEv = 'PointerEvent' in window ? 'pointermove' : 'mousemove';
  doc.addEventListener(downEv, onPointerDown, true);
  doc.addEventListener(moveEv, onPointerMove, true);
  doc.addEventListener('keydown', onKeyDown, true);

  return () => {
    clearPending();
    attrObserver.disconnect();
    doc.removeEventListener(downEv, onPointerDown, true);
    doc.removeEventListener(moveEv, onPointerMove, true);
    doc.removeEventListener('keydown', onKeyDown, true);
  };
}
