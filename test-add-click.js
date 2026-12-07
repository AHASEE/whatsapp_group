// test-add-click.js
// Sirf "Add member" ke aakhri click ka masla alag karke test karta hai.
//
// Kaise use karein:
//   1. Debug Chrome mein WhatsApp > Test Group > Group info > Add (ya Add member) dabayein.
//   2. Search mein koi number likhein aur contact chun lein (checkbox tick ho, green "Add member" button dikhe).
//      (Koi aisa contact chunein jo group mein pehle se na ho. Yeh test usay asli mein add kar dega.)
//   3. Dialog ko khula chhor kar terminal mein:  node test-add-click.js
//   4. Terminal ka poora output yahan bhej dein.
//
// Script alag alag tareeqon se click karti hai aur har baar dekhti hai ke dialog band hua ya nahi.
// Jo tareeqa kaam kar jaye, wahan ruk jati hai aur batati hai.

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  let browser;
  try {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  } catch (e) {
    console.error('Chrome se connect nahi hua. Debug Chrome (port 9222) khula hona chahiye.');
    return;
  }
  const page = browser.contexts()[0].pages().find((p) => p.url().includes('web.whatsapp.com'));
  if (!page) {
    console.error('web.whatsapp.com wala tab nahi mila.');
    await browser.close();
    return;
  }

  // Dialog khula hai ya nahi: dialog ke andar ka "Contacts" heading dikhe to khula hai
  const modalOpen = async () =>
    page.getByText('Contacts', { exact: true }).first().isVisible().catch(() => false);

  if (!(await modalOpen())) {
    console.error('Add member dialog khula nahi dikh raha. Pehle usay kholein aur contact chunein.');
    await browser.close();
    return;
  }

  // 1) Candidates ki list: jahan bhi "Add member" likha hai
  const info = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('*').forEach((el) => {
      if (el.children.length > 0) return;
      const t = (el.innerText || '').trim();
      if (!/^add member$/i.test(t)) return;
      const r = el.getBoundingClientRect();
      let p = el;
      const chain = [];
      for (let i = 0; i < 4 && p; i++, p = p.parentElement) {
        chain.push(`${p.tagName.toLowerCase()}${p.getAttribute('role') ? '[role=' + p.getAttribute('role') + ']' : ''}${p.getAttribute('aria-disabled') ? '[aria-disabled=' + p.getAttribute('aria-disabled') + ']' : ''}${p.disabled ? '[disabled]' : ''}`);
      }
      out.push({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), chain: chain.join(' < ') });
    });
    return out;
  });
  console.log('"Add member" text wale elements:');
  info.forEach((i, n) => console.log(`  #${n} (${i.x},${i.y}) ${i.w}x${i.h}  ${i.chain}`));
  console.log('');

  const attempts = [
    ['A: getByRole(button, "Add member").last()', async () => page.getByRole('button', { name: /^add member$/i }).last().click({ timeout: 5000 })],
    ['B: getByText("Add member").last()', async () => page.getByText(/^add member$/i).last().click({ timeout: 5000 })],
    ['C: asli mouse, button ke beech mein', async () => {
      const box = await page.getByText(/^add member$/i).last().boundingBox();
      if (!box) throw new Error('boundingBox nahi mila');
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await sleep(300);
      await page.mouse.down();
      await sleep(100);
      await page.mouse.up();
    }],
    ['D: JavaScript el.click() (parent button par)', async () => {
      await page.getByText(/^add member$/i).last().evaluate((el) => {
        const b = el.closest('button, [role="button"]') || el;
        b.click();
      });
    }],
    ['E: focus + Enter', async () => {
      await page.getByText(/^add member$/i).last().evaluate((el) => {
        const b = el.closest('button, [role="button"]') || el;
        b.focus();
      });
      await page.keyboard.press('Enter');
    }],
  ];

  for (const [name, fn] of attempts) {
    console.log(`Try ${name}`);
    try {
      await fn();
    } catch (e) {
      console.log(`   -> click khud fail: ${e.message.split('\n')[0]}`);
      continue;
    }
    // 15 second tak dialog band hone ka intezaar
    let closed = false;
    for (let i = 0; i < 30; i++) {
      await sleep(500);
      if (!(await modalOpen())) { closed = true; break; }
    }
    await page.screenshot({ path: path.join(__dirname, 'test-click-result.png') }).catch(() => {});
    if (closed) {
      console.log(`   -> KAAM KIYA! Dialog band ho gaya. Tareeqa: ${name}`);
      console.log('Ab test-click-result.png dekhein aur WhatsApp mein check karein ke member add hua.');
      await browser.close();
      return;
    }
    console.log('   -> dialog abhi bhi khula hai, agla tareeqa...');
  }

  console.log('\nKoi bhi tareeqa kaam nahi aaya. test-click-result.png aur upar ka output bhej dein.');
  await browser.close();
})();