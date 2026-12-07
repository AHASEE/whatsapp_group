// group-members-dom.js
// WhatsApp group ki members list ka text seedha page se (DOM se) parhta hai.
// Na screenshots, na Grok / AI, na .env ki zaroorat. Tez aur numbers bilkul sahi.
//
// Jo members aapke phone mein saved hain unka number page par likha hi nahi hota,
// isliye woh chhor diye jate hain. Sirf unsaved members (jinka number dikhta hai) save hote hain,
// naam ke hisab se A-Z sort ho kar.
// Yeh script kisi ko add nahi karti, sirf list banati hai.
//
// Chalayein (pehle baaki Chromium windows band kar dein):
//   node group-members-dom.js "Group Ka Naam"
//   node group-members-dom.js "Group Ka Naam" --max=30      (sirf 30 scroll steps, test ke liye)
//
// Output: group-members.json, group-members.csv aur dom-dump.txt (debugging ke liye)

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const GROUP_NAME = process.argv[2];
const maxArg = process.argv.find((a) => a.startsWith('--max='));
const MAX_STEPS = maxArg ? parseInt(maxArg.split('=')[1], 10) || 400 : 400;

const OUT_JSON = path.join(__dirname, 'group-members.json');
const OUT_CSV = path.join(__dirname, 'group-members.csv');
const OUT_DUMP = path.join(__dirname, 'dom-dump.txt');

if (!GROUP_NAME || GROUP_NAME.startsWith('--')) {
  console.error('Usage: node group-members-dom.js "Group Name" [--max=N]');
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Row ka text samajhna ----------

const PHONE_LINE = /^\+?\d[\d\s\-().]{7,}\d$/;

// Ek row ke text se { name, phone }. Saved contact ka phone null hota hai.
function parseRow(text) {
  const lines = text
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  if (lines[0].toLowerCase() === 'you') return null;

  let phone = null;
  let name = null;
  for (const line of lines) {
    if (!phone && PHONE_LINE.test(line)) phone = line;
    else if (!name && line.startsWith('~')) name = line.replace(/^~\s*/, '').trim() || null;
  }
  // saved contact: pehli line hi naam hai
  if (!name && !PHONE_LINE.test(lines[0]) && !lines[0].startsWith('~')) name = lines[0];

  if (!name && !phone) return null;
  return { name, phone };
}

function memberKey(m) {
  const digits = m.phone ? m.phone.replace(/\D/g, '') : '';
  return digits.length >= 8 ? `p:${digits}` : `n:${(m.name || '').toLowerCase()}`;
}

// Naam ke hisab se A-Z. Jin ka naam nahi (sirf number), woh aakhir mein number ke hisab se.
function sortByName(a, b) {
  if (a.name && b.name) return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  if (a.name) return -1;
  if (b.name) return 1;
  return (a.phone || '').localeCompare(b.phone || '');
}

function toCsv(members) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = members.map((m, i) => [i + 1, m.name, m.phone].map(esc).join(','));
  return '\uFEFF' + ['"#","Name","Phone"', ...rows].join('\r\n') + '\r\n';
}

// ---------- WhatsApp Web ----------

async function openGroup(page) {
  await page.waitForSelector('#pane-side span[title]', { timeout: 600000 });
  console.log('Chats load ho gaye.');
  await sleep(3000);

  const candidates = [
    'input[type="text"]',
    '[role="textbox"][contenteditable="true"]',
    '#side div[contenteditable="true"]',
  ];
  let focused = false;
  for (const sel of candidates) {
    const loc = page.locator(sel).first();
    try {
      if ((await loc.count()) === 0) continue;
      await loc.click({ timeout: 3000 });
      focused = true;
      break;
    } catch (_) {
      // agla selector
    }
  }
  if (!focused) {
    await page.keyboard.press('Control+Alt+/');
    await sleep(800);
  }

  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type(GROUP_NAME, { delay: 60 });
  await sleep(2500);

  let item = page.locator(`#pane-side span[title="${GROUP_NAME}"]`).first();
  if ((await item.count()) === 0) {
    item = page.locator('#pane-side').getByText(GROUP_NAME, { exact: true }).first();
  }
  await item.click({ timeout: 15000 });
  await page.waitForSelector('#main', { timeout: 30000 });
  await sleep(2000);
  console.log('Group open ho gaya:', GROUP_NAME);
}

// Group info kholne ke kai tareeqe try karta hai. true = panel khul gaya
async function openGroupInfo(page) {
  const header = page.locator('#main header').first();
  const attempts = [
    () => header.getByText(GROUP_NAME, { exact: true }).first().click({ timeout: 4000 }),
    () => header.locator('span[title]').first().click({ timeout: 4000 }),
    () => header.locator('[role="button"]').first().click({ timeout: 4000 }),
    () => header.click({ position: { x: 150, y: 30 }, timeout: 4000 }),
  ];

  for (let i = 0; i < attempts.length; i++) {
    try {
      await attempts[i]();
    } catch (_) {
      continue; // agla tareeqa
    }
    await sleep(3000);
    if (await markScrollPanel(page)) {
      console.log(`Group info khul gaya (tareeqa ${i + 1})`);
      return true;
    }
  }
  return false;
}

// "View all" / "See all" ho to members ki poori list kholo
async function expandMembers(page) {
  const viewAll = page.getByText(/^(View all|See all)/i).first();
  if ((await viewAll.count()) > 0) {
    await viewAll.click({ timeout: 3000 }).catch(() => {});
    await sleep(2000);
    await markScrollPanel(page); // nayi list ka panel dobara dhoondo
  }
}

// Diagnostics: page par kaun kaun se scroll hone wale elements hain
async function describeScrollables(page) {
  return page.evaluate(() => {
    const out = [`window width=${window.innerWidth} height=${window.innerHeight}`];
    for (const el of document.querySelectorAll('div')) {
      if (el.scrollHeight > el.clientHeight + 50 && el.clientHeight > 100) {
        const r = el.getBoundingClientRect();
        out.push(
          `left=${Math.round(r.left)} width=${Math.round(r.width)} height=${Math.round(r.height)} ` +
            `scrollH=${el.scrollHeight} overflowY=${getComputedStyle(el).overflowY}`
        );
      }
    }
    return out.slice(0, 15);
  });
}

// Woh scroll hone wala panel dhoondo jo screen par sabse upar dikh raha ho, aur usay mark karo
async function markScrollPanel(page) {
  return page.evaluate(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;

    // minLeft: panel ka left kam az kam screen ki chaudai ka itna hissa ho
    const pick = (minLeft) => {
      let best = null;
      let bestHeight = 0;
      for (const el of document.querySelectorAll('div')) {
        const r = el.getBoundingClientRect();
        if (
          el.scrollHeight <= el.clientHeight + 50 ||
          r.left <= w * minLeft ||
          r.height <= 200 ||
          !/(auto|scroll)/.test(getComputedStyle(el).overflowY) ||
          el.scrollHeight <= bestHeight
        ) {
          continue;
        }
        // sirf woh jo screen par sabse upar dikh raha ho (popup ke peeche chhupa hua nahi)
        const top = Math.max(0, r.top);
        const visibleHeight = Math.min(r.bottom, h) - top;
        const topEl = document.elementFromPoint(r.left + r.width / 2, top + visibleHeight / 2);
        if (!topEl || !el.contains(topEl)) continue;
        best = el;
        bestHeight = el.scrollHeight;
      }
      return best;
    };

    // pehle right side ka panel, nahi mila to beech wala popup
    const best = pick(0.4) || pick(0.2);
    if (!best) return false;

    document.querySelectorAll('[data-wa-scan]').forEach((e) => e.removeAttribute('data-wa-scan'));
    best.setAttribute('data-wa-scan', '1');
    best.scrollTop = 0;
    return true;
  });
}

// Mark kiye hue panel ki position (mouse wheel ke liye)
async function panelClip(page) {
  const box = await page.evaluate(() => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const el = document.querySelector('[data-wa-scan="1"]');
    if (el) {
      const r = el.getBoundingClientRect();
      if (r.height > 200) {
        const top = Math.max(0, r.top);
        return { x: r.left, y: top, width: Math.min(r.width, w - r.left), height: Math.min(r.height, h - top) };
      }
    }
    return { x: w * 0.64, y: 0, width: w * 0.36, height: h };
  });
  return {
    x: Math.floor(box.x),
    y: Math.floor(box.y),
    width: Math.floor(box.width),
    height: Math.floor(box.height),
  };
}

// Scroll ke 4 tareeqe. dir: 1 = neeche, -1 = upar
async function scrollStep(page, method, dir = 1) {
  const clip = await panelClip(page);
  const step = Math.round(clip.height * 0.85 * dir);

  if (method === 0) {
    // 1) asli mouse wheel
    await page.mouse.move(clip.x + clip.width / 2, clip.y + clip.height / 2);
    await page.mouse.wheel(0, step);
  } else if (method === 1) {
    // 2) panel par focus karke keyboard ka PageDown / PageUp
    await page.evaluate(() => {
      const el = document.querySelector('[data-wa-scan="1"]');
      if (el) {
        el.setAttribute('tabindex', '-1');
        el.focus();
      }
    });
    await page.keyboard.press(dir > 0 ? 'PageDown' : 'PageUp');
  } else if (method === 2) {
    // 3) seedha scrollTop badlo
    await page.evaluate((s) => {
      const el = document.querySelector('[data-wa-scan="1"]');
      if (el) el.scrollTop += s;
    }, step);
  } else {
    // 4) panel ki sabse neeche (ya upar) wali row ko screen mein le aao
    await page.evaluate((d) => {
      const el = document.querySelector('[data-wa-scan="1"]');
      if (!el) return;
      const rows = [...el.querySelectorAll('div[role="button"], div[tabindex], [role="listitem"]')].filter(
        (r) => r.getBoundingClientRect().height > 30
      );
      const edge = d > 0 ? rows[rows.length - 1] : rows[0];
      if (edge) edge.scrollIntoView({ block: d > 0 ? 'start' : 'end' });
    }, dir);
  }
}

// ---------- DOM se rows parhna ----------

// Is waqt screen par dikhne wali rows ka text. Virtual list hai, isliye sirf wahi rows milti hain jo abhi draw hain.
async function readRows(page, withHtml) {
  return page.evaluate((withHtml) => {
    const panel = document.querySelector('[data-wa-scan="1"]');
    if (!panel) return [];
    const pr = panel.getBoundingClientRect();
    const els = [...panel.querySelectorAll('[role="listitem"], [role="button"], div[tabindex]')];
    const out = [];
    const seenText = new Set();
    for (const el of els) {
      const r = el.getBoundingClientRect();
      if (r.height < 40 || r.height > 130) continue; // row jitni height
      if (r.bottom < pr.top || r.top > pr.bottom) continue; // panel ke bahar
      const text = (el.innerText || '').trim();
      if (!text || seenText.has(text)) continue;
      seenText.add(text);
      out.push({ text, top: Math.round(r.top), html: withHtml ? el.outerHTML.slice(0, 600) : undefined });
    }
    out.sort((a, b) => a.top - b.top);
    return out;
  }, withHtml);
}

async function scanDom(page) {
  const seen = new Map(); // key -> { name, phone }
  const dump = [];
  let lastSig = '';
  let method = 0;

  const addRows = (rows) => {
    for (const row of rows) {
      const m = parseRow(row.text);
      if (!m) continue;
      const key = memberKey(m);
      const prev = seen.get(key);
      if (!prev) {
        seen.set(key, m);
      } else {
        if (!prev.name && m.name) prev.name = m.name;
        if (!prev.phone && m.phone) prev.phone = m.phone;
      }
    }
  };

  const phoneCount = () => [...seen.values()].filter((m) => m.phone).length;

  for (let step = 0; step < MAX_STEPS; step++) {
    let rows = await readRows(page, step === 0);

    if (step === 0) {
      dump.push('=== Pehle screen ki rows (raw text) ===');
      rows.slice(0, 15).forEach((r) => dump.push(JSON.stringify(r.text)));
      dump.push('\n=== Pehli 3 rows ka HTML ===');
      rows.slice(0, 3).forEach((r) => dump.push(r.html || ''));
      dump.push('');
    }

    let sig = rows.map((r) => r.text).join('|');
    if (step > 0 && sig === lastSig) {
      await sleep(1500); // shayad WhatsApp abhi load kar raha hai
      rows = await readRows(page, false);
      sig = rows.map((r) => r.text).join('|');
    }

    addRows(rows);

    if (step > 0 && sig === lastSig) {
      // scroll nahi hua: agla tareeqa, ya list khatam
      method++;
      if (method > 3) {
        console.log('Ab koi tareeqa scroll nahi kar raha (list khatam ho gayi).');
        break;
      }
      console.log(`Scroll nahi hua, tareeqa ${method + 1} try kar raha hoon...`);
    }
    lastSig = sig;

    if (step % 10 === 0) {
      console.log(`Step ${step + 1}: ${seen.size} members dekhe, ${phoneCount()} unsaved numbers mile`);
    }

    await scrollStep(page, method, 1);
    await sleep(900);
  }

  // dump file ke liye numbers wale kuch rows
  const withPhone = [...seen.values()].filter((m) => m.phone);
  dump.push('=== Numbers wale pehle 10 members (parse hone ke baad) ===');
  withPhone.slice(0, 10).forEach((m) => dump.push(JSON.stringify(m)));
  dump.push(`\nTotal members dekhe: ${seen.size}, unsaved numbers: ${withPhone.length}`);
  fs.writeFileSync(OUT_DUMP, dump.join('\n'), 'utf8');

  return [...seen.values()];
}

// ---------- Main ----------

(async () => {
  const context = await chromium.launchPersistentContext('./wa-session', {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = context.pages()[0] || (await context.newPage());

  let everyone = [];
  try {
    await page.goto('https://web.whatsapp.com');
    console.log('WhatsApp Web khul gaya. Agar QR aaye to phone se scan karein...');

    await openGroup(page);

    const opened = await openGroupInfo(page);
    if (!opened) throw new Error('Group info ka panel nahi khula (members ki list ka scroll panel nahi mila)');
    await expandMembers(page);

    everyone = await scanDom(page);
  } catch (err) {
    console.error('Error:', err.message);
    await page.screenshot({ path: 'debug.png' }).catch(() => {});
    const info = await describeScrollables(page).catch(() => []);
    console.error('Page ke scroll hone wale elements (yeh bhi yahan paste kar dein):');
    info.forEach((line) => console.error('  ' + line));
    console.error('debug.png save ho gaya. Usme dekhein ke browser mein kya khula tha.');
    await context.close();
    process.exit(1);
  }
  await context.close();

  // jo aapke phone mein saved hain unka number nahi dikhta, unhein chor do
  const members = everyone.filter((m) => m.phone).sort(sortByName);
  const skipped = everyone.length - members.length;
  fs.writeFileSync(OUT_JSON, JSON.stringify(members, null, 2), 'utf8');
  fs.writeFileSync(OUT_CSV, toCsv(members), 'utf8');

  console.log(`\nKhatam. ${everyone.length} members dekhe, ${skipped} saved contacts chor diye.`);
  console.log(`${members.length} unsaved members naam ke hisab se sort karke save kiye:`);
  console.log(' - group-members.json');
  console.log(' - group-members.csv (Excel mein khul jayegi)');
  console.log(' - dom-dump.txt (debugging ke liye, rows ka asli text)');

  if (members.length === 0) {
    console.log('\nKoi unsaved number nahi mila. dom-dump.txt kholkar dekhein ke rows ka text kaisa aa raha hai,');
    console.log('ya us file ke pehle 15 lines yahan paste kar dein.');
  }
})();