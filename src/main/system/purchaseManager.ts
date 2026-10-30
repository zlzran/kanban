import { readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { app, BrowserWindow, inAppPurchase, safeStorage } from 'electron'
import { PRO_PRODUCT_ID } from '../../shared/constants'
import type { PurchaseStatus } from '../../shared/types'
import { mainLocalize } from './localize'

interface StoredLicense {
  productId: string
  transactionId: string
  purchasedAt: string
  lastVerifiedAt?: string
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
  return process.platform === 'darwin' && Boolean(process.mas)
}

function publish(patch: Partial<PurchaseStatus>): PurchaseStatus {
  status = { ...status, ...patch }
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('purchase:status-changed', status)
  }
  return status
}

function entitlementBridge(): StoreKitEntitlementBridge | null {
  if (nativeBridge !== undefined) return nativeBridge
  try {
    const path = app.isPackaged
      ? join(process.resourcesPath, 'native', 'storekit-entitlement.node')
      : join(app.getAppPath(), 'build', 'native', 'storekit-entitlement.node')
    const requireNative = createRequire(__filename)
    nativeBridge = requireNative(path) as StoreKitEntitlementBridge
  } catch {
    nativeBridge = null
  }
  return nativeBridge
}

async function persistLicense(license: StoredLicense): Promise<void> {
  if (!safeStorage.isEncryptionAvailable()) throw new Error(mainLocalize('系统安全存储暂不可用', 'Secure system storage is unavailable'))
  await writeFile(licensePath, safeStorage.encryptString(JSON.stringify(license)))
  storedLicense = license
}

async function loadStoredLicense(): Promise<StoredLicense | null> {
  try {
    if (!safeStorage.isEncryptionAvailable()) return null
    const encrypted = await readFile(licensePath)
    const license = JSON.parse(safeStorage.decryptString(encrypted)) as Partial<StoredLicense>
    if (license.productId !== PRO_PRODUCT_ID || typeof license.transactionId !== 'string' || !license.transactionId) return null
    return license as StoredLicense
  } catch {
    return null
  }
}

async function processTransactions(transactions: Electron.Transaction[]): Promise<void> {
  for (const transaction of transactions) {
    if (transaction.payment.productIdentifier !== PRO_PRODUCT_ID) continue
    if (transaction.transactionState === 'purchased' || transaction.transactionState === 'restored') {
      try {
        await persistLicense({
          productId: PRO_PRODUCT_ID,
          transactionId: transaction.originalTransactionIdentifier || transaction.transactionIdentifier,
          purchasedAt: transaction.transactionDate,
          lastVerifiedAt: new Date().toISOString(),
          entitlementMissingSince: undefined
        })
        if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = null }
        publish({ isPro: true, state: 'pro', error: null })
        setTimeout(() => { void refreshPurchaseEntitlement(true) }, 1000)
      } catch (error) {
        publish({ state: 'error', error: error instanceof Error ? error.message : mainLocalize('无法保存购买状态', 'Could not save purchase status') })
      } finally {
        inAppPurchase.finishTransactionByDate(transaction.transactionDate)
      }
    } else if (transaction.transactionState === 'failed') {
      publish({ state: status.isPro ? 'pro' : 'free', error: transaction.errorMessage || null })
      inAppPurchase.finishTransactionByDate(transaction.transactionDate)
    } else if (transaction.transactionState === 'deferred') {
      publish({ state: 'purchasing', error: mainLocalize('购买正在等待 Apple 批准', 'The purchase is awaiting Apple approval') })
    }
  }
}

export async function refreshPurchaseEntitlement(force = false, allowAbsenceGrace = true): Promise<PurchaseStatus> {
  if (!supported()) return getPurchaseStatus()
  const now = Date.now()
  if (!force && now - lastVerificationAttempt < 5 * 60_000) return getPurchaseStatus()
  lastVerificationAttempt = now
  const bridge = entitlementBridge()
  if (!bridge) {
    return publish({ error: mainLocalize('未能加载 StoreKit 权益校验模块，已保留上次验证状态', 'The StoreKit entitlement verifier could not be loaded; the last verified state is preserved') })
  }
  try {
    const result = JSON.parse(await bridge.checkEntitlement(PRO_PRODUCT_ID)) as NativeEntitlementResult
    if (result.status === 'entitled' && result.transactionId) {
      await persistLicense({
        productId: PRO_PRODUCT_ID,
        transactionId: result.transactionId,
        purchasedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString(),
        entitlementMissingSince: undefined
      })
      return publish({ isPro: true, state: 'pro', error: null })
    }
    if (result.status === 'revoked' || result.status === 'not_entitled') {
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
      await rm(licensePath, { force: true })
      storedLicense = null
      return publish({
        isPro: false,
        state: 'free',
        error: status.isPro
          ? mainLocalize('Apple 已退款或撤销专业版购买，应用已恢复为免费版；已有数据不会被删除。', 'Apple has refunded or revoked the Pro purchase. The app is now in free mode; existing data was not deleted.')
          : null
      })
    }
    return publish({
      error: result.error || mainLocalize('暂时无法验证 Apple 购买权益，已保留上次验证状态', 'The Apple entitlement could not be verified; the last verified state is preserved')
    })
  } catch (error) {
    return publish({
      error: error instanceof Error
        ? error.message
        : mainLocalize('暂时无法验证 Apple 购买权益，已保留上次验证状态', 'The Apple entitlement could not be verified; the last verified state is preserved')
    })
  }
}

export async function initializePurchaseManager(userData: string): Promise<void> {
  if (initialized) return
  initialized = true
  licensePath = join(userData, 'purchase-license.bin')
  // Local Electron development cannot obtain a Mac App Store receipt. Treat it
  // as Pro by default so quota checks do not block normal development. The
  // explicit free-mode switch is intentionally ignored by every packaged app.
  if (!app.isPackaged) {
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
  storedLicense = await loadStoredLicense()
  const isPro = Boolean(storedLicense)
  if (!supported()) {
    publish({ isPro, available: false, canMakePayments: false, state: isPro ? 'pro' : 'unavailable', error: null })
    return
  }
  inAppPurchase.on('transactions-updated', (_event, transactions) => {
    if (Array.isArray(transactions)) void processTransactions(transactions)
  })
  const canMakePayments = inAppPurchase.canMakePayments()
  publish({ isPro, available: true, canMakePayments, state: isPro ? 'pro' : 'free', error: null })
  try {
    const product = (await inAppPurchase.getProducts([PRO_PRODUCT_ID])).find((item) => item.productIdentifier === PRO_PRODUCT_ID)
    if (product) publish({ localizedTitle: product.localizedTitle, formattedPrice: product.formattedPrice })
  } catch (error) {
    publish({ error: error instanceof Error ? error.message : mainLocalize('无法读取商品信息', 'Could not load product information') })
  }
  await refreshPurchaseEntitlement(true)
}

export function getPurchaseStatus(): PurchaseStatus {
  return { ...status }
}

export function isProPurchased(): boolean {
  return status.isPro
}

export async function purchasePro(): Promise<PurchaseStatus> {
  if (status.isPro) return getPurchaseStatus()
  if (!supported()) throw new Error(mainLocalize('请使用 Mac App Store 版本购买专业版', 'Use the Mac App Store build to purchase Pro'))
  if (!inAppPurchase.canMakePayments()) throw new Error(mainLocalize('当前 Apple 账户不允许进行购买', 'This Apple account cannot make purchases'))
  publish({ state: 'purchasing', error: null })
  const accepted = await inAppPurchase.purchaseProduct(PRO_PRODUCT_ID)
  if (!accepted) publish({ state: 'free', error: mainLocalize('Apple 未接受该商品，请检查商品配置', 'Apple did not accept this product; check its configuration') })
  return getPurchaseStatus()
}

export function restorePurchases(): PurchaseStatus {
  if (!supported()) throw new Error(mainLocalize('请使用 Mac App Store 版本恢复购买', 'Use the Mac App Store build to restore purchases'))
  publish({ state: 'restoring', error: null })
  inAppPurchase.restoreCompletedTransactions()
  if (restoreTimer) clearTimeout(restoreTimer)
  restoreTimer = setTimeout(() => {
    restoreTimer = null
    void refreshPurchaseEntitlement(true, false).then((verified) => {
      if (!verified.isPro) publish({ state: 'free', error: mainLocalize('没有找到可恢复的专业版购买', 'No Pro purchase was found to restore') })
    })
  }, 8000)
  return getPurchaseStatus()
}
