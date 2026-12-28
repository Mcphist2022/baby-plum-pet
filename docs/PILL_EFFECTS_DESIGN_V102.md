# 糖梅宝宝（Baby Plum Desktop Pet）50 种药丸 1 对 1 专属效果与原版资产蓝图（Batch 6 备用）

> 状态：设计 + 资产路径双定稿（待 Batch 5A/5B 卡牌与心/钥匙地面实体落盘后，作为 Batch 6 统一施工）
> 兼容红线：仅收录标准 Repentance 可解包资产，**严禁**将 Rep+ 专属 `undefined_teleport.wav`（id=912）列入强制清单；全部衍生动作/掉落物强制携带 `fromPill: true` 严防套娃；全部临时视觉效果到期 100% 自动复原。

---

## 一、需新增的原版资产精确清单（全部经 filelist.txt 与归档核真）

### 1. 贴图与骨架动画（共新增 10 个文件，严格区分大小写）
| 用途 | 新增路径（`filelist.txt` 原文） | 关键实现说明 |
| :--- | :--- | :--- |
| **炸弹（#3 炸弹变钥匙）** | `resources/gfx/004.000_bomb.anm2` | 复用仓库已有 `pickup_016_bomb.png`（192×256）与 `bomb_spark.png`；`body` Idle `(0,0,32,32)` pivot `(16,25)` |
| **漂亮苍蝇（#10）** | `resources/gfx/003.033_fly orbital.anm2`<br>`resources/gfx/familiar/familiar_orbitals_04_haloofflies.png` | 64×32 两帧 Idle `(0,0,32,32)` / `(32,0,32,32)`，pivot `(16,24)`，`YPosition=-6` |
| **标准棕色便便（#30）** | `resources/gfx/grid/grid_poop.anm2`<br>`resources/gfx/grid/grid_poop_1.png`<br>`resources/gfx/effects/effect_poopspawn.png` | 完整态 State5=`(128,0,32,32)`，Appear 配 `effect_poopspawn.png` 8 帧 64×64 |
| **友好蓝蜘蛛（#34 / #35）** | `resources/gfx/003.073_blue spider.anm2`<br>`resources/gfx/monsters/classic/monster_080_spider.png` | 无独立蓝蜘蛛 PNG，必须按 `.anm2` 的 `BlueTint`/`BlueOffset` 对黑蜘蛛实时染蓝；Walk 5 帧 32×16 |
| **友好蓝苍蝇（#38）** | `resources/gfx/003.043_attack fly.anm2`<br>`resources/gfx/familiar/familiar_other_06_attackflies.png` | 64×32 两帧 Idle `(0,0,32,32)` / `(32,0,32,32)`，pivot `(16,24)` |

### 2. 药丸细分原版音效（共新增 7 个 `.wav`，全部排除英文旁白）
| 槽位建议 | SoundId | `filelist.txt` 精确 `.wav` 路径 | 绑定药丸 |
| :--- | :---: | :--- | :--- |
| `pill_derp`（双变体） | 197 | `resources/sfx/player/derp 0.wav`<br>`resources/sfx/player/derp 1.wav` | **#8 我嗑药了**（直放，不播 `pill_gulp`） |
| `pill_teleport_1` / `_2` | 214 / 215 | `resources/sfx/feedback/hell portal.wav`<br>`resources/sfx/feedback/hell portal 2.wav` | **#19 传送药丸**（#31 `???` 乱传同步复用） |
| `pill_battery_charge` | 170 | `resources/sfx/feedback/battery charge.wav` | **#20 48小时能量！** |
| `pill_powerup_spewer` | 132 | `resources/sfx/feedback/power up spewer.wav` | 正向属性/增益药丸与 `thumbs_up` 叠播 |
| `pill_powerup_spewer_amp` | 604 | `resources/sfx/power up spewer amplified.wav` | 大药丸（`#15`）正向增益叠播 |

> 既有复用：#0 毒气 / #4 爆炸性腹泻 / #30 泻药 / #24 信息素大药丸均走 `SOUND_FART (37)`；#21 呕血 / #44 呕！ / #46 反刍！走 `pill_vomit`；其余无专属机制音的药丸均严格走原版 `thumbs_up` / `thumbs_down`（大药丸切 `amplified`）。

---

## 二、50 种药丸 1 对 1 专属效果定稿（`id 0..49`）

| ID | 名称 | 极性 | 桌宠 1 对 1 专属效果与资产绑定 |
| :---: | :--- | :---: | :--- |
| **0** | 毒气 (Bad Gas) | 中 | 播 `fart`，原地炸开浓绿毒雾扩散（大药丸范围更大）。 |
| **1** | 噩梦 (Bad Trip) | 负 | 播 `thumbs_down`，惨叫哆嗦飙出一滴血泊（无永久损失）；心情极低时触发反转彩蛋开心拉满。 |
| **2** | 钢铁双蛋 (Balls of Steel) | 正 | 泛金属蓝冷光 + 桌面掉出 **2 颗原版地面「魂心」**（复用 Batch 5 地面心实体，点击直接喂食）。 |
| **3** | 炸弹变钥匙 (Bombs are Key) | 中 | 原地生成 **原版炸弹**（`004.000_bomb.anm2` + `pickup_016_bomb.png`）虚晃一枪，化成烟雾变为 **1 把原版地面钥匙**。 |
| **4** | 爆炸性腹泻 (Explosive Diarrhea) | 中 | 播 `fart` + `thumbs_down`，糖梅慌张逃窜，3 秒内每隔 1 秒在身后拉出 1 颗红笑脸炸弹（共 3 颗，安全炸飞弹跳）。 |
| **5** | 生命全满 (Full Health) | 正 | 播 `thumbs_up` + `powerup_spewer`，暖红+金光治愈环，饱食度与心情拉满并开心蹦跶。 |
| **6** | 生命下降 (Health Down) | 负 | 播 `thumbs_down`，灰暗垂头丧气滤镜 4 秒（无永久扣减）。 |
| **7** | 生命上升 (Health Up) | 正 | 播 `thumbs_up` + `powerup_spewer`，暖红光环 + 桌面掉出 **1 颗原版地面「红心」**。 |
| **8** | 我嗑药了 (I Found Pills) | 中 | 播专属 **`pill_derp`**（`derp 0/1.wav`），糖梅定格滑稽呆滞鬼脸 8 秒，零数值变动。 |
| **9** | 青春期 (Puberty) | 中 | 头顶冒像素呆毛 8 秒；单次会话累计吃 3 次触发“长大了！”彩蛋大跳并吐 1 枚硬币。 |
| **10** | 漂亮苍蝇 (Pretty Fly) | 正 | 播 `thumbs_up`，生成 1 只 **原版黑苍蝇**（`003.033_fly orbital.anm2`）绕糖梅公转 12 秒（最多叠 3 只）。 |
| **11** | 射程下降 (Range Down) | 负 | 播 `thumbs_down`，费力吐出 3 颗飞出半寸就垂直坠地的短程红泪弹。 |
| **12** | 射程上升 (Range Up) | 正 | 播 `thumbs_up` + `powerup_spewer`，朝鼠标方向连射 5 颗超远贯穿屏幕的长程红泪弹。 |
| **13** | 移速下降 (Speed Down) | 负 | 播 `thumbs_down`，沉重蓝灰滤镜 + 移速降至 0.45× 持续 8 秒。 |
| **14** | 移速上升 (Speed Up) | 正 | 播 `thumbs_up` + `powerup_spewer`，疾风残影 + 移速飙升至 1.8× 持续 8 秒。 |
| **15** | 射速下降 (Tears Down) | 负 | 播 `thumbs_down`，憋足劲慢悠悠挤出 1 颗超大号笨重泪弹。 |
| **16** | 射速上升 (Tears Up) | 正 | 播 `thumbs_up` + `powerup_spewer`，复用豆奶高频连发朝鼠标狂喷 2 秒红泪弹雨。 |
| **17** | 幸运下降 (Luck Down) | 负 | 播 `thumbs_down`，头顶飘小灰乌云，当日幸运微降（不低于保底下限）。 |
| **18** | 幸运上升 (Luck Up) | 正 | 播 `thumbs_up` + `powerup_spewer`，金色星光演出并给当日幸运 +1（**不复用**额外羊皮纸幸运提示，避免横幅重叠）。 |
| **19** | 传送药丸 (Telepills) | 中 | 播 **`pill_teleport_1/2`**（`hell portal`），化作白光瞬间闪现到屏幕随机落点，落地懵圈 1 秒。 |
| **20** | 48小时能量！ (48 Hour Energy!) | 正 | 播 **`pill_battery_charge`** + `thumbs_up`，周身爆黄色电流火花 5 秒，触发开心招式。 |
| **21** | 呕血 (Hematemesis) | 中 | 播 `pill_vomit`，喷出一滩血泊 + 掉出 **1–2 颗原版地面「红心」**。 |
| **22** | 麻痹 (Paralysis) | 负 | 播 `thumbs_down`，原地石化定身 3.5 秒（轻微僵硬抽搐），到期解冻。 |
| **23** | 洞悉万物！ (I can see forever!) | 正 | 播 `thumbs_up`，双眼放光发金色声呐波纹，从桌面挖出 1–2 枚隐藏硬币。 |
| **24** | 费洛蒙 (Pheromones) | 中 | 原地散发粉红爱心雾气 6 秒（大药丸按原版叠播 `fart`），期间鼠标靠近时糖梅主动粘人贴贴。 |
| **25** | 失忆 (Amnesia) | 负 | 播 `thumbs_down`，头顶冒 `???` 气泡 6 秒，原地晕头转向画圈。 |
| **26** | 柠檬派对 (Lemon Party) | 正 | 播 `thumbs_up`，脸红并在脚下摊开大片亮黄色像素水渍（8 秒自然蒸发）。 |
| **27** | 你是巫师吗？ (R U A Wizard?) | 负 | 播 `thumbs_down`，切斗鸡眼晕眩态 6 秒，自动呈 ±45° 斜角交叉乱射红泪弹。 |
| **28** | 止痛药！ (Percs!) | 正 | 播 `thumbs_up`，浅蓝半透明护盾光圈 8 秒，淡定放松表情。 |
| **29** | 成瘾！ (Addicted!) | 负 | 播 `thumbs_down`，微红焦虑滤镜 + 高频打颤 6 秒，点到会吓一跳弹开。 |
| **30** | 泻药 (Re-Lax) | 中 | 播 `fart` + `thumbs_down`，6 秒内边移动边在身后拉出 **原版棕色便便**（`grid_poop_1.png` State5 + `effect_poopspawn.png`，数秒后淡出）。 |
| **31** | ??? | 负 | 播 `thumbs_down`，6 秒内每隔 2 秒触发 1 次随机短距闪现（共 3 次，复用 `pill_teleport_1`）。 |
| **32** | 变大 (One makes you larger) | 中 | 体型膨胀至 1.45× 持续 10 秒（大药丸 1.75× 巨无霸），带重踏感。 |
| **33** | 变小 (One makes you small) | 中 | 体型缩成 0.5× 迷你宝宝持续 10 秒（大药丸 0.35×），高频小碎步。 |
| **34** | 虫害！ (Infested!) | 正 | 播 `thumbs_up`，原地炸出 **3 只原版蓝蜘蛛**（`003.073_blue spider.anm2` + 染蓝 `monster_080_spider.png`）四散乱爬 5 秒后消失。 |
| **35** | 虫害？ (Infested?) | 正 | 播 `thumbs_up`，糖梅吓得原地蹦起，从身上抖出 **3 只原版蓝蜘蛛**围着自己打转 5 秒。 |
| **36** | 大力丸！ (Power Pill!) | 正 | 播 `thumbs_up`，蓝白高亮吃豆人无敌闪烁，5 秒满屏高速台球冲刺。 |
| **37** | 复古视觉 (Retro Vision) | 负 | 播 `thumbs_down`，分 3 波间歇触发低分辨率马赛克像素化滤镜（每波 1.5 秒）。 |
| **38** | 一生挚友！ (Friends Till The End!) | 正 | 播 `thumbs_up`，召唤 **3 只原版蓝苍蝇**（`003.043_attack fly.anm2` + `familiar_other_06_attackflies.png`）绕糖梅欢快飞舞 8 秒。 |
| **39** | 强效泻药 (X-Lax) | 负 | 播 `thumbs_down`，脚下冒出褐色打滑渍，糖梅惯性向前打滑一段刹车。 |
| **40** | 有点不对劲… (Something's wrong...) | 中 | 脚下渗出黑色粘稠焦油滩并冒黑泡，踩在上面移速变慢。 |
| **41** | 我好困… (I'm Drowsy...) | 正 | 播 `thumbs_up`，8 秒子弹时间（动作帧率、移动与泪弹 0.5× 慢动作，头顶飘 `Zzz`）。 |
| **42** | 我好兴奋！！！ (I'm Excited!!!) | 负 | 播 `thumbs_down`，8 秒鬼畜加速（动作帧率、移动与弹跳 1.8× 狂飙抖动）。 |
| **43** | 吞下！ (Gulp!) | 正 | 播 `thumbs_up`，将桌面当前闲置硬币一口吸干入账，满意打嗝。 |
| **44** | 呕！ (Horf!) | 中 | 播 `pill_vomit`，朝鼠标方向吐出一颗绿色抛物线吐根炸弹，落地炸绿烟。 |
| **45** | 漫步阳光！ (Feels like I'm walking on sunshine!) | 正 | 播 `thumbs_up`，七彩彩虹跑马灯闪烁 7 秒，半空欢快摇摆。 |
| **46** | 反刍！ (Vurp!) | 正 | 播 `pill_vomit`，在桌面重新吐出 1 颗随机新药丸（排除再抽到 #46 防套娃）。 |
| **47** | 弹速下降 (Shot Speed Down) | 负 | 播 `thumbs_down`，吹出一排慢悠悠漂浮滞空 4 秒的气泡状红泪弹。 |
| **48** | 弹速上升 (Shot Speed Up) | 正 | 播 `thumbs_up` + `powerup_spewer`，朝鼠标瞬间连射 4 发极速狙击红泪弹。 |
| **49** | 实验性药丸 (Experimental Pill) | 中 | 随机抽取 1 个正面特效 + 1 个负面整活同时叠加（如“变大 + 慢动作”）。 |
