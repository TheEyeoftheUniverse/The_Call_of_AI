# 出图需求（2026-11-28）

> **状态：已完成。** 2026-11-28 用项目负责人的个人 Routek key 按下面的提示词出图，切图、抠图后已接入（技能 `h5/assets/pages/profile/skills/`，持有物 `h5/assets/pages/profile/items/`，地图图标 `h5/assets/icon-map.png`）。要重出或替换，按同样文件名覆盖即可。

本目录列出 UI 优化需要新出的图、提示词和风格参考图。出好的图放到下面“交付文件名”指定的位置，代码按文件名接入。

## 通用要求

- **背景**：能出透明底最好。不能的话，统一用**纯色平涂背景**，不要纹理、渐变、暗角或投影：
  - 技能图标、持有物：纯深棕 `#2A1D12`（就是它们所在面板的颜色，抠图边缘有残留也不明显）
  - 地图图标：纯羊皮纸色 `#C9A777`
  - 不要用绿幕。之前等待动画的绿边就是绿幕溢色造成的
- **整张拼图出**更省：一张图里按网格排多个图标，我负责切开、抠图、统一尺寸。单个出也可以，把下面拼图提示词里的“grid”部分换成单个物件即可。
- 图里**不能有任何文字、字母、数字**，也不要画格子线。
- 分辨率：拼图每格不低于 300×300 像素。单图 1024×1024。
- 参考图：
  - `ref_skill.png`：技能图标的风格参考，是个人信息页已有的羊皮色剪影图标
  - `ref_item.png`：持有物的风格参考，是已有的手绘道具
  - `ref_ink.png`：地图图标的风格参考，是设置页的深棕墨色图标

出图工具支持“参考图 + 文字”时，带上对应参考图效果最好。

---

## 1. 主要技能图标（24 个，羊皮色剪影风）

用在个人信息页的“主要技能”格子里（深色底板）。覆盖模组默认技能、6 个职业的全部可选技能，外加 1 个通用图标，没有专属图标的技能都显示通用图标。

| # | 技能 | 画面 | 交付文件名 |
|---|---|---|---|
| 1 | 侦查 | 圆形放大镜里的一只眼睛 | `skill_spot.png` |
| 2 | 聆听 | 耳朵加三道声波 | `skill_listen.png` |
| 3 | 图书馆使用 / 图书馆 | 三本叠放的旧书 | `skill_library.png` |
| 4 | 教育 | 学士帽压在卷起的证书上 | `skill_education.png` |
| 5 | 心理学 | 侧脸头像，头里有螺旋 | `skill_psychology.png` |
| 6 | 说服 | 两只手握手 | `skill_persuade.png` |
| 7 | 话术 | 戏剧面具加一道卷曲的话语线 | `skill_fasttalk.png` |
| 8 | 魅惑 | 一支带茎的玫瑰 | `skill_charm.png` |
| 9 | 恐吓 | 举起的拳头加锯齿怒气线 | `skill_intimidate.png` |
| 10 | 潜行 | 踮脚走的兜帽人影 | `skill_stealth.png` |
| 11 | 斗殴 | 向前出拳的拳头加速度线 | `skill_brawl.png` |
| 12 | 闪避 | 侧身闪躲的人影加速度线 | `skill_dodge.png` |
| 13 | 驾驶（汽车） | 1920 年代汽车方向盘 | `skill_drive.png` |
| 14 | 急救 | 带十字的医生包 | `skill_firstaid.png` |
| 15 | 医学 | 听诊器 | `skill_medicine.png` |
| 16 | 历史 | 沙漏 | `skill_history.png` |
| 17 | 母语 | 羽毛笔压在一页信纸上 | `skill_language.png` |
| 18 | 法律 | 正义天平 | `skill_law.png` |
| 19 | 操作 | 扳手交叉齿轮 | `skill_operate.png` |
| 20 | 攀爬 | 抓住垂下绳索的手 | `skill_climb.png` |
| 21 | 跳跃 | 高高跃起、双腿分开的人影 | `skill_jump.png` |
| 22 | 神秘学 | 封面有五芒星的合上的魔典 | `skill_occult.png` |
| 23 | 投掷 | 甩臂扔石头加弧线 | `skill_throw.png` |
| 24 | 通用 | 八角罗盘星 | `skill_generic.png` |

交付位置：`h5/assets/pages/profile/skills/`

**提示词 A（第 1–12 个）**

```
A sprite sheet laid out as a 4 column by 3 row grid of 12 separate game UI icons, evenly spaced, each icon centered in its own cell with generous empty margin around it. No text, no letters, no numbers, no labels, no grid lines, no cell borders. The background is one perfectly flat solid dark brown color #2A1D12 everywhere, with no texture, no vignette and no shadows on it. Style: match the reference icons exactly - single-colour aged parchment-tan silhouettes with subtle paper grain and slightly darker worn edges, 1920s Lovecraftian investigator mood, bold readable shapes. Icons in reading order: 1 an eye seen through a round magnifying lens; 2 a human ear with three curved sound waves; 3 a stack of three old books; 4 a graduation mortarboard cap resting on a rolled diploma; 5 a human head in profile with a spiral inside it; 6 two hands clasped in a handshake; 7 a theatrical mask with a curling speech flourish; 8 a single rose with a stem; 9 a raised clenched fist with jagged anger lines; 10 a hooded figure tiptoeing; 11 a boxing fist punching forward with motion lines; 12 a figure leaning sideways dodging with motion lines.
```

**提示词 B（第 13–24 个）**

```
A sprite sheet laid out as a 4 column by 3 row grid of 12 separate game UI icons, evenly spaced, each icon centered in its own cell with generous empty margin around it. No text, no letters, no numbers, no labels, no grid lines, no cell borders. The background is one perfectly flat solid dark brown color #2A1D12 everywhere, with no texture, no vignette and no shadows on it. Style: match the reference icons exactly - single-colour aged parchment-tan silhouettes with subtle paper grain and slightly darker worn edges, 1920s Lovecraftian investigator mood, bold readable shapes. Icons in reading order: 1 a vintage 1920s car steering wheel; 2 a doctor's bag with a cross on it; 3 a stethoscope; 4 an hourglass; 5 a quill pen over a sheet of paper; 6 the scales of justice; 7 a wrench crossed over a cog wheel; 8 a hand gripping a hanging climbing rope; 9 a figure leaping high with legs apart; 10 a closed occult tome with a pentagram on the cover; 11 an arm throwing a stone with a motion arc; 12 an eight-pointed compass star.
```

---

## 2. 持有物图标（18 个，手绘道具风）

用在个人信息页“持有物”格子和持有物分页。物品来自 6 个职业的推荐携带物和模组里可以拿走的道具，外加 1 个通用图标。已有的手电筒、皮面笔记本、怀表/口袋表不用重出。

| # | 物品 | 画面 | 交付文件名 |
|---|---|---|---|
| 1 | 钢笔 | 金笔尖黑色钢笔 | `item_pen.png` |
| 2 | 记事本 | 带铅笔的小线圈本 | `item_pocketbook.png` |
| 3 | 驾驶证 | 皮套里的 1920 年代纸质驾照 | `item_license.png` |
| 4 | 听诊器 | 听诊器 | `item_stethoscope.png` |
| 5 | 急救包 | 白色铁皮急救盒，红十字 | `item_firstaid.png` |
| 6 | 处方笔记本 | 写满字迹的处方笺 | `item_prescription.png` |
| 7 | 相机 | 老式折叠皮腔相机 | `item_camera.png` |
| 8 | 记者证 | 挂绳上的记者证卡片 | `item_pressbadge.png` |
| 9 | 眼镜 | 圆形金属框眼镜 | `item_glasses.png` |
| 10 | 古旧书籍 | 厚皮面古书 | `item_oldbook.png` |
| 11 | 工作手套 | 一副棕色皮手套 | `item_workgloves.png` |
| 12 | 棍棒 | 短木棍 | `item_club.png` |
| 13 | 急救纱布 | 一卷白纱布绷带 | `item_gauze.png` |
| 14 | 放大镜 | 黄铜放大镜 | `item_magnifier.png` |
| 15 | 鉴定手套 | 一副白色薄棉手套 | `item_cottongloves.png` |
| 16 | 刀具 | 木柄猎刀 | `item_knife.png` |
| 17 | 打火机和一些易燃物 | 黄铜打火机，旁边一小捆引火木条 | `item_lighter.png` |
| 18 | 通用 | 扎口皮袋 | `item_generic.png` |

交付位置：`h5/assets/pages/profile/items/`

**提示词 C（第 1–9 个）**

```
A sprite sheet laid out as a 3 column by 3 row grid of 9 separate objects, evenly spaced, each object centered in its own cell with generous empty margin around it. No text, no letters, no numbers, no labels, no grid lines, no cell borders. The background is one perfectly flat solid dark brown color #2A1D12 everywhere, with no texture, no vignette, no cast shadows and no floor. Style: match the reference objects exactly - semi-realistic hand-painted vintage 1920s props, warm sepia, brass and worn leather tones, soft painterly shading, each object alone and fully visible. Objects in reading order: 1 a black fountain pen with a gold nib; 2 a small spiral pocket notebook with a pencil; 3 a 1920s paper driver's licence card in a leather sleeve; 4 a stethoscope; 5 a white tin first-aid kit with a red cross; 6 a prescription pad with handwritten scribbles; 7 a vintage folding bellows camera; 8 a press badge card on a lanyard; 9 a pair of round wire-rim spectacles.
```

**提示词 D（第 10–18 个）**

```
A sprite sheet laid out as a 3 column by 3 row grid of 9 separate objects, evenly spaced, each object centered in its own cell with generous empty margin around it. No text, no letters, no numbers, no labels, no grid lines, no cell borders. The background is one perfectly flat solid dark brown color #2A1D12 everywhere, with no texture, no vignette, no cast shadows and no floor. Style: match the reference objects exactly - semi-realistic hand-painted vintage 1920s props, warm sepia, brass and worn leather tones, soft painterly shading, each object alone and fully visible. Objects in reading order: 1 a thick antique leather-bound book; 2 a pair of brown leather work gloves; 3 a short wooden club; 4 a roll of white gauze bandage; 5 a brass magnifying glass; 6 a pair of thin white cotton gloves; 7 a hunting knife with a wooden handle; 8 a brass petrol lighter next to a small bundle of kindling sticks; 9 a closed leather drawstring pouch.
```

---

## 3. 地图图标（1 个，深棕墨色风）

放在游戏页左侧“地图”铭牌框里，文字移到偏下的位置。

交付：`h5/assets/icon-map.png`

**提示词 E**

```
One single icon centered on a perfectly flat solid parchment colour #C9A777 background, nothing else in the image, no text, no frame. The icon is a folded antique treasure map with a small compass rose on it, drawn in exactly the same style as the reference icons: dark brown ink, slightly engraved and embossed, worn edges, bold simple silhouette readable at small size.
```

---

## 不用出图的项

- 游戏页右上角三个图标太黑：先由代码后处理调色，效果不行再重出。
- 发送按钮的黑边：先从现有素材里抠出来。

---

## 4. 场景插画（2026-11-28 已完成）

每个地点一张手绘、偏暗的场景图，NPC（艾米莉，次卧）与危险实体（管家，客厅）画在各自场景里；客厅另有一张「激活态」，管家被惊动或开始追逐时使用。管家极高，头在画框之外，玩家始终看不到它的脸（模组设定：与之对视即疯狂）。

客厅共四张：普通待机 / 普通激活 / 弱化待机 / 弱化激活。弱化版做减法而不是打码：低机位只拍下半身、暖烛光、姿态端正、无畸形无血色；打开「弱化恐怖」时自动换用（提示词见 `scene-prompts-living-room.json`）。

- 交付：`h5/assets/scenes/<地点键>.webp`，激活态 `living_room_active.webp`
- 提示词：`scene-prompts.json`（风格参考为主页背景图下半部）
- 接入：`h5/horror.js`（`SCENES` 清单与 `ACTIVE_VARIANT`）
