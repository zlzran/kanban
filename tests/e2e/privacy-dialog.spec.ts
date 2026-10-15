import { test, expect } from './fixtures'

test('privacy dialog credentials and recovery controls use readable themed surfaces', async ({ mainPage }) => {
  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '解锁隐私空间' }).click()

  const dialog = mainPage.getByRole('dialog', { name: '设置隐私空间' })
  const password = dialog.getByPlaceholder('新密码（至少 8 个字符）')
  await expect(dialog).toBeVisible()
  await expect(password).toBeVisible()

  for (const target of [dialog, password]) {
    const background = await target.evaluate((element) => getComputedStyle(element).backgroundColor)
    expect(background).not.toBe('transparent')
    expect(background).not.toMatch(/^rgba\(/)
    expect(background).not.toMatch(/\/\s*(?:0(?:\.\d+)?|\.\d+)\s*\)$/)
  }

  await password.fill('privacy-test-password')
  await dialog.getByPlaceholder('再次输入新密码').fill('privacy-test-password')
  await dialog.getByRole('button', { name: '确认' }).click()

  const recoveryDialog = mainPage.getByRole('dialog', { name: '保存恢复码' })
  const recoveryCode = recoveryDialog.locator('.privacy-recovery-code')
  const savedButton = recoveryDialog.getByRole('button', { name: '我已保存' })
  await expect(recoveryDialog).toBeVisible()
  await expect(recoveryCode).toBeVisible()
  await expect(recoveryDialog).toHaveAttribute('aria-modal', 'true')
  await expect(recoveryDialog.getByText('恢复码仅可使用一次，请保存下方恢复码。')).toBeVisible()

  const centered = await recoveryDialog.evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return {
      horizontalOffset: Math.abs(rect.left + rect.width / 2 - window.innerWidth / 2),
      verticalOffset: Math.abs(rect.top + rect.height / 2 - window.innerHeight / 2)
    }
  })
  expect(centered.horizontalOffset).toBeLessThan(2)
  expect(centered.verticalOffset).toBeLessThan(2)

  await mainPage.locator('.privacy-password-backdrop').click({ position: { x: 4, y: 4 } })
  await mainPage.keyboard.press('Escape')
  await expect(recoveryDialog).toBeVisible()

  const surfaces = await recoveryDialog.evaluate((element) => {
    const darkControlProbe = document.createElement('span')
    darkControlProbe.style.background = 'var(--control-quiet)'
    element.append(darkControlProbe)
    const darkControl = getComputedStyle(darkControlProbe).backgroundColor
    darkControlProbe.remove()
    return {
      recovery: getComputedStyle(element.querySelector('.privacy-recovery-code')!).backgroundColor,
      copyButton: getComputedStyle(element.querySelector('.privacy-dialog-actions .secondary-button')!).backgroundColor,
      savedButton: getComputedStyle(element.querySelector('.privacy-dialog-actions .primary-button')!).backgroundColor,
      darkControl
    }
  })
  expect(surfaces.recovery).not.toBe(surfaces.darkControl)
  expect(surfaces.savedButton).toBe(surfaces.copyButton)

  await savedButton.click()
  await mainPage.locator('.app-bottom-bar').hover()
  await mainPage.getByRole('button', { name: '管理隐私空间' }).click()
  await mainPage.getByRole('menuitem', { name: '生成恢复码' }).click()

  const rotateDialog = mainPage.getByRole('dialog', { name: '生成恢复码' })
  await rotateDialog.getByPlaceholder('当前密码').fill('privacy-test-password')
  await rotateDialog.getByRole('button', { name: '确认' }).click()
  await expect(mainPage.getByRole('dialog', { name: '保存恢复码' })
    .getByText('恢复码仅可使用一次。原恢复码已失效，请保存下方新恢复码。')).toBeVisible()
})
