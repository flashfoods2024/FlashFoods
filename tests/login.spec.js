import { test, expect } from '@playwright/test';

test.describe('Authentication', () => {
  test('student login with valid credentials', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('student@college.test');
    await page.locator('input[name="password"]').fill('vendor@1');
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page).toHaveURL('/');
  });

  test('login with invalid credentials shows error', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill('student@college.test');
    await page.locator('input[name="password"]').fill('wrongpassword');
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.locator('.flash--error')).toBeVisible();
  });

  // Student registration offers both entry points: Google and the manual
  // email/password form, which join the same phone + emailed-code flow.
  test('signup offers Google and email/password', async ({ page }) => {
    await page.goto('/signup');
    await expect(page.getByRole('link', { name: /continue with google/i })).toHaveAttribute(
      'href',
      '/auth/google/register'
    );
    await expect(page.locator('input[name="email"]')).toHaveCount(1);
    await expect(page.locator('input[name="password"]')).toHaveCount(1);
    await expect(page.locator('form[action="/signup/manual"]')).toHaveCount(1);
  });
});
