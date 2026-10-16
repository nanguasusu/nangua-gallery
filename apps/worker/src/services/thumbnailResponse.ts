import type { Context } from "hono"
import type { Env } from "../types/env"
import { jsonError } from "../utils/response"
import {
  type TransformQuery,
  thumbnailCacheEntry,
  thumbnailCacheKey,
  transformOrOriginal,
  withThumbnailHeaders,
} from "./imageTransform"

export async function serveThumbnail(
  c: Context<{ Bindings: Env }>,
  key: string,
  query: TransformQuery,
  scope: "private" | "public",
) {
  const cache = caches.default
  const cacheKey = thumbnailCacheKey(key, query, scope)
  try {
    const cached = await cache.match(cacheKey)
    if (cached) return withThumbnailHeaders(cached, "HIT", scope)
  } catch (error) {
    console.error("Thumbnail cache match failed", error)
  }

  try {
    const object = await c.env.BUCKET.get(key)
    if (!object) return jsonError(c, 404, "NOT_FOUND", "图片不存在")

    const generated = await transformOrOriginal(c.env, object, query)
    if (!generated.ok || generated.headers.get("X-Image-Transform") !== "resized") {
      return generated
    }

    const response = withThumbnailHeaders(generated, "MISS", scope)
    c.executionCtx.waitUntil(
      cache.put(cacheKey, thumbnailCacheEntry(response.clone())).catch((error) => {
        console.error("Thumbnail cache put failed", error)
      }),
    )
    return response
  } catch (error) {
    console.error("Image proxy failed", error)
    return jsonError(c, 500, "TRANSFORM_FAILED", "图片加载失败")
  }
}
