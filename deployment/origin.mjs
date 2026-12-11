// Accept a complete application origin, including platform-provided hostnames.
// Reject before URL normalization so a /p/id or /x/.. path cannot become '/'.
export function normalizePublicOrigin(value) {
  const invalid = () => new Error('公开地址必须是完整的 HTTPS 根地址，不含路径、凭据、查询或片段。')
  if (typeof value !== 'string') throw invalid()
  const input = value.trim()
  if (!/^https:\/\/[^\s\\/?#]+\/?$/i.test(input)) throw invalid()
  let url
  try { url = new URL(input) } catch { throw invalid() }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw invalid()
  return url.origin
}
