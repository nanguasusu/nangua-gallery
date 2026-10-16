import { Hono } from "hono"
import type { Env } from "../types/env"
import { jsonError } from "../utils/response"
import { requireSession } from "../middleware/auth"
import { objectKeyFromTransformPath, parseTransformQuery } from "../services/imageTransform"

import { serveThumbnail } from "../services/thumbnailResponse"

export const transformRoutes = new Hono<{ Bindings: Env }>()

transformRoutes.use("*", requireSession)

transformRoutes.get("/*", async (c) => {
  const key = objectKeyFromTransformPath(c.req.path)
  if (!key) {
    return jsonError(c, 400, "VALIDATION_ERROR", "图片键无效")
  }

  const parsed = parseTransformQuery(new URL(c.req.url).searchParams)
  if ("error" in parsed) {
    return jsonError(c, 400, "VALIDATION_ERROR", parsed.error)
  }

  return serveThumbnail(c, key, parsed, "private")
})
