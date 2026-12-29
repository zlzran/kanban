# 移山看板 · 双语发布包

这是本地验收包。尚未创建商店记录、上传构建或提交审核。可直接阅读 [全部商店字段](store/copy.md)，或打开 [支持页](index.html) 切换语言。不要整包部署到网站。

## 商店录入

| 应用 | 简体中文 | 美式英语 | 专业版常规价 / 首发价 |
| --- | --- | --- | --- |
| Mac 1.0.0 | [zh-Hans](store/mac-zh-Hans.json) | [en-US](store/mac-en-US.json) | ¥168 / ¥128 · US$39.99 / US$29.99 |
| iOS 1.0，含 iPhone 和 iPad | [zh-Hans](store/ios-zh-Hans.json) | [en-US](store/ios-en-US.json) | ¥98 / ¥68 · US$19.99 / US$14.99 |

两条应用记录建议选择效率类，免费下载。分别核实名称是否可用，按最终构建确认版本号、版权人及年份。首发版本不填更新说明。英文稿采用美式拼写，供其他英语地区复用，首发覆盖中国大陆、美国、英国、加拿大、澳大利亚、新加坡和新西兰，价格见 [七个地区的目标价](store/prices.json)。首发优惠从各端上线日起单独计算 30 天。商店实际价档、税费及恢复原价日期须在后台核实。

[内购清单](store/purchases.json) 含两项非消耗型专业版、Mac 六档和 iOS 五档消耗型打赏。先按应用创建对应商品，再录入名称、描述和审核备注。各地确认每档打赏低于当时当地专业版价格。打赏不授予权益。用实际沙盒商品页面另截内购审核图，核实取消、延迟批准、重复点击、退款、恢复、断网重启、未加载价格和促销切换。产品页截图不替代内购审核图。

审核不需移山账号。英文 reviewNotes 供审核团队使用，中文用于核对。审核联系人姓名、电话、邮箱均留待填写。若审核需要验证 S3，准备限权、可撤销的空测试桶和单独的安全交付途径，勿把密钥写进本包。

## 产品页截图顺序

| 设备与规格 | 简体中文 | English |
| --- | --- | --- |
| Mac 1440 × 900 | [项目](zh.png) · [今天](zh-today.png) | [Project](en.png) · [Today](en-today.png) |
| iPhone 1320 × 2868 | [项目](iphone-zh-projects.jpg) · [今天](iphone-zh-now.jpg) · [重要](iphone-zh-important.jpg) | [Project](iphone-en-projects.jpg) · [Today](iphone-en-now.jpg) · [Important](iphone-en-important.jpg) |
| iPad 2064 × 2752 | [看板](ipad-zh.jpg) | [Kanban](ipad-en.jpg) |

使用虚构的山野手记项目和独立演示环境。Mac 为 Electron 实际界面，iOS 为模拟器界面。尺寸按 [Apple 截图规格](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications/) 检查。文案检查依据 [版本信息](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information/) 和 [内购信息](https://developer.apple.com/help/app-store-connect/reference/in-app-purchases-and-subscriptions/in-app-purchase-information/)。

## 隐私政策和网站

[中文政策](privacy-zh.html) · [English policy](privacy-en.html)。Mac 从设置 → 系统展开，iPhone 从设置 → 关于进入，iPad 宽屏先点工具栏齿轮。移动端欢迎页也可阅读。两个客户端使用随应用打包的同一份中英文正文。

发布前确认实际运营主体、有效联系渠道、政策生效日期和适用地区要求。公开联系邮箱暂空。当前政策指向 App 支持，必须先在支持页补齐有效联系方式，避免用户找不到开发者。按最终运营情况复核 [Apple 隐私要求](https://developer.apple.com/app-store/review/guidelines/#privacy) 和 [个人信息保护法第十七条](https://wb.flk.npc.gov.cn/flfg/PDF/f67af9f12e1b4c83a998cf5a876ce0e4.pdf#page=3)。

仅部署 index.html、zh.png、en.png、privacy-zh.html、privacy-en.html。上线前移除预览标记，核对价格和购买入口。托管后用实际 HTTPS 地址填写以下路径，确认无需登录、手机可读、语言正确。

| 字段 | 中文 | English |
| --- | --- | --- |
| Support URL | index.html?lang=zh#help | index.html?lang=en#help |
| Privacy Policy URL | privacy-zh.html | privacy-en.html |
| Marketing URL，可选 | index.html?lang=zh | index.html?lang=en |

## App 隐私问卷核对表

两端按最终签名包分别确认。现有隐私清单声明无跟踪、无收集类型。按 [Apple 数据收集定义](https://developer.apple.com/app-store/app-privacy-details/) 核查开发者及合作方能否在满足即时请求所需时间以外访问数据。当前建议不跟踪。只有下列核查均支持时，才选择 Data Not Collected。

| 数据流 | 当前实现与提审前核对 |
| --- | --- |
| 项目、笔记、附件、习惯、提醒、专注 | 默认在本机处理。核查最终包的崩溃报告、日志和任何第三方 SDK。隐私空间隐藏项目，数据库文件没有整库加密。 |
| 用户自选 S3 | 客户端直连用户配置的服务。确认开发者和合作方无法访问存储桶、请求日志或凭据。若改用托管、代理或可访问的服务，重新评估用户内容、标识符和使用数据。 |
| StoreKit | Apple 处理支付，本地验证购买。核实无自建交易上报、广告归因或用户画像。若新增服务端交易关联，复核购买记录和标识符。 |
| 联系支持 | 当前没有内置反馈收集表单。启用邮箱或工单前检查联系信息、用户内容、留存和删除路径，重新核对是否满足可选披露条件。 |
| 其他发布事项 | 按最终二进制核查所需理由 API、隐私清单、加密出口合规、年龄分级、内容权利及中国大陆备案要求。 |

## 验收边界

- Mac 架构、国际化、类型检查和构建通过。8 项 Electron 测试覆盖额度、导入、购买入口、政策切换和截图。另有 2 项离线网页测试覆盖 375 与 1440 像素宽度。
- iOS 中英文目录 1128 项均有译文，格式占位符顺序一致，英文值未发现汉字。模拟器构建、图标、交互、富文本、笔记恢复和 201 项 XCTest 通过，另有 3 项 Swift Testing 通过。已逐字节对比包内两份政策。
- 截图人工抽查覆盖两种语言的项目和任务界面。英文设置页的专注时长已修复并复验。宽屏齿轮已在模拟器确认显示。目录检查无法覆盖代码拼接的所有动态提示。真机仍需点通购买恢复、政策、同步、提醒、长文本和大字号，检查深色模式与 VoiceOver。
- 仓库根目录执行 `node scripts/check-store-materials.mjs --check` 核查文案、价格表、政策网页、语言目录和 12 张截图。当前检查通过仅代表本地材料一致。公开网址、真实联系人、后台价格和沙盒交易尚待确认。
