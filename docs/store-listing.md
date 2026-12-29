# 移山看板 · 商店发布材料

- [商店字段、审核备注与内购文案](launch/store/copy.md)
- [验收记录、隐私问卷和提交清单](launch/README.md)
- [中英文网站与使用帮助](launch/index.html)
- [中文隐私政策](launch/privacy-zh.html) · [English privacy policy](launch/privacy-en.html)

按平台、语言拆分的 JSON 保存在 launch/store。价格以 build/storefronts.json 为准，内购界面显示 StoreKit 本地价格。首发两端分别计时 30 天。

修改政策正文或商店 JSON 后执行 `node scripts/check-store-materials.mjs` 生成网页和文案，再执行 `node scripts/check-store-materials.mjs --check` 验收。
