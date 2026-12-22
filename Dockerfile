# CF Music - 共享曲库式私有音乐服务
# 多阶段构建：builder 编译 Vue 前端，runtime 只带构建产物 + 生产依赖（节省 NAS 内存与镜像体积）
# 多架构基础镜像，适配 NAS 与家用服务器 (x86_64 / arm64)

# ---------- Stage 1: 构建前端 ----------
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci
COPY web ./web
COPY vite.config.js tsconfig.json ./
RUN npm run build

# ---------- Stage 2: 运行时 ----------
FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production

# ffmpeg：本地挂载目录里 APE/WMA/DSF 等浏览器不支持的编码，按需转 FLAC 边转边播。
# 用静态二进制而非 apk 的完整 ffmpeg 元包：后者在 amd64 模拟构建中要拉 109 个包（实测 >16 分钟），
# 静态包只有 40MB、下载秒级，且只用 ffmpeg 一个可执行文件，镜像更干净。
ARG TARGETARCH=amd64
RUN wget -q -O /tmp/ffmpeg.tar.xz "https://johnvansickle.com/ffmpeg/releases/ffmpeg-release-${TARGETARCH}-static.tar.xz" \
 && tar -xJf /tmp/ffmpeg.tar.xz -C /tmp \
 && cp /tmp/ffmpeg-*/ffmpeg /usr/local/bin/ffmpeg \
 && chmod +x /usr/local/bin/ffmpeg \
 && rm -rf /tmp/ffmpeg-* /tmp/ffmpeg.tar.xz \
 && ffmpeg -version | head -1

# 先复制依赖清单，利用 Docker 层缓存（只装生产依赖）
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

# 复制后端源码 + 前端构建产物（来自 builder）
COPY config.js ./
COPY src ./src
COPY --from=builder /app/public ./public
COPY sources ./sources

# 数据目录与音乐目录（compose 中挂载卷）
RUN mkdir -p /app/data /app/music /app/logs

ENV CFM_HOST=0.0.0.0
ENV CFM_PORT=27149

EXPOSE 27149

VOLUME ["/app/data", "/app/music"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "require('http').get('http://localhost:27149/api/health',r=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"

CMD ["node", "src/server.js"]
