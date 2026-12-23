import { test, expect } from '../fixtures/db-setup';
import { testDataBuilders } from '../fixtures/test-data';

test.setTimeout(120_000);

test('a session that expires while saving gives the work back after the login', async ({
    page,
    testDb,
    authToken,
}) => {
    const slug = `expired-${Date.now()}`;
    await testDb.createStudy(authToken, testDataBuilders.study({ slug }));
    const design = `/app/${testDb.getWorkspaceSlug()}/studies/${slug}/design`;
    const title = page.locator('#title');
    const offer = page.getByRole('alertdialog');
    const login = async () => {
        await page.getByLabel(/email/i).fill(testDb.getUserEmail());
        await page.getByLabel(/password/i).fill('testpassword');
        await page.getByRole('button', { name: /sign in/i }).click();
    };

    await page.goto(design);
    await login();
    await expect(page).toHaveURL(new RegExp(`${design}$`));
    const savedTitle = await title.inputValue();

    // Looking at a study leaves nothing to restore.
    await page.waitForTimeout(1500); // The backup is written one second after a change.
    await page.reload();
    await expect(title).toHaveValue(savedTitle);
    await expect(offer).toBeHidden();

    // Saved right after typing, with a session that has just expired.
    page.on('dialog', (dialog) => dialog.accept()); // "Leave the page?"
    const save = `**/api/admin/studies/${slug}`;
    await page.route(save, (route) =>
        route.request().method() === 'PATCH' ? route.fulfill({ status: 401 }) : route.fallback()
    );
    await title.fill('Written during the night');
    await page.keyboard.press('Control+s');
    await expect(page).toHaveURL(/\/login\?.*redirect=/);
    await page.unroute(save);

    await login();
    await expect(page).toHaveURL(new RegExp(`${design}$`));
    await expect(offer).toBeVisible();
    await expect(title).toHaveValue(savedTitle);
    await offer.getByRole('button', { name: 'Restore' }).click();
    await expect(title).toHaveValue('Written during the night');

    // Once saved, it is on the server and no longer offered.
    const saved = page.waitForResponse(
        (response) => response.request().method() === 'PATCH' && response.ok()
    );
    await page.keyboard.press('Control+s');
    await saved;
    await page.reload();
    await expect(title).toHaveValue('Written during the night');
    await expect(offer).toBeHidden();
});
