import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { PRO_PRODUCT_ID as productId } from '../../src/shared/constants/purchase'

const source = ts.transpileModule(readFileSync('src/main/system/purchaseManager.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText

// Exercise the production coordinator with isolated, in-memory platform ports.
function fixture(files = new Map<string, string>(), mas = true) {
  let callback: (event: unknown, transactions: unknown[]) => void
  const finished: string[] = []
  const purchased: string[] = []
  const published: boolean[] = []
  const platform = {
    online: true, writable: true, products: [] as Array<{ productIdentifier: string; currencyCode: string; price: number; formattedPrice: string }>,
    result: { status: 'not_entitled', productId } as Record<string, unknown>,
    async checkEntitlement() { return JSON.stringify(platform.result) }
  }
  const modules: Record<string, unknown> = {
    'node:path': require('node:path'),
    'node:module': { createRequire: () => () => platform },
    'node:fs/promises': {
      readFile: async (key: string) => files.get(key),
      writeFile: async (key: string, value: string) => {
        if (!platform.writable) throw new Error('disk error')
        files.set(key, value)
      },
      rename: async (from: string, to: string) => { files.set(to, files.get(from)!); files.delete(from) },
      rm: async (key: string) => files.delete(key)
    },
    '../../shared/constants': { PRO_PRODUCT_ID: productId },
    './localize': { mainLocalize: (zh: string) => zh },
    electron: {
      app: { isPackaged: true },
      net: { isOnline: () => platform.online },
      safeStorage: { isEncryptionAvailable: () => true, encryptString: String, decryptString: String },
      BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: {
        send: (_: string, value: { isPro: boolean }) => published.push(value.isPro)
      } }] },
      inAppPurchase: {
        on: (_: string, listener: typeof callback) => { callback = listener },
        finishTransactionByDate: (date: string) => finished.push(date),
        canMakePayments: () => true, getProducts: async () => platform.products,
        purchaseProduct: async (id: string) => { purchased.push(id); return true }
      }
    }
  }
  const api = {} as typeof import('../../src/main/system/purchaseManager')
  runInNewContext(source, { exports: api, require: (key: string) => modules[key], __filename,
    process: { platform: 'darwin', mas, resourcesPath: '/resources', env: {}, defaultApp: true } })
  const event = (transactionState: string, productIdentifier = productId) => callback(null, [{ transactionState,
    payment: { productIdentifier }, transactionIdentifier: '123', transactionDate: '2026-01-01' }])
  return { api, platform, files, finished, published, event, purchased }
}

test('Mac tips require a lower same-currency live price and cannot unlock Pro', async () => {
  const f = fixture()
  await f.api.initializePurchaseManager('/fixture')
  const tip = 'com.seanran.yishankanban.tip.1'
  const product = (productIdentifier: string, price: number, currencyCode = 'USD') =>
    ({ productIdentifier, price, currencyCode, formattedPrice: currencyCode + price })
  f.platform.products = [product(tip, 4), product(tip + '0', 2), product(tip.replace('1', '2'), 4, 'CNY')]
  assert.equal((await f.api.loadTips()).length, 0)
  f.platform.products.push(product(productId, 5), product(tip.replace('1', '3'), 5), product(tip.replace('1', '4'), 6))
  const offers = await f.api.loadTips()
  assert.equal(offers.length, 1)
  assert.equal(offers[0].productId, tip)
  f.platform.products[3] = product(productId, 3)
  await assert.rejects(f.api.purchaseTip(offers[0]))
  assert.equal(f.purchased.length, 0)
  f.platform.products[3] = product(productId, 5)
  await f.api.purchaseTip(offers[0])
  await assert.rejects(f.api.purchaseTip(offers[0]))
  assert.deepEqual(f.purchased, [tip])
  f.event('purchased', tip)
  assert.equal(f.api.getPurchaseStatus().isPro, false)
  assert.equal(f.api.getPurchaseStatus().tipState, 'thanked')
  assert.equal(f.finished.length, 1)
  assert.equal(f.files.size, 0)
})

const grant = { status: 'entitled', productId, transactionId: '123' }
test('Mac purchase and restore callbacks never grant or finish without verified durable access', async () => {
  const f = fixture()
  await f.api.initializePurchaseManager('/test')
  for (const result of [{ status: 'unverified', productId }, { ...grant, productId: 'other' },
    { ...grant, transactionId: '' }, { ...grant, revocationDate: '2026-01-01' }]) {
    f.platform.result = result
    f.event('purchased')
    f.event('restored')
    await f.api.refreshPurchaseEntitlement(true)
  }
  f.platform.writable = false
  f.platform.result = grant
  await f.api.refreshPurchaseEntitlement(true)
  assert.equal(f.published.includes(true), false)
  assert.equal(f.finished.length, 0)
  assert.equal(f.files.size, 0)
  f.platform.writable = true
  assert.equal((await f.api.refreshPurchaseEntitlement(true)).isPro, true)
  assert.equal(f.files.size, 1)
  assert.equal(f.finished.length, 1)
})

test('Mac verified access survives offline restart and restore, signed revocation clears it', async () => {
  const f = fixture()
  f.platform.result = grant
  await f.api.initializePurchaseManager('/test')
  const offline = fixture(f.files)
  offline.platform.online = false
  await offline.api.initializePurchaseManager('/test')
  assert.equal(offline.api.isProPurchased(), true)
  assert.equal((await offline.api.refreshPurchaseEntitlement(true, false)).isPro, true)
  offline.platform.result = { status: 'error', productId }
  assert.equal((await offline.api.refreshPurchaseEntitlement(true)).isPro, true)
  const outsideStore = fixture(f.files, false)
  await outsideStore.api.initializePurchaseManager('/test')
  assert.equal(outsideStore.api.isProPurchased(), false)
  offline.platform.result = { ...grant, status: 'revoked', revocationDate: '2026-01-02' }
  assert.equal((await offline.api.refreshPurchaseEntitlement(true)).isPro, false)
  assert.equal(f.files.size, 0)
})
