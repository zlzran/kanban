import { useState } from 'react'
import type { PurchaseStatus, TipOffer } from '../../../../shared/types'
import { localize } from '../../contexts/LanguageContext'

export function SupportDeveloper({ status }: { status: PurchaseStatus }): React.JSX.Element {
  const [offers, setOffers] = useState<TipOffer[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const busy = loading || status.tipState === 'purchasing' || status.tipState === 'deferred'
    || status.state === 'restoring' || status.state === 'purchasing'
  async function load(): Promise<void> {
    setLoading(true)
    setFailed(false)
    try { setOffers(await window.api.loadTips()) }
    catch { setOffers([]) }
    finally { setLoading(false) }
  }
  async function submit(offer: TipOffer): Promise<void> {
    setLoading(true)
    setFailed(false)
    try { await window.api.purchaseTip(offer) }
    catch { setFailed(true); setOffers(null) }
    finally { setLoading(false) }
  }
  return <div id="settings-tips" className="settings-row purchase-settings-row support-developer">
    <div>
      <strong>{localize('支持作者', 'Support the developer')}</strong>
      <span>{localize('自愿打赏，可重复购买。', 'Tips are optional. You can tip more than once.')}</span>
      <span aria-live="polite">
        {failed || status.tipState === 'failed' ? localize('打赏未完成。', 'Tip not completed.')
          : status.tipState === 'thanked' ? localize('感谢你的支持！一步一石，终可移山。', 'Thank you for your support! Stone by stone, even mountains yield.')
          : status.tipState === 'deferred' ? localize('正在等待 Apple 批准。', 'Awaiting approval from Apple.')
          : status.tipState === 'purchasing' ? localize('正在处理打赏…', 'Processing your tip…')
          : offers?.length === 0 ? localize('暂时无法获取打赏价格。', 'Tip prices are currently unavailable.') : null}
      </span>
    </div>
    <div className="purchase-actions">
      {offers?.length ? <>
        {offers.map(item => <button key={item.productId} className="secondary-button"
          disabled={busy} title={item.title} onClick={() => void submit(item)}>{item.formattedPrice}</button>)}
        <button className="secondary-button" onClick={() => setOffers(null)}>{localize('收起', 'Close')}</button>
      </> : <button className="secondary-button" disabled={busy || !status.available || !status.canMakePayments}
        onClick={() => void load()}>{localize('查看打赏选项', 'View tip options')}</button>}
    </div>
  </div>
}
