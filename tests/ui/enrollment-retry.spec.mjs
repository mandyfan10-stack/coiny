import { test, expect } from '@playwright/test';

const password = 'Disposable-Fixture-A';
async function open(page) {
  await page.route(/.*/, r => ['localhost','127.0.0.1','[::1]'].includes(new URL(r.request().url()).hostname) ? r.continue() : r.abort());
  await page.routeWebSocket(/.*/, () => {});
  await page.goto('/tests/ui/enrollment-retry-fixture.html');
}
async function enroll(page) {
  await page.getByLabel('Пароль шифрования', {exact:true}).fill(password);
  await page.getByLabel('Подтвердите пароль').fill(password);
  await page.getByRole('button', {name:'Создать ключи шифрования'}).click();
}
const writes = page => page.evaluate(() => [window.enrollmentFixture.backups, window.enrollmentFixture.profiles]);

test('confirmed enrollment survives a full local cache; retry unlock does not re-enroll', async ({page}) => {
  await open(page);
  await enroll(page);
  await expect(page.getByRole('heading', {name:'Разблокировка шифрования'})).toBeVisible();
  const error = page.locator('.e2ee-error-banner'), input = page.locator('#unlock-password');
  const submit = page.getByRole('button', {name:'Разблокировать историю'});
  await expect(error).toContainText('Шифрование уже настроено');
  await expect(input).toHaveValue('');
  await expect(page.getByTestId('local')).toHaveText('locked');
  expect(await page.evaluate(async () => (await window.enrollmentFixture.repeatSetup())?.success === true)).toBe(false);
  expect(await writes(page)).toEqual([1,1]);
  await page.evaluate(() => { window.enrollmentFixture.failRead = true; });
  await input.fill(password); await submit.click();
  await expect(error).toContainText('загрузить резервную копию');
  await page.evaluate(() => { window.enrollmentFixture.failRead = false; });
  await input.fill('Incorrect-fixture-password'); await submit.click();
  await expect(error).toContainText('Проверьте пароль');
  await input.fill(password); await submit.click();
  await expect(error).toContainText('сохранить ключ на устройстве');
  await expect(page.getByTestId('local')).toHaveText('locked');
  await page.evaluate(() => { window.enrollmentFixture.failLocal = false; });
  await submit.click();
  await expect(page.getByTestId('local')).toHaveText('ready');
  await expect(page.locator('.e2ee-modal-overlay')).toHaveCount(0);
  expect(await writes(page)).toEqual([1,1]);
});

test('obsolete enrollment completion cannot update a later account visit', async ({page}) => {
  await open(page);
  await page.evaluate(() => { window.enrollmentFixture.hold = true; window.enrollmentFixture.failLocal = false; });
  await enroll(page);
  await expect.poll(() => writes(page)).toEqual([1,1]);
  await page.evaluate(() => window.enrollmentFixture.visit('local-b'));
  await expect(page.getByTestId('owner')).toHaveText('local-b');
  await expect(page.locator('#setup-password')).toHaveValue('');
  await page.evaluate(() => window.enrollmentFixture.visit('local-a'));
  await expect(page.getByRole('heading', {name:'Разблокировка шифрования'})).toBeVisible();
  await page.evaluate(async () => { window.enrollmentFixture.release(); await window.enrollmentFixture.pending; });
  await expect(page.getByTestId('local')).toHaveText('locked');
  await expect(page.locator('#unlock-password')).toHaveValue('');
  expect(await writes(page)).toEqual([1,1]);
});

test('pending unlock is discarded on leaving and reentering the same account', async ({page}) => {
  await open(page); await enroll(page);
  await expect(page.getByRole('heading', {name:'Разблокировка шифрования'})).toBeVisible();
  await page.evaluate(() => { window.enrollmentFixture.failLocal=false;window.enrollmentFixture.holdRead=true; });
  await page.locator('#unlock-password').fill(password);
  await page.getByRole('button', {name:'Разблокировать историю'}).click();
  await expect.poll(()=>page.evaluate(()=>!!window.enrollmentFixture.resumeRead)).toBe(true);
  await page.evaluate(()=>window.enrollmentFixture.visit('local-b'));
  await expect(page.getByTestId('owner')).toHaveText('local-b');
  await expect(page.locator('#setup-password')).toHaveValue('');
  await page.evaluate(()=>window.enrollmentFixture.visit('local-a'));
  await expect(page.getByRole('heading', {name:'Разблокировка шифрования'})).toBeVisible();
  await page.evaluate(async()=>{window.enrollmentFixture.holdRead=false;window.enrollmentFixture.resumeRead();await window.enrollmentFixture.pending;});
  await expect(page.getByTestId('local')).toHaveText('locked');
  await expect(page.locator('#unlock-password')).toHaveValue('');
  await page.locator('#unlock-password').fill(password);
  await page.getByRole('button', {name:'Разблокировать историю'}).click();
  await expect(page.getByTestId('local')).toHaveText('ready');
  expect(await writes(page)).toEqual([1,1]);
});

test('an enrolled profile missing public metadata can neither start over nor unlock', async ({page}) => {
  await open(page);
  await page.evaluate(() => window.enrollmentFixture.incompleteProfile());
  await expect(page.getByRole('heading', {name:'Разблокировка шифрования'})).toBeVisible();
  expect(await page.evaluate(async () => (await window.enrollmentFixture.repeatSetup())?.success === true)).toBe(false);
  await page.locator('#unlock-password').fill(password);
  await page.getByRole('button', {name:'Разблокировать историю'}).click();
  await expect(page.locator('.e2ee-error-banner')).toContainText('данные шифрования профиля');
  await expect(page.getByTestId('local')).toHaveText('locked');
  expect(await writes(page)).toEqual([0,0]);
});

async function resetFromLockedForm(page) {
  await page.getByRole('button', {name:'Сбросить шифрование аккаунта'}).click();
  await page.getByRole('button', {name:'Да, сбросить ключи'}).click();
}

for (const returnToOriginal of [false, true]) {
  test('late reset leaves the newly enrolled ' + (returnToOriginal ? 'returning account' : 'different account') + ' intact', async ({page}) => {
    await open(page);
    await enroll(page);
    await expect(page.locator('#unlock-password')).toBeVisible();
    await page.evaluate(() => { window.enrollmentFixture.holdReset = true; });
    await resetFromLockedForm(page);
    await expect.poll(() => page.evaluate(() => !!window.enrollmentFixture.resumeReset)).toBe(true);
    await page.evaluate(() => { window.enrollmentFixture.failLocal = false; window.enrollmentFixture.visit('local-b'); });
    await expect(page.getByTestId('owner')).toHaveText('local-b');
    if (returnToOriginal) {
      await page.evaluate(() => window.enrollmentFixture.visit('local-a'));
      await expect(page.getByTestId('owner')).toHaveText('local-a');
    }
    await enroll(page);
    await expect(page.getByTestId('local')).toHaveText('ready');
    await page.evaluate(async () => { window.enrollmentFixture.resumeReset(); await window.enrollmentFixture.resetPending; });
    await expect(page.getByTestId('local')).toHaveText('ready');
    await expect(page.locator('.e2ee-modal-overlay')).toHaveCount(0);
    // Revisit without supplying the password: the newer visit's local record was preserved.
    const expectedOwner = returnToOriginal ? 'local-a' : 'local-b';
    await page.evaluate(() => window.enrollmentFixture.visit('dummy'));
    await expect(page.getByTestId('owner')).toHaveText('dummy');
    await page.evaluate(id => window.enrollmentFixture.visit(id), expectedOwner);
    await expect(page.getByTestId('local')).toHaveText('ready');
    expect(await writes(page)).toEqual([2,3]);
  });
}

test('explicit reset on the same visit still returns the user to setup', async ({page}) => {
  await open(page);
  await enroll(page);
  await expect(page.locator('#unlock-password')).toBeVisible();
  await resetFromLockedForm(page);
  await expect(page.locator('#setup-password')).toBeVisible();
  expect(await writes(page)).toEqual([1,2]);
});

test('reset cleanup removes its matching device record and keeps another profile version', async ({page}) => {
  await open(page);
  const remaining = await page.evaluate(async () => {
    window.enrollmentFixture.failLocal = false;
    return window.enrollmentFixture.resetStorageCheck();
  });
  expect(remaining).toEqual([false, 'new-profile', false]);
});
