import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app, BrowserWindow, inAppPurchase, net, safeStorage } from 'electron'
import { PRO_PRODUCT_ID } from '../../shared/constants'
import type { PurchaseStatus, TipOffer } from '../../shared/types'
import { mainLocalize } from './localize'

interface StoredLicense {
  productId: string
  transactionId: string
  purchasedAt: string
  lastVerifiedAt: string
  entitlementMissingSince?: string
}

interface NativeEntitlementResult {
  status: 'entitled' | 'revoked' | 'not_entitled' | 'unverified' | 'unsupported' | 'error'
  productId: string
  transactionId: string | null
  revocationDate: string | null
  error: string | null
}

interface StoreKitEntitlementBridge {
  checkEntitlement: (productId: string) => Promise<string>
}

let licensePath = ''
let initialized = false
let restoreTimer: ReturnType<typeof setTimeout> | null = null
let nativeBridge: StoreKitEntitlementBridge | null | undefined
let lastVerificationAttempt = 0
let storedLicense: StoredLicense | null = null
const ENTITLEMENT_ABSENCE_GRACE_MS = 24 * 60 * 60_000
let status: PurchaseStatus = {
  productId: PRO_PRODUCT_ID,
  isPro: false,
  available: false,
  canMakePayments: false,
  state: 'free',
  localizedTitle: null,
  formattedPrice: null,
  error: null
}

function supported(): boolean {
  return app.isPackaged && process.platform === 'darwin' && process.mas === true
}

let entitlementChanged: ((isPro: boolean) => void) | undefined
export function onEntitlementChanged(callback: (isPro: boolean) => void): void {
  entitlementChanged = callback
}

function publish(patch: Partial<PurchaseStatus>): PurchaseStatus {
  const previouslyPro = status.isPro
  status = { ...status, ...patch }
  if (previouslyPro !== status.isPro) entitlementChanged?.(status.isPro)
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('purchase:status-changed', status)
  }
  return status
}

function entitlementBridge(): StoreKitEntitlementBridge | null {
  if (nativeBridge !== undefined) return nativeBridge
  try {
    const path = join(process.resourcesPath, 'native', 'storekit-entitlement.node')
    const requireNative = createRequire(__filename)
    nativeBridge = requireNative(path) as StoreKitEntitlementBridge
  } catch {
    nativeBridge = null
  }
  return nativeBridge
}

async function persistLicense(license: StoredLicense): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) throw new Error(mainLocalize('系统安全存储暂不可用', 'Secure system storage is unavailable'))
  const temp = licensePath + '.tmp'
  await writeFile(temp, safeStorage.encryptString(JSON.stringify(license)), { mode: 0o600 })
  await rename(temp, licensePath)
  storedLicense = license
}

async function loadStoredLicense(): Promise<StoredLicense | null> {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null
    const encrypted = await readFile(licensePath)
    const license = JSON.parse(safeStorage.decryptString(encrypted)) as Partial<StoredLicense>
    if (license.productId !== PRO_PRODUCT_ID || typeof license.transactionId !== 'string' || !license.transactionId.trim()
      || !license.lastVerifiedAt || !Number.isFinite(Date.parse(license.lastVerifiedAt))
      || !license.purchasedAt || !Number.isFinite(Date.parse(license.purchasedAt))) return null
    return license as StoredLicense
  } catch {
    return null
  }
}

// A StoreKit 1 callback is only a signal to check signed StoreKit 2
// entitlements. Leave transactions pending until the verified grant is durable.
const pendingTransactions = new Set<string>()
function finishPending(): void {
  for (const date of pendingTransactions) {
    try {
      inAppPurchase.finishTransactionByDate(date)
      pendingTransactions.delete(date)
    } catch { /* StoreKit can redeliver on the next launch. */ }
  }
}

const tipIds = Array.from({ length: 6 }, (_, index) => `com.seanran.yishankanban.tip.${index + 1}`)
let pendingTip: string | undefined

export async function loadTips(): Promise<TipOffer[]> {
  if (!supported() || !inAppPurchase.canMakePayments()) return []
  const products = await inAppPurchase.getProducts([PRO_PRODUCT_ID, ...tipIds])
  const pro = products.find(product => product.productIdentifier === PRO_PRODUCT_ID)
  if (!pro?.currencyCode || !Number.isFinite(pro.price) || pro.price <= 0) return []
  return products.filter(product => tipIds.includes(product.productIdentifier)
    && product.currencyCode === pro.currencyCode && product.price > 0
    && product.price < pro.price && product.formattedPrice)
    .sort((a, b) => a.price - b.price)
    .map(product => ({ productId: product.productIdentifier, formattedPrice: product.formattedPrice, title: product.localizedTitle }))
}

export async function purchaseTip(input: unknown): Promise<void> {
  const offer = input as Partial<TipOffer> | null
  if (!offer?.productId || !tipIds.includes(offer.productId) || pendingTip ||
    status.state === 'purchasing' || status.state === 'restoring') {
    throw new Error(mainLocalize('暂时无法打赏。', 'Tips are currently unavailable.'))
  }
  pendingTip = offer.productId
  publish({ tipState: 'purchasing' })
  try {
    const current = (await loadTips()).find(item => item.productId === offer.productId)
    if (!current || current.formattedPrice !== offer.formattedPrice ||
        !await inAppPurchase.purchaseProduct(current.productId)) throw new Error()
  } catch {
    pendingTip = undefined
    publish({ tipState: 'failed' })
    throw new Error(mainLocalize('打赏未完成，请重新加载价格。', 'Tip not completed. Refresh prices and try again.'))
  }
}

function processTransactions(transactions: Electron.Transaction[]): void {
  let verify = false
  for (const transaction of transactions) {
    const id = transaction.payment.productIdentifier
    if (tipIds.includes(id)) {
      const state = transaction.transactionState
      if (state === 'deferred' && pendingTip === id) publish({ tipState: 'deferred' })
      if (state === 'purchased' || state === 'failed') {
        if (!pendingTip || pendingTip === id) {
          pendingTip = undefined
          publish({ tipState: state === 'purchased' ? 'thanked' : 'failed' })
        }
        try { inAppPurchase.finishTransactionByDate(transaction.transactionDate) } catch { /* Apple can redeliver. */ }
      }
      continue
    }
    if (transaction.payment.productIdentifier !== PRO_PRODUCT_ID) continue
    if (transaction.transactionState === 'purchased' || transaction.transactionState === 'restored') {
      pendingTransactions.add(transaction.transactionDate)
      verify = true
    } else if (transaction.transactionState === 'failed') {
      publish({ state: status.isPro ? 'pro' : 'free', error: mainLocalize('购买未完成，请稍后重试。', 'Purchase not completed. Please try again.') })
      inAppPurchase.finishTransactionByDate(transaction.transactionDate)
    } else if (transaction.transactionState === 'deferred') {
      publish({ state: 'purchasing', error: mainLocalize('购买正在等待 Apple 批准', 'The purchase is awaiting Apple approval') })
    }
  }
  if (verify) void refreshPurchaseEntitlement(true)
}

let verificationQueue: Promise<void> = Promise.resolve()

export async function refreshPurchaseEntitlement(force = false, allowAbsenceGrace = true): Promise<PurchaseStatus> {
  if (!supported() || !initialized) return getPurchaseStatus()
  const now = Date.now()
  if (!force && now - lastVerificationAttempt < 5 * 60_000) return getPurchaseStatus()
  lastVerificationAttempt = now
  // Serialize startup, foreground, purchase and restore checks, including disk writes.
  const next = verificationQueue.then(() => verifyEntitlement(allowAbsenceGrace))
  verificationQueue = next.then(() => undefined, () => undefined)
  return next
}

function verificationUnavailable(): PurchaseStatus {
  return publish({
    state: status.isPro ? 'pro' : 'error',
    error: status.isPro
      ? mainLocalize('暂时无法验证购买，已保留专业版权益。', 'Verification unavailable. Your Pro access is preserved.')
      : mainLocalize('暂时无法验证购买，请稍后恢复购买，无需再次付款。', 'Verification unavailable. Try Restore Purchases later without paying again.')
  })
}

async function verifyEntitlement(allowAbsenceGrace: boolean): Promise<PurchaseStatus> {
  const bridge = entitlementBridge()
  if (!bridge) return verificationUnavailable()
  try {
    const result = JSON.parse(await bridge.checkEntitlement(PRO_PRODUCT_ID)) as NativeEntitlementResult
    if (result.productId !== PRO_PRODUCT_ID) return verificationUnavailable()
    const validId = typeof result.transactionId === 'string' && /^[1-9][0-9]*$/.test(result.transactionId)
    if (result.status === 'entitled' && validId && result.transactionId && result.revocationDate == null) {
      await persistLicense({
        productId: PRO_PRODUCT_ID,
        transactionId: result.transactionId,
        purchasedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString(),
        entitlementMissingSince: undefined
      })
      finishPending()
      if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = null }
      return publish({ isPro: true, state: 'pro', error: null })
    }
    if (result.status === 'revoked' && (!validId || !result.revocationDate || !Number.isFinite(Date.parse(result.revocationDate)))) return verificationUnavailable()
    if (result.status === 'not_entitled' && (!net.isOnline() || (pendingTransactions.size && !storedLicense))) {
      if (!storedLicense && !pendingTransactions.size && status.state === 'free') return getPurchaseStatus()
      return verificationUnavailable()
    }
    if (result.status === 'revoked' || result.status === 'not_entitled') {
      if (result.status === 'revoked') finishPending()
      if (result.status === 'not_entitled' && status.isPro && storedLicense && allowAbsenceGrace) {
        const missingSince = storedLicense.entitlementMissingSince
        const missingSinceTime = missingSince ? new Date(missingSince).getTime() : Number.NaN
        if (!Number.isFinite(missingSinceTime)) {
          await persistLicense({ ...storedLicense, entitlementMissingSince: new Date().toISOString() })
          return publish({ error: mainLocalize('Apple 当前未返回专业版权益，将保留上次状态并在稍后再次验证。', 'Apple did not return the Pro entitlement. The last state is preserved while verification is retried later.') })
        }
        if (Date.now() - missingSinceTime < ENTITLEMENT_ABSENCE_GRACE_MS) {
          return publish({ error: mainLocalize('Apple 当前未返回专业版权益，将保留上次状态并在稍后再次验证。', 'Apple did not return the Pro entitlement. The last state is preserved while verification is retried later.') })
        }
      }
      const wasPro = status.isPro
      storedLicense = null
      try { await rm(licensePath, { force: true }) } catch {
        return publish({ isPro: false, state: 'free', error: mainLocalize('无法更新本机授权记录，请重新启动应用。', 'Restart the app to update your local purchase record.') })
      }
      return publish({
        isPro: false,
        state: 'free',
        error: wasPro
          ? mainLocalize('Apple 已退款或撤销专业版购买，应用已恢复为免费版；已有数据不会被删除。', 'Apple has refunded or revoked the Pro purchase. The app is now in free mode; existing data was not deleted.')
          : null
      })
    }
    return verificationUnavailable()
  } catch {
    return verificationUnavailable()
  }
}

export async function initializePurchaseManager(userData: string): Promise<void> {
  if (initialized) return
  initialized = true
  licensePath = join(userData, 'purchase-license.bin')
  // Local Electron development cannot obtain a Mac App Store receipt. Treat it
  // as Pro by default so quota checks do not block normal development. The
  // explicit free-mode switch is intentionally ignored by every packaged app.
  if (!app.isPackaged && !process.mas && process.defaultApp) {
    const forceFree = process.env.YISHANKANBAN_TEST_FREE === '1'
    publish({
      isPro: !forceFree,
      available: false,
      canMakePayments: false,
      state: forceFree ? 'free' : 'pro',
      localizedTitle: null,
      formattedPrice: null,
      error: null
    })
    return
  }
  if (!supported()) {
    publish({ isPro: false, available: false, canMakePayments: false, state: 'unavailable', error: null })
    return
  }
  verificationQueue = loadStoredLicense().then(license => { storedLicense = license })
  inAppPurchase.on('transactions-updated', (_event, transactions) => {
    if (Array.isArray(transactions)) processTransactions(transactions)
  })
  await verificationQueue
  const isPro = Boolean(storedLicense)
  const canMakePayments = inAppPurchase.canMakePayments()
  publish({ isPro, available: true, canMakePayments, state: isPro ? 'pro' : 'free', error: null })
  const verification = refreshPurchaseEntitlement(true)
  try {
    const product = (await inAppPurchase.getProducts([PRO_PRODUCT_ID])).find((item) => item.productIdentifier === PRO_PRODUCT_ID)
    if (product) publish({ localizedTitle: product.localizedTitle, formattedPrice: product.formattedPrice })
  } catch {
    if (!status.isPro) publish({ error: mainLocalize('无法读取商品信息，请稍后重试。', 'Could not load product information. Please try again.') })
  }
  await verification
}

export function getPurchaseStatus(): PurchaseStatus {
  return { ...status }
}

export function isProPurchased(): boolean {
  return status.isPro
}

export async function purchasePro(): Promise<PurchaseStatus> {
  if (status.isPro || status.state === 'purchasing' || status.state === 'restoring') return getPurchaseStatus()
  if (pendingTransactions.size) return refreshPurchaseEntitlement(true)
  if (process.platform === 'win32') throw new Error(mainLocalize('当前 Windows 测试版暂不支持购买专业版。', 'Pro purchases are unavailable in this Windows preview.'))
  if (!supported()) throw new Error(mainLocalize('请使用 Mac App Store 版本购买专业版', 'Use the Mac App Store build to purchase Pro'))
  if (!inAppPurchase.canMakePayments()) throw new Error(mainLocalize('当前 Apple 账户不允许进行购买', 'This Apple account cannot make purchases'))
  publish({ state: 'purchasing', error: null })
  const accepted = await inAppPurchase.purchaseProduct(PRO_PRODUCT_ID).catch(() => false)
  if (!accepted && !status.isPro) publish({ state: 'free', error: mainLocalize('暂时无法购买，请稍后重试。', 'Purchase unavailable. Please try again later.') })
  return getPurchaseStatus()
}

export function restorePurchases(): PurchaseStatus {
  if (process.platform === 'win32') throw new Error(mainLocalize('当前 Windows 测试版暂不支持恢复购买。', 'Restoring purchases is unavailable in this Windows preview.'))
  if (!supported()) throw new Error(mainLocalize('请使用 Mac App Store 版本恢复购买', 'Use the Mac App Store build to restore purchases'))
  publish({ state: 'restoring', error: null })
  inAppPurchase.restoreCompletedTransactions()
  if (restoreTimer) clearTimeout(restoreTimer)
  restoreTimer = setTimeout(() => {
    restoreTimer = null
    void refreshPurchaseEntitlement(true, false).then((verified) => {
      if (!verified.isPro && !verified.error) publish({ state: 'free', error: mainLocalize('没有找到可恢复的专业版购买', 'No Pro purchase was found to restore') })
    })
  }, 8000)
  return getPurchaseStatus()
}
