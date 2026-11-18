import { describe, expect, it } from "vitest"
import { planCompression } from "@/lib/compress-image"

describe("planCompression", () => {
  it("downscales a phone photo whose long edge exceeds 2560", () => {
    const plan = planCompression({ width: 4096, height: 3584, bytes: 2_429_051, mime: "image/jpeg" })
    expect(plan.reencode).toBe(true)
    expect(plan.scale).toBeCloseTo(2560 / 4096, 5)
  })

  it("leaves an already small image alone", () => {
    const plan = planCompression({ width: 1200, height: 800, bytes: 500 * 1024, mime: "image/jpeg" })
    expect(plan).toEqual({ scale: 1, reencode: false })
  })

  it("re-encodes a heavy file even when the dimensions are fine", () => {
    const plan = planCompression({ width: 2000, height: 1500, bytes: 1.5 * 1024 * 1024, mime: "image/jpeg" })
    expect(plan).toEqual({ scale: 1, reencode: true })
  })

  it("measures the long edge on wide panoramas too", () => {
    const plan = planCompression({ width: 6000, height: 1000, bytes: 200 * 1024, mime: "image/png" })
    expect(plan.reencode).toBe(true)
    expect(plan.scale).toBeCloseTo(2560 / 6000, 5)
  })

  it("never touches animated GIF or undecodable HEIC", () => {
    const gif = planCompression({ width: 4000, height: 3000, bytes: 8 * 1024 * 1024, mime: "image/gif" })
    const heic = planCompression({ width: 4032, height: 3024, bytes: 3 * 1024 * 1024, mime: "image/heic" })
    expect(gif.reencode).toBe(false)
    expect(heic.reencode).toBe(false)
  })

  it("skips broken dimensions", () => {
    expect(planCompression({ width: 0, height: 0, bytes: 4 * 1024 * 1024, mime: "image/jpeg" })).toEqual({
      scale: 1,
      reencode: false,
    })
  })
})
