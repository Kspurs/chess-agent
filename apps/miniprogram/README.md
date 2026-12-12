# 国际象棋小程序

用微信开发者工具导入本目录。项目使用原生 WXML、WXSS 和 JavaScript。

## 功能

- 资讯页聚合 FIDE 和 Lichess，支持来源筛选、标题搜索和离线预览。
- 底栏「发现」展示哔哩哔哩、央视网、YouTube 的国际象棋精选视频，可按平台、棋手或主题查找。目录随小程序发布，离线可浏览，不需要 API 密钥。B 站提供小程序跳转，所有视频均可复制原片链接到浏览器观看。不会抓取或托管视频文件。增删条目请编辑 [catalog.js](pages/discover/catalog.js)。
- 原底栏「开局」可从资讯首页的「开局学习」或发现页底部进入。
- 对弈页支持 Lichess 电脑对弈、快速匹配、通信棋邀请、收发和撤销挑战。标准棋盘支持执黑、升变、时钟、取消、认输和和棋。
- 最近对局可以导出 PGN、向对手发出 5+3 再战邀请，并用 Stockfish 复盘。可查看关键失误、逐步演示引擎变化、让教练解释所选局面。
- 刷题页提供题型筛选、棋盘作答、提示和训练进度。开局页和 Web 共用课程目录。
- 账号页提供 Lichess 绑定、重新授权、解绑和一般棋类问答入口。

## 联调

1. 在仓库根目录运行 `pnpm build`，然后按 [后端说明](../../infrastructure/README.md) 启动 API。
2. 为后端设置 `WECHAT_APP_ID` 和 `WECHAT_APP_SECRET`。使用对应的小程序 AppID 导入项目。AppSecret 只保存在后端。
3. 把 `config.js` 的 `apiBaseUrl` 设置为 API 地址。微信开发者工具本地联调可临时勾选「不校验合法域名」。真机使用 HTTPS，并在微信公众平台配置 request 合法域名。
4. 将 `LICHESS_REDIRECT_URI` 指向 Web 的 OAuth 回调。小程序使用同目录下的 `miniprogram` 回调。例如 Web 用 `https://chess.example/v1/oauth/lichess/callback` 时，浏览器必须能访问 `https://chess.example/v1/oauth/lichess/miniprogram`。
5. 在小程序 **账号** 页生成授权链接，到系统浏览器打开并在 Lichess 同意授权，再回小程序刷新状态并确认用户名。此前绑定的账号可重新授权以开启读取挑战的权限。

微信登录标识用于恢复同一个小程序用户的账户与训练进度。微信会话和 Web 浏览器会话各自独立，可以分别授权同一个 Lichess 账号。对弈走法、匹配及挑战权限由 Lichess Board API 和 Challenge API 决定。标准棋是当前支持操作和复盘的棋种。随机匹配提供快棋和慢棋，直接挑战额外提供较短用时选项和通信棋。Lichess 锦标赛、研究、站内消息和其他站点功能仍可在 Lichess 使用。

真实授权需要微信 AppID、AppSecret、公开 HTTPS 回调和 Lichess 登录。资讯与开局读接口可独立使用。
