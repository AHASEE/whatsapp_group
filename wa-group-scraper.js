// wa-group-scraper.js  (v3: search ke kai fallbacks + diagnostics)
// Run (history copy):  node wa-group-scraper.js "Group Ka Naam"
// Run (live mode):     node wa-group-scraper.js "Group Ka Naam" --live

const { chromium } = require('playwright');
const fs = require('fs');

const GROUP_NAME = process.argv[2];
const LIVE = process.argv.includes('--live');
const MAX_SCROLLS = 200; // zyada se zyada kitni baar scroll karna hai (ruk jati hai jab naya message na aaye)
const OUT_FILE = 'messages.json';

if (!GROUP_NAME) {
  console.error('Usage: node wa-group-scraper.js "Group Name" [--live]');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Browser ke andar chalne wala code: visible messages nikalta hai
function extractMessages() {
  const rows = document.querySelectorAll('#main div[data-id]');
  const out = [];
  rows.forEach((row) => {
    const id = row.getAttribute('data-id');
    const meta = row.querySelector('[data-pre-plain-text]');
    const pre = meta ? meta.getAttribute('data-pre-plain-text') : '';
    const textEls = row.querySelectorAll('span.selectable-text');
    const text = [...textEls].map((e) => e.innerText).join('\n').trim();
    if (!id || !text) return;
    out.push({ id, pre, text });
  });
  return out;
}

// "[10:30 am, 15/11/2026] Ali: " -> { time, sender }
function parsePre(pre) {
  const m = pre.match(/^\[(.+?)\]\s*(.*?):\s*$/);
  return m ? { time: m[1], sender: m[2] } : { time: '', sender: '' };
}

// Search box par focus lane ki koshish. true = focus ho gaya
async function focusSearch(page) {
  const candidates = [
    'input[type="text"]',
    'input[type="search"]',
    '[role="searchbox"]',
    '[role="textbox"][contenteditable="true"]',
    '#side div[contenteditable="true"]',
    'div[contenteditable="true"][data-tab="3"]',
    '[aria-label*="Search" i]',
    '[placeholder*="Search" i]',
    '[title*="Search" i]',
  ];

  for (const sel of candidates) {
    const loc = page.locator(sel).first();
    try {
      if ((await loc.count()) === 0) continue;
      await loc.click({ timeout: 3000 });
      console.log('Search box mil gaya:', sel);
      return true;
    } catch (_) {
      // agla selector
    }
  }

  // Fallback: WhatsApp ka apna shortcut (search focus)
  console.log('Selectors fail, keyboard shortcut try kar raha hoon...');
  await page.keyboard.press('Control+Alt+/');
  await sleep(800);
  const focused = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el) return false;
    return (
      el.tagName === 'INPUT' ||
      el.isContentEditable ||
      el.getAttribute('role') === 'textbox' ||
      el.getAttribute('role') === 'searchbox'
    );
  });
  if (focused) console.log('Shortcut se search focus ho gaya.');
  return focused;
}

// Failure par page ke saare input-jaise elements save karo
async function dumpDiagnostics(page) {
  try {
    await page.screenshot({ path: 'debug.png' });
    const info = await page.evaluate(() => {
      const els = document.querySelectorAll(
        'input, [contenteditable], [role="textbox"], [role="searchbox"], [aria-label*="earch" i]'
      );
      return [...els].map((e) => e.outerHTML.slice(0, 300));
    });
    fs.writeFileSync('debug-elements.txt', info.join('\n\n'), 'utf8');
    console.error('debug.png aur debug-elements.txt save ho gaye.');
  } catch (e) {
    console.error('Diagnostics save nahi hue:', e.message);
  }
}

(async () => {
  // persistent context: QR sirf pehli baar scan karna hoga
  const context = await chromium.launchPersistentContext('./wa-session', {
    headless: false,
    viewport: { width: 1280, height: 800 },
  });
  const page = context.pages()[0] || (await context.newPage());

  try {
    await page.goto('https://web.whatsapp.com');
    console.log('WhatsApp Web khul gaya. Agar QR aaye to phone se scan karein...');
    // jab tak chats ki asli list na dikhe (loading bar khatam), 10 minute tak wait
    await page.waitForSelector('#pane-side span[title]', { timeout: 600000 });
    console.log('Chats load ho gaye.');
    await sleep(3000);

    // 1) Search se group dhoondo
    const searchOk = await focusSearch(page);
    if (searchOk) {
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await page.keyboard.type(GROUP_NAME, { delay: 60 });
      await sleep(2500);
    } else {
      console.log('Search nahi mila. Seedha chat list mein group dhoondh raha hoon...');
    }

    // 2) Group ko list mein dhoondo aur click karo
    let groupItem = page.locator(`#pane-side span[title="${GROUP_NAME}"]`).first();
    if ((await groupItem.count()) === 0) {
      groupItem = page.locator('#pane-side').getByText(GROUP_NAME, { exact: true }).first();
    }
    if ((await groupItem.count()) === 0) {
      groupItem = page.getByText(GROUP_NAME, { exact: true }).first();
    }
    await groupItem.click({ timeout: 15000 });
    await page.waitForSelector('#main', { timeout: 30000 });
    await sleep(2000);
    console.log('Group open ho gaya:', GROUP_NAME);
  } catch (err) {
    console.error('Error:', err.message);
    await dumpDiagnostics(page);
    await context.close();
    process.exit(1);
  }

  const seen = new Map();

  const collect = async () => {
    const msgs = await page.evaluate(extractMessages);
    let added = 0;
    for (const m of msgs) {
      if (!seen.has(m.id)) {
        const { time, sender } = parsePre(m.pre);
        seen.set(m.id, { id: m.id, time, sender, text: m.text });
        added++;
        if (LIVE) console.log(`[${time}] ${sender}: ${m.text}`);
      }
    }
    return added;
  };

  const save = () => {
    fs.writeFileSync(OUT_FILE, JSON.stringify([...seen.values()], null, 2), 'utf8');
    console.log(`Saved ${seen.size} messages -> ${OUT_FILE}`);
  };

  if (!LIVE) {
    // upar scroll karke purani history load karo
    let stagnant = 0; // lagatar kitni baar koi naya message nahi aaya
    for (let i = 0; i < MAX_SCROLLS; i++) {
      const added = await collect();

      // thoda neeche, phir wapas top: isse WhatsApp purane messages load karta hai
      await page.evaluate(async () => {
        const first = document.querySelector('#main div[data-id]');
        if (!first) return;
        let el = first.parentElement;
        while (el && el.scrollHeight <= el.clientHeight + 5) el = el.parentElement;
        if (!el) return;
        el.scrollTop = 400;
        await new Promise((r) => setTimeout(r, 400));
        el.scrollTop = 0;
      });
      await sleep(3000);

      stagnant = added === 0 ? stagnant + 1 : 0;
      console.log(`Scroll ${i + 1}/${MAX_SCROLLS}, ab tak ${seen.size} messages`);
      if (stagnant >= 4) {
        console.log('Koi naya message nahi aa raha, history ka top aa gaya.');
        break;
      }
    }
    await collect();
    save();
    await context.close();
  } else {
    // live mode: har 3 sec mein naye messages check
    console.log('Live mode ON. Ctrl+C se band karein.');
    await collect();
    setInterval(async () => {
      try {
        const added = await collect();
        if (added) save();
      } catch (e) {
        console.error('poll error:', e.message);
      }
    }, 3000);
  }
})();