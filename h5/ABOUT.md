# h5/ — 比赛 H5 前端与启动器

本目录是《The Call of AI》比赛版的 H5 前端与服务端启动器源码，与魔搭创空间线上部署（salmonrun/The_call_of_AI）同源：

- 页面本体：`index.html`、`app.js`、`pages.js`、`anim.js`、`wiring.js`、`styles.css`、`pages.css`、`assets/`、`specs/`、`mapping.json`（页面自带说明见同目录 `README.md`）
- 启动器：`launcher.py` — 静态托管本页面 + 引擎反向代理 + 魔搭 OAuth 登录（令牌仅存服务端、按 `trpg_session` 注入 `custom_api`，绝不进浏览器）

路径说明：`launcher.py` 中的 `WS_ROOT` / `ENGINE_ROOT` / `H5_ROOT` 常量按原始工作区布局解析（启动器位于 `agent_notes/wiring/`，引擎与 `files/h5-page/` 位于工作区根）。在本仓库中，引擎即仓库根目录、页面即本目录，部署时按实际布局调整这三个常量即可。
