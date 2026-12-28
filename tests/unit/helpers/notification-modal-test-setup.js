// Browser feature tests are not about the one-time notification permission
// prompt; mark it dismissed for Playwright pages so the modal does not block
// unrelated UI interactions.
import { chromium } from "@playwright/test";

if (!chromium.__flashfoodsNotifModalPatched) {
  const origLaunch = chromium.launch.bind(chromium);
  const initPage = (page) => page.addInitScript(() => {
    try {
      if (!localStorage.getItem("notif_prompt_dismissed_at")) {
        localStorage.setItem("notif_prompt_dismissed_at", String(Date.now()));
      }
    } catch (e) {}
  });
  chromium.launch = async function (...args) {
    const browser = await origLaunch(...args);
    if (!browser.__flashfoodsNotifModalPatched) {
      browser.__flashfoodsNotifModalPatched = true;
      const origNewContext = browser.newContext.bind(browser);
      browser.newContext = async function (...ctxArgs) {
        const context = await origNewContext(...ctxArgs);
        const origNewPage = context.newPage.bind(context);
        context.newPage = async function (...pageArgs) {
          const page = await origNewPage(...pageArgs);
          await initPage(page);
          return page;
        };
        return context;
      };
      const origNewPage = browser.newPage.bind(browser);
      browser.newPage = async function (...pageArgs) {
        const page = await origNewPage(...pageArgs);
        await initPage(page);
        return page;
      };
    }
    return browser;
  };
  chromium.__flashfoodsNotifModalPatched = true;
}
