/**
 * Client-side downscale + re-encode before upload.
 *
 * The upload endpoint streams the whole original file over the wire and only
 * converts to WebP after the bytes have arrived, so a 4096px phone photo pays
 * the full multi-megabyte transfer over a lossy link first. Shrinking in the
 * browser drops a 2.4 MB original to roughly 150 KB for the same visual result.
 *
 * Animated GIF/APNG and formats no browser can decode (HEIC/HEIF) are passed
 * through untouched — re-encoding them with canvas would lose frames.
 */

const MAX_EDGE = 2560
/** Files at or above this size are worth re-encoding even when already small enough. */
const MIN_BYTES = 1.2 * 1024 * 1024
/** Below this, decoding costs more than the transfer saves. */
const TINY_BYTES = 400 * 1024
const DEFAULT_QUALITY = 0.8
const JPEG_QUALITY = 0.82
/** Only keep the result when it is at least 10% smaller than the original. */
const MIN_GAIN = 0.9

const SKIP_TYPES = new Set(["image/gif", "image/svg+xml", "image/heic", "image/heif"])
const SAME_FORMAT_TYPES = new Set(["image/jpeg", "image/png", "image/webp"])

export interface CompressionPlan {
  /** 1 = keep dimensions, < 1 = downscale factor for the long edge. */
  scale: number
  reencode: boolean
}

export function planCompression(input: {
  width: number
  height: number
  bytes: number
  mime: string
}): CompressionPlan {
  if (SKIP_TYPES.has(input.mime) || input.width <= 0 || input.height <= 0) {
    return { scale: 1, reencode: false }
  }

  const longEdge = Math.max(input.width, input.height)
  const scale = longEdge > MAX_EDGE ? MAX_EDGE / longEdge : 1
  return { scale, reencode: scale < 1 || input.bytes >= MIN_BYTES }
}

function encodeMime(sourceMime: string, convertWebp: boolean): string {
  if (convertWebp) {
    return "image/webp"
  }
  return SAME_FORMAT_TYPES.has(sourceMime) ? sourceMime : "image/webp"
}

function qualityFor(targetMime: string, requested: number | undefined): number {
  if (typeof requested === "number" && requested > 0 && requested <= 1) {
    return requested
  }
  return targetMime === "image/jpeg" ? JPEG_QUALITY : DEFAULT_QUALITY
}

function extensionFor(mime: string): string {
  if (mime === "image/jpeg") {
    return "jpg"
  }
  if (mime === "image/png") {
    return "png"
  }
  return "webp"
}

function renameWithExt(name: string, mime: string): string {
  const base = name.replace(/\.[^./\\]+$/, "") || "image"
  return `${base}.${extensionFor(mime)}`
}

interface DecodedImage {
  source: CanvasImageSource
  width: number
  height: number
  release: () => void
}

async function decodeImage(file: File): Promise<DecodedImage | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" })
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      }
    } catch {
      // Fall through to the <img> decoder (older Safari, HEIC, ...).
    }
  }

  const url = URL.createObjectURL(file)
  try {
    const image = await new Promise<HTMLImageElement | null>((resolve) => {
      const element = new Image()
      element.onload = () => resolve(element)
      element.onerror = () => resolve(null)
      element.src = url
    })
    if (!image) {
      URL.revokeObjectURL(url)
      return null
    }
    return {
      source: image,
      width: image.naturalWidth || image.width,
      height: image.naturalHeight || image.height,
      release: () => URL.revokeObjectURL(url),
    }
  } catch {
    URL.revokeObjectURL(url)
    return null
  }
}

async function encodeImage(
  source: CanvasImageSource,
  width: number,
  height: number,
  mime: string,
  quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== "undefined") {
    try {
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext("2d")
      if (context) {
        context.drawImage(source, 0, 0, width, height)
        return await canvas.convertToBlob({ type: mime, quality })
      }
    } catch {
      // Fall back to a DOM canvas.
    }
  }

  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext("2d")
  if (!context) {
    return null
  }
  context.drawImage(source, 0, 0, width, height)
  return new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mime, quality)
  })
}

export interface CompressOptions {
  /** Mirrors the gallery setting: true = always deliver WebP. */
  convertWebp?: boolean
  /** 0–1, defaults to 0.8 for WebP (0.82 for JPEG). */
  quality?: number
}

/**
 * Returns the file to upload: either the original (nothing worth saving, or the
 * browser could not decode it) or a smaller re-encoded copy.
 */
export async function compressImageFile(file: File, options: CompressOptions = {}): Promise<File> {
  if (!file.type.startsWith("image/") || SKIP_TYPES.has(file.type) || file.size < TINY_BYTES) {
    return file
  }

  const decoded = await decodeImage(file)
  if (!decoded) {
    return file
  }

  try {
    const plan = planCompression({
      width: decoded.width,
      height: decoded.height,
      bytes: file.size,
      mime: file.type,
    })
    if (!plan.reencode) {
      return file
    }

    const width = Math.max(1, Math.round(decoded.width * plan.scale))
    const height = Math.max(1, Math.round(decoded.height * plan.scale))
    const targetMime = encodeMime(file.type, options.convertWebp === true)
    const blob = await encodeImage(decoded.source, width, height, targetMime, qualityFor(targetMime, options.quality))

    if (!blob || blob.size === 0 || blob.size >= file.size * MIN_GAIN) {
      return file
    }

    return new File([blob], renameWithExt(file.name, targetMime), {
      type: targetMime,
      lastModified: file.lastModified,
    })
  } catch {
    return file
  } finally {
    decoded.release()
  }
}
