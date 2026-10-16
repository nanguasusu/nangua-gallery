import { Hono } from "hono"
import type { Env } from "../types/env"
import { jsonError } from "../utils/response"
import { objectKeyFromTransformPath } from "../services/imageTransform"
import { serveThumbnail } from "../services/thumbnailResponse"

export const publicThumbnailRoutes = new Hono<{ Bindings: Env }>()
const WIDTHS = new Set(["400", "800", "1600"])

publicThumbnailRoutes.use("*", async (c, next) => {
  await next()
  if (!c.res.ok) c.header("Cache-Control", "no-store")
})

// These object keys already have public R2 URLs. Gallery management stays private.
publicThumbnailRoutes.get("/:width/*", async (c) => {
  const width = c.req.param("width")
  if (!WIDTHS.has(width) || new URL(c.req.url).search) {
    return jsonError(c, 400, "VALIDATION_ERROR", "仅支持 400、800、1600 三档宽度，不接受查询参数")
  }
  const key = objectKeyFromTransformPath(c.req.path, `/thumb/${width}/`)
  if (!key) return jsonError(c, 400, "VALIDATION_ERROR", "图片键无效")
  return serveThumbnail(
    c,
    key,
    {
      width: Number(width),
      fit: "scale-down",
      quality: 80,
    },
    "public",
  )
})
