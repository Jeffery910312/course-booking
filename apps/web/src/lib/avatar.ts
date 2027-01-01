const maxOutput = 120 * 1024
const types = ['image/png', 'image/jpeg', 'image/webp']
function matchesHeader(type: string, bytes: string) {
  if (type === 'image/png') return bytes.startsWith('\x89PNG\r\n\x1a\n')
  if (type === 'image/jpeg') return bytes.startsWith('\xff\xd8\xff')
  return type === 'image/webp' && bytes.startsWith('RIFF') && bytes.slice(8, 12) === 'WEBP'
}

// Match the API's canonical base64 and binary header checks, including for demo requests.
export function validAvatarData(value: unknown, limit = 128 * 1024): value is string {
  if (typeof value !== 'string' || value.length > 200000) return false
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(value)
  if (!match) return false
  try {
    const bytes = atob(match[2])
    return bytes.length <= limit && matchesHeader(match[1], bytes) && btoa(bytes) === match[2]
  } catch { return false }
}

export function avatarSource(value?: string | null) {
  if (!value) return
  if (value.startsWith('data:')) return validAvatarData(value) ? value : undefined
  if (import.meta.env.VITE_DEMO_MODE === 'true' && value === import.meta.env.BASE_URL + 'icon-192.png') return value
  // Only server-provided LINE profile pictures may be remote.
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^(?:profile|obs|obs-tw)\.line-scdn\.net$/.test(url.hostname) &&
        !/\.(?:svgz?|gif)$/i.test(url.pathname)) return value
  } catch { /* Untrusted or incomplete source. */ }
}

async function decode(file: File) {
  if (typeof createImageBitmap === 'function') {
    try {
      const image = await createImageBitmap(file)
      return { image, release: () => image.close() }
    } catch { /* Safari may only decode this format through an image element. */ }
  }
  const url = URL.createObjectURL(file)
  const release = () => URL.revokeObjectURL(url)
  const image = new Image()
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = reject
      image.src = url
    })
    return { image, release }
  } catch {
    release()
    throw new Error('無法讀取這張圖片，請重新選擇。')
  }
}

export async function processAvatarFile(file: File): Promise<string> {
  if (file.size > 10 * 1024 * 1024) throw new Error('原始圖片請勿超過 10 MB。')
  if (!types.includes(file.type) || !matchesHeader(file.type, String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer())))) {
    throw new Error('僅接受 PNG、JPEG 或 WebP 圖片。')
  }
  const { image, release } = await decode(file)
  try {
    const width = image instanceof HTMLImageElement ? image.naturalWidth : image.width
    const height = image instanceof HTMLImageElement ? image.naturalHeight : image.height
    const side = Math.min(width, height)
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!side || !ctx) throw new Error('無法處理圖片，請更換圖片或瀏覽器。')
    for (const size of [256, 192]) {
      canvas.width = canvas.height = size
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, size, size)
      ctx.drawImage(image, (width-side)/2, (height-side)/2, side, side, 0, 0, size, size)
      for (const quality of [0.86, 0.72, 0.56]) {
        let data = canvas.toDataURL('image/webp', quality)
        if (!data.startsWith('data:image/webp;')) data = canvas.toDataURL('image/jpeg', quality)
        if (validAvatarData(data, maxOutput)) return data
      }
    }
    throw new Error('壓縮後仍超過 120 KB，請選擇另一張圖片。')
  } finally { release() }
}
