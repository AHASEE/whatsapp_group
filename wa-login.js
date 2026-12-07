// wa-login.js
// Sirf login + chats sync ke liye. Browser tab tak khula rehta hai jab tak aap band na karein.
// Run: node wa-login.js

const { chromium } = require('playwright');

(async () => {
  const context = await chromium.launchPersistentContext('./wa-session', {
    headless: false,
    viewport: { width: 1280, height: 800 },
  });
  const page = context.pages()[0] || (await context.newPage());

  context.on('close', () => {
    console.log('Browser band ho gaya. Bye!');
    process.exit(0);
  });

  await page.goto('https://web.whatsapp.com', { timeout: 120000 });
  console.log('WhatsApp Web khul gaya.');
  console.log('1) Agar QR aaye to phone se scan karein.');
  console.log('2) Loading bar poori hone tak intezar karein (10 minute tak lag sakte hain).');
  console.log('3) Phone mein internet chalu rakhein aur is window ko band na karein.');

  // jab tak chats ki list na dikhe, wait karte raho (koi timeout nahi)
  await page.waitForSelector('#pane-side span[title]', { timeout: 0 });

  console.log('\nChats load ho gaye! Login session save ho chuka hai.');
  console.log('Ab aap yeh window band kar sakte hain (ya Ctrl+C dabayein), phir main script chalayein.');
})();