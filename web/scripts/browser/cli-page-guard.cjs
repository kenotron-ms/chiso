// Playwright CLI's supported browser.initPage hook; one context per leased CLI.
exports.default = async ({ page }) => {
  const context = page.context();
  const limit = Number(process.env.CHISO_BROWSER_PAGE_LIMIT);
  const check = async () => {
    if (context.browser().contexts().length > 1) {
      await context.close();
      throw new Error('One fresh context per lease; acquire another case for a second context');
    }
    if (context.pages().length <= limit) return;
    await context.close();
    throw new Error(`Shared browser page limit ${limit} exceeded; verification failed`);
  };
  if (!context.__chisoPageGuard) {
    context.__chisoPageGuard = true;
    context.on('page', () => { void check().catch(error => { console.error(error.message); process.exitCode = 1; }); });
  }
  await check();
};
