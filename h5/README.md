# 庄园 H5 本地演示

直接打开 `index.html`，无需服务器、依赖安装或构建步骤。

- 固定 9:16（1584 × 2816）设计画布。`.stage` 使用 `aspect-ratio: 9/16` 与 `width: min(100vw, 56.25dvh)`（vh 回退），完整容纳于视口并居中，外围为深色留黑。所有组件沿用 mapping 百分比，素材仅等比缩放；没有多分辨率布局适配，暂不做响应式重排。
- 视觉基于获批 `ui-prototype/BASELINE.md` 与 `baseline-v20/mapping.json`。所需图片复制到 `assets/`。地图羊皮纹理 cover 铺满原框开口并沿用外轮廓裁切；暗幕使用原内容区范围。主持人位置依照构建器算法，由 story-frame-extended.png 原生尺寸及 bannerBox [183, 93, 481, 169] 投影得出。
- 层序：庄园 → 内容区暗幕 → 地图/正文/底部整件与输入 → 金眼触手外框 → 独立发送按钮。顶部三图标为占位，暂无功能。
- **SAMPLE / 全部数据与逻辑均为占位**。`sample-graph.json` 的 `locations`、`edges`、`current_location` 镜像只读参考 `../The-Call-of-AI/webui/static/js/map_view.js` 文件头的 mapData 契约；每个 location 使用 display_name、visited、map_position: [col,row]，增加 blurb 作为本地示例旁白。边为无向连接，locked 为 true 时禁止移动。
- 六个通用房间仅演示数据驱动。map_position 按数据坐标范围投影到地图开口安全区域；节点尺寸、选中环尺寸、当前节点下方铭牌偏移沿用基线。未探索节点仅显示 ?。点击与当前位置有未锁定边相连的节点，即可移动、标记访问并显示该房间 blurb。选中环使用 selection-ring.png 和 screen 混合模式。
- 输入文字后点击发送或按 Enter，追加玩家文字与固定主持人回复；支持中文输入法组合输入。移动房间时旁白区切换为新房间内容。刷新页面后全部重置。
- **尚未接引擎，联调 later**。没有后端、没有 fetch、没有服务器请求或持久化。HTML 内嵌 mapping.json 与 sample-graph.json 的相同初始副本以支持 file://；修改 JSON 后须同步 index.html 中对应 application/json 数据块。app.js 的所有状态仅在内存中。
- 按要求只核验文件存在、sample-graph.json 能解析、index.html 引用落在本目录且存在；未执行浏览器或视觉 QA。
