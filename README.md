# Nangua Gallery

私人相册 / 图床管理 Web 应用。风格接近 Apple Photos：网格、Lightbox、相册、收藏、回收站。

现有 Cloudflare R2 图床对象 **不会被迁移、重命名或覆盖**。公开 URL 继续有效。

- **R2**：真实图片文件
- **D1**：metadata（文件名、收藏、相册关系、删除状态、搜索字段）

新上传只写入 `uploads/YYYY/MM/<uuid>.<ext>`。普通删除是软删除（回收站）。只有 `ENABLE_DELETE=true` 且图片已在回收站时，才允许永久删除 R2 对象。

## 技术栈

- Frontend: React, TypeScript, Vite, Tailwind CSS, shadcn/ui, TanStack Query, Zustand, PWA
- Backend: Cloudflare Workers, Hono, Drizzle ORM
- Storage: Cloudflare R2
- Metadata: Cloudflare D1
- Thumbnails: Cloudflare Images Binding（失败时回退原图）

## 安装

需要 Node.js 20+。

```bash
npm install
npx wrangler login
```

## 本地运行

```bash
npm run dev
```

打开 [http://localhost:5173](http://localhost:5173)。当前 Worker 使用 `remote: true`，会读写绑定的生产 bucket `nanguaimg`。上传会创建新对象，不会改旧 key。

只跑 API：

```bash
npm run dev:worker
```

## Cloudflare / R2 Binding

`apps/worker/wrangler.jsonc`：

```jsonc
"r2_buckets": [
  {
    "binding": "BUCKET",
    "bucket_name": "nanguaimg",
    "remote": true
  }
]
```

不要把 Access Key / Secret Key 写进前端。

## D1 setup

D1 是 metadata layer。**不会移动、重命名或覆盖现有 R2 对象。**

### 1. 创建 database（已创建可跳过）

```bash
npx wrangler d1 create nangua-gallery
```

把返回的 `database_id` 写进 `apps/worker/wrangler.jsonc`：

```jsonc
"d1_databases": [
  {
    "binding": "DB",
    "database_name": "nangua-gallery",
    "database_id": "<database_id>",
    "migrations_dir": "src/db/migrations"
  }
]
```

### 2. 生成 migration

Schema 在 `apps/worker/src/db/schema.ts`。改表结构后：

```bash
npm run db:generate
```

会用 drizzle-kit 在 `apps/worker/src/db/migrations/` 生成 SQL。不要手写一堆不可追踪的 SQL。

### 3. 本地执行 migration

```bash
npm run db:migrate:local
```

对应：

```bash
npx wrangler d1 migrations apply nangua-gallery --local
```

### 4. Remote D1 执行 migration

```bash
npm run db:migrate:remote
```

对应：

```bash
npx wrangler d1 migrations apply nangua-gallery --remote
```

### 5. 同步已有 R2 图片

登录后打开 **设置**，点 **同步 R2**。

或：

```http
POST /api/admin/sync
```

需要已登录 session，或 `Authorization: Bearer <ADMIN_TOKEN>`。

同步会分页扫描 R2（默认每页 100），把缺失的 `object_key` 插入 `images`。已存在的记录跳过。可重复执行，不会产生重复行，也不会改 object key。缺少 `width` / `height` 的记录会读取文件头（Range 前 256 KB）补齐，不会下载整张原图。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `PUBLIC_IMAGE_BASE_URL` | 现有图床域名，例如 `https://img.nnann.cc` |
| `GALLERY_USERNAME` | 登录用户名（Wrangler secret） |
| `GALLERY_PASSWORD` | 登录密码（Wrangler secret） |
| `SESSION_SECRET` | 会话签名密钥（Wrangler secret） |
| `ENABLE_DELETE` | 默认 `false`。只有设为 `true` 才允许永久删除（R2 delete）。回收站 30 天自动清理也受此开关保护 |
| `ADMIN_TOKEN` | 可选。管理 API 的 Bearer token |
| `GALLERY_ORIGINS` | 可选。额外允许的 CORS 来源，逗号分隔。Worker 自身 origin 和本地 Vite 默认已允许 |

本地复制 `apps/worker/.dev.vars.example` 为 `.dev.vars`。生产：

```bash
npx wrangler secret put GALLERY_USERNAME
npx wrangler secret put GALLERY_PASSWORD
npx wrangler secret put SESSION_SECRET
```

启用永久删除（会删除 R2 对象，可能打断已引用的图片链接）。**不要拿历史生产图片做永久删除测试。**

```bash
npx wrangler secret put ENABLE_DELETE
# 值为 true
```

或在 `wrangler.jsonc` 的 `vars` 里设置 `"ENABLE_DELETE": "true"`。默认保持 `"false"`。

可选：

```bash
npx wrangler secret put ADMIN_TOKEN
```

## 开发命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 前端 + Worker |
| `npm run typecheck` | TypeScript |
| `npm run test` | Vitest |
| `npm run build` | 构建前端并检查 Worker |
| `npm run db:generate` | 根据 Drizzle schema 生成 migration |
| `npm run db:migrate:local` | 把 migration 应用到本地 D1 |
| `npm run db:migrate:remote` | 把 migration 应用到远程 D1 |
| `npm run deploy` | 构建并部署到 Cloudflare |

## GitHub 自动部署

现有 Worker `nangua-gallery` 继续用，不要再新建一个。推送到 GitHub 的 `main` 后，GitHub Actions 会构建并 `wrangler deploy` 到这个 Worker。R2 / D1 / 登录 secret 都还在 Cloudflare 上。

一次性配置：

1. 打开 [Cloudflare API tokens](https://dash.cloudflare.com/profile/api-tokens)
2. Create Token → 用 **Edit Cloudflare Workers** 模板（需要 Workers 和 D1 权限）
3. 打开 GitHub 仓库 **Settings → Secrets and variables → Actions**
4. 新增 secret：`CLOUDFLARE_API_TOKEN` = 刚才生成的 token

之后：

```bash
git push origin main
```

到仓库的 **Actions** 页看部署是否成功。GitHub Actions 会在部署前跑 `typecheck` / `lint`，并执行 `wrangler d1 migrations apply nangua-gallery --remote`。这次新增了 `images.sort_at`、`images.purge_status` 和对应列表索引。

## API

所有 `/api/images*`、`/api/albums*`、`/api/image*`、`GET/PATCH /api/config` 都需要登录 cookie。`POST /api/admin/sync` 需要登录或 `ADMIN_TOKEN`。`GET /s/:id` 公开跳转，不需要登录。回收站中的短链返回 404。

变更类请求会校验 `Origin` / `Referer` 是否在允许列表中（Worker 自身 origin、本地 Vite，以及可选的 `GALLERY_ORIGINS`）。

列表响应继续使用 `{ items, cursor, hasMore }`。错误继续使用 `{ error: { code, message } }`。

### `GET /api/images`

从 D1 查询，不再每次 `R2.list()`。

Query：

- `cursor` / `limit`（默认 50，最大 100）
- `search`：`original_name`、`object_key`、`taken_at` 和相册名的 LIKE（会转义 `%` `_`）
- `favorite=true`
- `album=<albumId>`
- `deleted=true`（回收站；默认 `deleted_at IS NULL`）
- `sort=date|name|size`（默认 `date`，按 `sort_at`；有 EXIF 拍摄时间时 `sort_at` 用拍摄时间）

排序：`date` 为 `sort_at DESC`。正在永久删除的行（`purge_status=pending`）不会出现在列表里。

### `POST /api/images`

`multipart/form-data`，字段 `file`，可选 `path`（目录前缀）、`convertWebp=true`、`quality`（60/75/80/90）。

成功后：按设置生成新 UUID key（默认 `{uploadRoot}/YYYY/MM/<uuid>.<ext>`），可选转为 WebP，再插入 D1（含短链 ID）。如果 D1 失败，会补偿删除**刚刚生成的新对象**，不会动历史文件。GIF / WebP / AVIF 不会被转换。

### `PATCH /api/config`

上传偏好：`uploadRoot`、`monthlyFolders`、`maxImageBytes`（10/20/50 MB）、`uploadConcurrency`（1/3/5）。存在 D1，不改已有 R2 对象。

### `GET /api/config`

```json
{
  "enableDelete": false,
  "uploadRoot": "uploads",
  "monthlyFolders": true,
  "maxImageBytes": 20971520,
  "uploadConcurrency": 3,
  "uploadDirectoryPreview": "uploads/2026/09/<uuid>.jpg"
}
```

### `POST /api/images/short-links`

```json
{ "imageIds": ["..."] }
```

为还没有短链的图片补齐 `short_id`。

### `GET /s/:id`

公开 302 到 `PUBLIC_IMAGE_BASE_URL` 上的原图。不改 object key。

### `PATCH /api/images/:id`

```json
{ "favorite": true }
```

### `POST /api/images/favorite`

```json
{ "imageIds": ["..."], "favorite": true }
```

### `POST /api/images/trash`

软删除。只写 `deleted_at`，不删 R2。

旧接口 `POST /api/images/delete` / `DELETE /api/images` 现在也是移入回收站。

### `POST /api/images/restore`

将 `deleted_at` 设为 `NULL`。

### `POST /api/images/permanent-delete`

仅回收站中的图片。流程：确认 `deleted_at IS NOT NULL` → 标记 `purge_status=pending` → 删除 R2 object → D1 batch 清封面 / `album_images` / `images` 行。受 `ENABLE_DELETE` 保护。R2 已删但 D1 未清时，每日 cron 会重试。

### Albums

- `GET /api/albums`
- `POST /api/albums`
- `GET /api/albums/:id`
- `PATCH /api/albums/:id`
- `DELETE /api/albums/:id`（只删相册和关系，不删图片 / R2）
- `GET /api/albums/:id/images`
- `POST /api/albums/:id/images` `{ "imageIds": [] }`（重复加入忽略）
- `DELETE /api/albums/:id/images` `{ "imageIds": [] }`（只删关系）

### `POST /api/admin/sync`

幂等扫描 R2，补齐 D1 metadata。

```json
{
  "scanned": 1250,
  "inserted": 42,
  "skipped": 1208,
  "failed": 0,
  "sized": 38,
  "hasMore": false
}
```

### `GET /api/image/:key?w=&h=&fit=&quality=`

缩略图代理。登录后再查 Cache API（不含 Cookie），命中则直接返回。未命中时用 Cloudflare Images Binding 转成 WebP，成功缩图后浏览器可缓存（`private, max-age=31536000`）。失败或缺少 Images Binding 时返回 R2 原图，标记 `X-Image-Transform: original`、`X-Thumbnail-Cache: BYPASS` 并使用 `Cache-Control: no-store`，不写入缩略图缓存。`/api/images` 等 JSON 接口仍然 `no-store`。

### `GET /thumb/:width/:key`（公开博客缩略图）

部署域名：`https://g.nnann.cc`。例如：

```text
https://g.nnann.cc/thumb/800/uploads/2026/10/example.webp
```

- 不需要登录。只读取已具有公开 R2 URL 的图片对象，不提供列表或管理功能；原有 `/api/image/*` 仍要求登录。
- `width` 仅允许 `400`、`800`、`1600`，不接受查询参数；固定 `fit: scale-down`、质量 80、静态 WebP，不裁剪、不放大。点击大图仍使用原图地址。
- 只从当前 `BUCKET` 读取对象键，不接受任意上游 URL；不改写原图、不生成额外 R2 对象、不需要 D1 迁移。
- 成功响应：`X-Image-Transform: resized`、`X-Thumbnail-Cache: MISS/HIT`、`Cache-Control: public, max-age=31536000, immutable`。
- 转换不可用时返回原图：`X-Image-Transform: original`、`X-Thumbnail-Cache: BYPASS`、`Cache-Control: no-store`；失败结果不长期缓存。不存在的图片返回 404，参数错误返回 400。
- 缓存使用 `v2/public` 命名空间，与私有 `v2/private` 分离，避免读取旧版本可能缓存的原图。相册前端私有缩略图 URL 增加 `v=2`，绕开原有浏览器缓存。
- 公开原图与成功缩略图均可长期缓存；回收站不会撤销已发布的原图链接，也不能保证立即撤销浏览器中已有的缓存。

发布顺序：先部署本相册 Worker，确认公开缩略图返回真实 WebP 且尺寸缩小，再部署博客。检查 Images Binding 的线上可用性及账户额度；若响应为 `original`，不能视为缩图验收通过。无需新增环境变量。

## 当前已实现（Phase 1 + Phase 2 + Phase 3 + 体验优化）

- 只读列出图片，cursor 分页 + 无限滚动
- 响应式网格、Lightbox、Dark Mode、登录墙
- 上传、拖拽上传、粘贴截图、设置里可改并发和大小
- 上传时可选择转为 WebP 并选画质
- Gallery 缩略图 + Lightbox 原图；缩略图在鉴权后走 Cache API + 浏览器缓存
- 多选、批量 Copy / Markdown / HTML / 短链接
- D1 metadata、R2 → D1 幂等同步（含宽高和短链补齐）
- 相册（多对多）、收藏、搜索、指定相册封面
- 回收站：软删除、恢复、永久删除（需二次确认）
- 上传成功后写入 D1（含宽高、短链）并插入列表
- 照片按年/月分组，月份标题吸顶
- 公开短链 `/s/:id` 跳转到原图，不改 object key
- 网格按宽高做两端对齐排版，并虚拟化已加载行
- Lightbox 使用 Dialog 焦点管理，支持滑动切图，先显示缩略图再加载原图
- 上传队列可取消进行中的请求
- JPEG / WebP / PNG 读取 EXIF 拍摄时间，用于默认时间线
- 搜索覆盖文件名、对象键、拍摄日期和相册名；可按拍摄时间 / 文件名 / 大小排序
- 永久删除先标记 `purge_status=pending`，删 R2 后再清 D1；失败可由每日 cron 对账
- 回收站超过 30 天的图片，在 `ENABLE_DELETE=true` 时由 cron 自动永久删除

## 已知限制

- 没有人脸识别；全文搜索仍是 LIKE，不是 FTS
- EXIF 拍摄时间依赖文件头，转换 WebP 前会从原图读取；历史对象需再同步一次才能补齐
- 缩略图依赖 Images Binding；若账户或运行时不支持，会回退加载原图（不再二次拉取 R2）
- 单用户登录墙
- D1 有记录但 R2 对象缺失时，卡片显示「图片缺失」
- 永久删除默认关闭；不要对历史生产对象做删除测试。关闭时 cron 也不会自动清回收站
- 回收站中的图片短链会 404，但公开 R2 URL 仍然可访问（历史对象 key 不变）

## 后续建议

- 标签
- 原图缺失的 metadata 修复工具
- 选择页 / 键盘多选
- 真正的 PWA 离线壳
