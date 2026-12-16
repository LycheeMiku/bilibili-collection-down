# [Collection Down](https://bilicollections.20070831.xyz)

Bilibili 收藏集与装扮下载工具，支持下载动态视频、静态原图、表情包及主题资源。

此项目旨在给予 B 站用户更好的装扮与收藏集下载体验：
- 首页集成关键词搜索、二维码识别与名称检索，点击结果直达详情并自动拉取资源
- 支持一键「全选当前 / 全选全部」，导出的 ZIP 压缩包自动按所选收藏集命名
- 兼容桌面端与移动端浏览器（含 iOS Safari 批量下载优化）

## 本地版下载与运行（Server + WebUI）

前往 [GitHub Releases](https://github.com/LycheeMiku/bilibili-collection-down/releases/latest) 下载全平台通用压缩包 `collection-down-local.zip`（需本机已安装 Node.js 18 及以上版本）：

- **Windows**：解压后双击 `start-windows.bat`
- **macOS**：解压后双击 `start-macos.command`
- **Linux**：解压后在终端运行 `./start-linux.sh`

启动后会自动分配可用端口并打开默认浏览器；如需同一局域网下的手机或平板访问，可追加 `--lan` 参数启动（例如 `start-windows.bat --lan` 或 `node server-launcher.mjs --lan`）。

## Thanks To
- [Collection-Down](https://github.com/heartalborada-del/Collection-Down)
- [bilibili-collections-archive](https://github.com/CloudyEagle/bilibili-collections-archive)
- [bilibili-API-collect](https://github.com/SocialSisterYi/bilibili-API-collect)

## Deploy
[![Use EdgeOne Pages to deploy](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://edgeone.ai/pages/new?repository-url=https://github.com/LycheeMiku/bilibili-collection-down)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FLycheeMiku%2Fbilibili-collection-down)

[![Deploy with Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https%3A%2F%2Fgithub.com%2FLycheeMiku%2Fbilibili-collection-down)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2FLycheeMiku%2Fbilibili-collection-down)

## Development

```bash
# Clone & Install dependencies
yarn install
# Start the development server on `http://localhost:3000`
yarn dev
# Build the application for production
yarn build
# Locally preview production build
yarn preview
# Build & package cross-platform local server + WebUI (`release/collection-down-local.zip`)
yarn package:local
```

## Desktop builds

Every push builds downloadable desktop packages for Windows, Linux, and macOS in GitHub Actions. Open the latest successful `Desktop builds` workflow run and download the package from its `Artifacts` section.

Tags matching `v*` also publish the packages to GitHub Releases. To build the current platform locally, run:

```bash
yarn desktop:dist
```

Desktop dependencies are isolated in `desktop/package.json` and are installed only by desktop commands. Web deployment platforms therefore do not download Electron or `electron-builder` during their root dependency installation.
