import { afterEach, describe, expect, it, vi } from "vitest"
import { Hono } from "hono"
import { publicThumbnailRoutes } from "../apps/worker/src/routes/publicThumbnail"
import { transformRoutes } from "../apps/worker/src/routes/transform"
import { thumbnailCacheKey } from "../apps/worker/src/services/imageTransform"
import { createSessionToken } from "../apps/worker/src/utils/session"
import type { Env } from "../apps/worker/src/types/env"

function fixture(mode: "resized" | "failed" | "missing-binding" | "missing-object" = "resized") {
  const stored = new Map<string, Response>()
  const cache = {
    match: vi.fn(async (request: Request) => stored.get(request.url)?.clone()),
    put: vi.fn(async (request: Request, response: Response) => {
      stored.set(request.url, response)
    }),
  }
  vi.stubGlobal("caches", { default: cache })
  const transform = vi.fn().mockReturnThis()
  const output = vi.fn(async () => {
    if (mode === "failed") throw new Error("Images temporarily unavailable")
    return {
      response: (init: ResponseInit) => {
        const headers = new Headers(init.headers)
        headers.set("Content-Type", "image/webp")
        return new Response("resized-webp", { headers })
      },
    }
  })
  const input = vi.fn(() => ({ transform, output }))
  transform.mockReturnValue({ output })
  const get = vi.fn(async () =>
    mode === "missing-object"
      ? null
      : {
          body: new Response("original-image").body,
          httpMetadata: { contentType: "image/jpeg" },
        },
  )
  const env = {
    BUCKET: { get },
    IMAGES: mode === "missing-binding" ? undefined : { input },
    SESSION_SECRET: "test-session",
  } as unknown as Env
  const pending: Promise<unknown>[] = []
  const ctx = {
    waitUntil: (task: Promise<unknown>) => pending.push(task),
    passThroughOnException() {},
    props: {},
  }
  const app = new Hono<{ Bindings: Env }>()
  app.route("/thumb", publicThumbnailRoutes)
  app.route("/api/image", transformRoutes)
  return {
    cache,
    get,
    transform,
    output,
    env,
    request: (path = "/thumb/800/uploads/2026/10/photo.jpg", init: RequestInit = {}) =>
      app.request(`https://g.nnann.cc${path}`, init, env, ctx),
    settle: () => Promise.all(pending),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("public thumbnails", () => {
  it("serves an anonymous fixed-size WebP and caches only the transformed result", async () => {
    const f = fixture()
    const first = await f.request()
    expect(first.status).toBe(200)
    expect(first.headers.get("X-Image-Transform")).toBe("resized")
    expect(first.headers.get("X-Thumbnail-Cache")).toBe("MISS")
    expect(first.headers.get("Cache-Control")).toContain("public")
    expect(first.headers.get("Content-Type")).toBe("image/webp")
    expect(f.transform).toHaveBeenCalledWith({ width: 800, height: undefined, fit: "scale-down" })
    expect(f.output).toHaveBeenCalledWith({ format: "image/webp", quality: 80, anim: false })
    await f.settle()
    const second = await f.request()
    expect(second.headers.get("X-Thumbnail-Cache")).toBe("HIT")
    expect(await second.text()).toBe("resized-webp")
    expect(f.get).toHaveBeenCalledTimes(1)
  })

  it.each(["failed", "missing-binding"] as const)(
    "does not cache fallback originals when %s",
    async (mode) => {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const f = fixture(mode)
      const response = await f.request()
      expect(await response.text()).toBe("original-image")
      expect(response.headers.get("X-Image-Transform")).toBe("original")
      expect(response.headers.get("X-Thumbnail-Cache")).toBe("BYPASS")
      expect(response.headers.get("Cache-Control")).toBe("no-store")
      await f.settle()
      expect(f.cache.put).not.toHaveBeenCalled()
      await f.request()
      expect(f.get).toHaveBeenCalledTimes(2)
    },
  )

  it("keeps the existing thumbnail API behind login", async () => {
    const f = fixture()
    const response = await f.request("/api/image/uploads/2026/10/photo.jpg?w=800")
    expect(response.status).toBe(401)
    expect(f.get).not.toHaveBeenCalled()
    expect(f.cache.match).not.toHaveBeenCalled()
  })

  it.each(["resized", "missing-binding"] as const)(
    "keeps private cache policy correct when %s",
    async (mode) => {
      const f = fixture(mode)
      const token = await createSessionToken("test-session", "reader")
      const response = await f.request("/api/image/uploads/photo.jpg?w=800&v=2", {
        headers: { Cookie: `nangua_session=${token}` },
      })
      expect(response.status).toBe(200)
      expect(response.headers.get("Cache-Control")).toBe(
        mode === "resized" ? "private, max-age=31536000, immutable" : "no-store",
      )
      await f.settle()
      expect(f.cache.put).toHaveBeenCalledTimes(mode === "resized" ? 1 : 0)
    },
  )

  it.each([400, 800, 1600])("supports the public %i preset", async (width) => {
    const f = fixture()
    expect((await f.request(`/thumb/${width}/uploads/photo.jpg`)).status).toBe(200)
    expect(f.transform).toHaveBeenCalledWith({ width, height: undefined, fit: "scale-down" })
  })

  it("separates the new public cache from private and old cache namespaces", () => {
    const query = { width: 800, fit: "scale-down" as const, quality: 80 }
    const key = thumbnailCacheKey("uploads/photo.jpg", query, "public").url
    expect(key).toContain("/v2/public/")
    expect(key).not.toBe(thumbnailCacheKey("uploads/photo.jpg", query).url)
  })

  it.each([
    "/thumb/401/uploads/photo.jpg",
    "/thumb/800/uploads/photo.jpg?quality=1",
    "/thumb/800/uploads/photo.txt",
    "/thumb/800/uploads/%2e%2e%2fsecret.jpg",
    "/thumb/800/uploads/photo%00.jpg",
  ])("rejects invalid public transformation requests: %s", async (path) => {
    const f = fixture()
    const response = await f.request(path)
    expect(response.status).toBe(400)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(f.get).not.toHaveBeenCalled()
  })

  it("does not cache a missing original", async () => {
    const f = fixture("missing-object")
    const response = await f.request()
    expect(response.status).toBe(404)
    expect(response.headers.get("Cache-Control")).toBe("no-store")
    expect(f.cache.put).not.toHaveBeenCalled()
  })
})
