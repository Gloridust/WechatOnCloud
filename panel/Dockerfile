# 面板镜像：前端 Vite 打包 + 后端 Fastify 网关 + 实例内输入代理 woc-agent（多架构 amd64/arm64）

# --- 0) 实例内输入代理 woc-agent：静态编译（不依赖实例镜像里的任何库），与面板同架构 = 与实例同架构 ---
# 在构建机本机架构上交叉编译（不走 QEMU），锁到具体补丁版本（架构守则 R1）
FROM --platform=$BUILDPLATFORM golang:1.27.2-bookworm AS agent
ARG TARGETARCH
WORKDIR /src
COPY agent/go.mod agent/go.sum ./
RUN go mod download
COPY agent/ ./
ARG WOC_VERSION=dev
RUN CGO_ENABLED=0 GOOS=linux GOARCH=${TARGETARCH} go build -trimpath -ldflags "-s -w -X main.version=${WOC_VERSION}" -o /out/woc-agent .

# --- 1) 构建前端 ---
FROM node:22-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# --- 2) 后端运行时 ---
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev
COPY server/ ./
COPY --from=web /web/dist ./web-dist
# 面板在实例里第一次需要时把它拷进容器 /tmp 并经 docker exec 拉起（见 server/src/agent.ts）
COPY --from=agent /out/woc-agent ./agent/woc-agent

# 构建版本号：CI 用 git tag 注入（vX.Y.Z），本地构建默认 dev。烤进镜像 → 面板运行时显示真实版本并据此检测更新。
# 放在末尾：改版本号不会破坏上面的依赖安装缓存。
ARG WOC_VERSION=dev
ENV WOC_VERSION=${WOC_VERSION} \
    STATIC_DIR=/app/web-dist \
    PORT=8080
EXPOSE 8080
CMD ["npm", "run", "start"]
