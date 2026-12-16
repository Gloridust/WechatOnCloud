// 输入法合成回车守卫：
// 中文输入法里敲英文后按回车确认上屏时，Chrome / Firefox / Edge 会触发 isComposing=true 或 keyCode=229
// 的 keydown(Enter)；Safari 甚至会先派发 compositionend，再在同一事件轮派发 isComposing=false 的 keydown(Enter)。
// 返回 true 时表示本次 Enter 属于输入法确认上屏，不应触发「发送消息」。
export function isImeEnterEvent(
  e: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>,
  composing: boolean,
  justEndedComposition: boolean,
): boolean {
  return e.isComposing || e.keyCode === 229 || composing || justEndedComposition;
}
