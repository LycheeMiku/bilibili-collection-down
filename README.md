# [Collection Down](https://bilicollections.20070831.xyz)


Bilibili收藏集下载工具，支持下载视频，图片，表情包等

此项目旨在给予B站用户更好的站装扮以及收藏集下载体验


## Thanks To
- [bilibili-collections-archive](https://github.com/CloudyEagle/bilibili-collections-archive)
- [bilibili-API-collect](https://github.com/SocialSisterYi/bilibili-API-collect)

## Deploy
[![Use EdgeOne Pages to deploy](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)](https://edgeone.ai/pages/new?repository-url=https://github.com/heartalborada-del/Collection-Down)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fheartalborada-del%2FCollection-Down)

[![Deploy with Netlify](https://www.netlify.com/img/deploy/button.svg)](https://app.netlify.com/start/deploy?repository=https%3A%2F%2Fgithub.com%2Fheartalborada-del%2FCollection-Down)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https%3A%2F%2Fgithub.com%2Fheartalborada-del%2FCollection-Down)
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
```

## Desktop builds

Every push builds downloadable desktop packages for Windows, Linux, and macOS in GitHub Actions. Open the latest successful `Desktop builds` workflow run and download the package from its `Artifacts` section.

Tags matching `v*` also publish the packages to GitHub Releases. To build the current platform locally, run:

```bash
yarn desktop:dist
```

Desktop dependencies are isolated in `desktop/package.json` and are installed only by desktop commands. Web deployment platforms therefore do not download Electron or `electron-builder` during their root dependency installation.
