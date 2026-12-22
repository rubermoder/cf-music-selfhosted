# CF Music

> 共享曲库式私有音乐服务：一套大曲库，多个前端用户，兼容 Subsonic 手机客户端。

CF Music 是一个面向 self-hosted / 家庭服务器场景的 Node.js + Vue 音乐服务。它把多平台搜索、试听、下载与本地曲库管理整合到同一个尾端：所有人下载的歌曲进入同一份共享曲库，按「平台:歌曲ID」去重；前端用户各自注册并维护歌单；手机端可通过任意 Subsonic 客户端连接同一套曲库。

---

## 核心特性

- **共享大曲库**：所有下载归入统一的 `music/` 目录，按 `平台:歌曲ID` 去重，与文件名无关。分为 `preview/`（128k 试听缓存）与 `download/`（用户选定音质），文件名统一为「歌名 - 歌手.ext」，同名不同 ID 自动追加平台标识消歧；下载高音质后自动清理对应低音质试听缓存，并无缝升级正在播放的曲目。
- **多平台聚合搜索**：网易云、QQ、酷狗、酷我、咪咕与哔哩哔哩视频音乐；同歌按「歌名 + 歌手 + 版本类别 + 时长档」自动合并，多来源可切换，原版优先、翻唱/Remix/Live 降权；支持 B 站多 P 合集选集与音频流式代理（支持 206 Range 拖动）。
- **播放自动换源**：某平台解析失败或音频 403/404 时自动尝试同歌的其他可用来源；启动时探测各平台可用性，优先展示可播平台。
- **本地 WebDAV 曲库集成**：可挂载 CloudDrive2 / WebDAV 等只读目录，扫描本地音频并生成索引，与在线搜索结果合并展示；支持 APE/WMA/DSF 等浏览器不支持格式的按需转码（Docker 镜像内置静态 ffmpeg）。
- **元数据持久化**：歌手头像按平台权重获取并写入 `data/artists.json`，专辑封面写入 `data/albums.json`，Web 与 Subsonic 客户端共用；会话 token 仅以 SHA-256 摘要落盘。
- **引用式歌单**：用户收藏与自建歌单只存歌曲 key 列表，不复制音频；支持在线歌单整单收藏、自定义歌单封面、歌单封面自动拼贴。
- **Subsonic 兼容**：提供 `/rest` 协议层，支持 `getArtists` / `getArtist` / `getAlbum` 的 `coverArt`，每个用户有独立专用密码。
- **现代前端**：Vue 3.5 + Vite 6 + Pinia + TypeScript，多套主题、液态玻璃质感、6 套全屏播放器样式、响应式侧栏与移动端抽屉，尊重 `prefers-reduced-motion`。

---

## 技术栈

| 能力 | 选型 | 说明 |
|---|---|---|
| 后端运行时 | Node.js 22 原生 `http` + ESM | 零 Web 框架 |
| 前端 | Vue 3.5 + Vite 6 + Pinia + TypeScript | 构建产物为静态资源，由后端 `sirv` 提供 |
| HTTP 下载 | `got` | 重定向 / 超时 / 重试 / 流式 |
| 并发限流 | `p-queue` | 限制同时下载数，避免低配设备内存打满 |
| 音频元数据 | `music-metadata`、`node-id3` | 读取时长码率、写入 ID3 标签 |
| 音源沙箱 | `node:vm` | 模拟 `globalThis.lx` 运行时，20s 执行超时 |
| 手机协议 | 自研 Subsonic / OpenSubsonic 适配层 | 兼容主流 Subsonic 客户端 |
| 构建 | 多阶段 Dockerfile | 前端编译与运行时分离，支持 amd64 / arm64 |

---

## 目录结构

```text
.
├── src/                    # 后端：server.js、core/、routes/（含测试）
├── web/                    # 前端 Vue 3 + TypeScript 源码
├── scripts/                # 聚合测试入口
├── config.js               # 服务端配置（路径、端口、安全策略）
├── vite.config.js          # 前端构建配置，产物输出到 public/
├── Dockerfile              # 多阶段构建
├── docker-compose.yml      # 推荐部署方式
├── .env.example            # 环境变量模板
├── .github/workflows/ci.yml
└── data/ logs/ music/ sources/   # 运行数据占位目录（不随 Git 分发）
```

> `data/`、`logs/`、`music/`、`sources/`、`public/` 均不纳入版本管理；`public/` 由 `npm run build` 或 Docker 构建阶段生成。

---

## 快速开始

### 方式一：Docker Compose（推荐）

```bash
git clone <your-repo-url> cf-music
cd cf-music
cp .env.example .env
# 编辑 .env，至少把 CFM_ADMIN_PASS 改成强密码

docker compose up -d --build
```

打开 `http://<服务器IP>:27149`。首次启动会自动创建管理员账号（默认 `admin`），并强制修改默认口令。

### 方式二：本地开发

```bash
npm ci
npm run build            # 构建前端到 public/
npm start                # 默认监听 0.0.0.0:27149
```

开发前端时可使用 `npm run dev:web`（Vite 5173，自动代理 `/api`、`/music`、`/rest` 到 27149）。修改后端代码后需重启 Node 进程。

---

## 配置

所有配置通过环境变量提供，完整模板见 `.env.example`。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `CFM_HOST` | `0.0.0.0` | 监听地址 |
| `CFM_PORT` | `27149` | 监听端口 |
| `CFM_ADMIN_USER` | `admin` | 后端管理员用户名 |
| `CFM_ADMIN_PASS` | 开发默认值 | **生产环境务必设置强密码**；未设置时首次登录强制改密 |
| `CFM_DATA_DIR` | `<项目根>/data` | 数据目录（用户、会话、歌单、音源脚本、缓存） |
| `CFM_MUSIC_DIR` | `<项目根>/music` | 曲库目录（`preview/`、`download/`、封面缓存） |
| `CFM_LOCAL_ENABLED` | `1` | 是否启用本地 WebDAV 曲库集成 |
| `CFM_LOCAL_BASE` | `http://127.0.0.1:19798` | WebDAV 服务地址（可在管理后台配置） |
| `CFM_LOCAL_USER` / `CFM_LOCAL_PASS` | 空 | WebDAV 只读账号与密码 |
| `TZ` | `Asia/Shanghai` | 时区 |

管理后台可在线维护 WebDAV 挂载点、缓存策略与用户；通过环境变量设置的字段会覆盖后台保存值。

---

## 常用命令

```bash
npm start                 # 启动服务
npm run build             # 构建前端
npm run typecheck         # vue-tsc 严格类型检查
npm test                  # 聚合全部自检
CFM_TEST_OFFLINE=1 npm test   # 跳过需要外网的测试
```

CI（`.github/workflows/ci.yml`）会在每次 push / PR 时执行敏感文件入库检查、类型检查、前端构建与离线测试。

---

## 安全与合规

- **务必修改默认管理员口令**，不要把服务直接暴露到公网；建议仅在局域网使用，或置于反向代理与访问控制之后。
- 前端用户自行注册，各自维护歌单；Subsonic 客户端使用独立专用密码，不复用登录密码。
- 会话 Cookie 为随机 token，落盘只存 SHA-256 摘要；管理员创建日志不打印明文口令。
- 运行数据、用户曲库与音源脚本均属于个人数据，仓库模板不包含任何真实数据，也不应提交到 Git。
- 本项目仅供个人学习与私有部署，请遵守所在地区法律及各音乐平台的服务条款，尊重版权与创作者权益。

---

## 许可

Apache License 2.0，详见 [LICENSE](LICENSE)。
