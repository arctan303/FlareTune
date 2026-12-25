// 酷狗头像 softhead 同时支持 {size}/400/800 档位（实测 800×800 原图可拉取）。
// 头像可能被包装在 /media/covers/kugou?url=... 查询参数里（URL 编码），两种形态都要识别。
export function upgradeKugouSoftheadUrl(value, size = 800) {
  if (typeof value !== 'string' || !value) return '';
  const target = String(size);
  return value
    .replace(/\/softhead\/(?:\{size\}|400)\//iu, `/softhead/${target}/`)
    .replace(/%2fsofthead%2f(?:%7bsize%7d|400)%2f/iu, `%2Fsofthead%2F${target}%2F`);
}
