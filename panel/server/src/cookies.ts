// WebSocket 升级请求不经过 @fastify/cookie，这里自己解析 Cookie 头。
export function parseCookies(header?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const raw = part.slice(idx + 1).trim();
    let val = raw;
    try {
      val = decodeURIComponent(raw);
    } catch {
      // 同域其它服务（如 authelia_session）的值可能含裸 %，不是合法百分号编码：保留原值。
      // 这里跑在 WS 升级回调里，抛出的 URIError 没人接，会把整个面板进程带崩（#215）。
    }
    out[part.slice(0, idx).trim()] = val;
  }
  return out;
}
