# 断网环境从源码安装 / Installing from source without internet

[中文](#中文) · [English](#english)

## 中文

Open Ode Agent 运行时不需要联网（使用本地或内网模型时）。但 `pnpm install` 需要下载 npm 依赖，另外 `electron` 在安装时会额外下载 Electron 运行时（可用 `ELECTRON_MIRROR` 指向内网镜像，缓存目录可用 `electron_config_cache` 指定）。ripgrep 以各平台的 npm 包（`@vscode/ripgrep-<平台>`）分发，跟着 npm 依赖一起走，不需要另外下载。

### 方式一：内网 npm 镜像

如果公司有 npm 私服（Verdaccio、Nexus、Artifactory 等）：

```bash
pnpm config set registry https://npm.corp.example/
export ELECTRON_MIRROR=https://mirror.corp.example/electron/
pnpm install --frozen-lockfile
```

### 方式二：在联网机器上准备，拷到断网机器

在一台联网、操作系统和 CPU 架构相同的机器上：

```bash
git clone <仓库地址> ode-agent && cd ode-agent
pnpm fetch                      # 按 pnpm-lock.yaml 把所有依赖下载进 pnpm store
pnpm install --frozen-lockfile  # 顺带填好 Electron 缓存
pnpm store path                 # 记下 store 位置
```

把这些拷到断网机器的相同位置：仓库目录、pnpm store、Electron 缓存（Linux `~/.cache/electron`，macOS `~/Library/Caches/electron`，Windows `%LOCALAPPDATA%\electron\Cache`）。然后在断网机器上：

```bash
pnpm install --offline --frozen-lockfile
pnpm typecheck && pnpm test
pnpm desktop     # 或 pnpm dist:linux / dist:win / dist:mac 打安装包
```

Electron 下载失败时，`postinstall` 只会提示跳过，命令行 `ode` 和服务端仍然可以使用；把缓存补齐后运行 `pnpm --filter @ode/desktop setup` 即可。

### 安装后

- 在“连接”里只添加内网模型地址（Ollama、vLLM、LM Studio 或任何 OpenAI 兼容地址）。
- 建议同时下发企业策略文件开启出站白名单，见 [enterprise.md](enterprise.md)。

## English

Open Ode Agent needs no internet at run time when it uses a local or intranet model. `pnpm install` does need the npm packages, and `electron` downloads the Electron runtime during install (point `ELECTRON_MIRROR` at an internal mirror; `electron_config_cache` sets the cache folder). ripgrep ships as per-platform npm packages (`@vscode/ripgrep-<platform>`) and comes with the other npm packages.

### Option 1: an internal npm registry

```bash
pnpm config set registry https://npm.corp.example/
export ELECTRON_MIRROR=https://mirror.corp.example/electron/
pnpm install --frozen-lockfile
```

### Option 2: prepare on a connected machine, copy over

On a connected machine with the same OS and CPU architecture:

```bash
git clone <repository> ode-agent && cd ode-agent
pnpm fetch
pnpm install --frozen-lockfile
pnpm store path
```

Copy the repository, the pnpm store, the Electron cache (Linux `~/.cache/electron`, macOS `~/Library/Caches/electron`, Windows `%LOCALAPPDATA%\electron\Cache`) to the same places on the offline machine, then:

```bash
pnpm install --offline --frozen-lockfile
pnpm typecheck && pnpm test
pnpm desktop     # or pnpm dist:linux / dist:win / dist:mac for an installer
```

If the Electron download fails, `postinstall` only prints a note; the `ode` CLI and the server still work. Run `pnpm --filter @ode/desktop setup` once the cache is in place.

### After installing

- Add only intranet model endpoints under Connections (Ollama, vLLM, LM Studio or any OpenAI-compatible URL).
- Ship a managed policy that turns on the outbound allowlist, see [enterprise.md](enterprise.md).
