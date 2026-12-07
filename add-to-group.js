// add-to-group.js
// WhatsApp Web (Chrome) mein group-members.json ke numbers ko group mein add karta hai.
// Safety: daily limit, random delays, resume support, pehli fail par ruk jata hai.
//
// Setup:
//   npm i playwright
//   (Chrome installed hona chahiye)
//
// Chalane ka tareeqa:
//   node add-to-group.js --dry-run            -> sirf dikhata hai kis ko add karega
//   node add-to-group.js --limit 2            -> pehle sirf 2 numbers se test
//   node add-to-group.js                      -> aaj ki daily limit tak
//
// NAYA GROUP BANANA + usme add karna:
//   node add-to-group.js --create "Group ka naam" --limit 2
//   (group banta hai, "sirf admin message kare" set hota hai, baqi numbers add hote hain)
// PEHLE SE BANE GROUP MEIN ADD KARNA:
//   node add-to-group.js --group "Group ka naam" --limit 2

const { chromium, firefox } = require('playwright');
const fs = require('fs');
const path = require('path');

// ====== SETTINGS ======
const GROUP_NAME_DEFAULT = 'APNE GROUP KA NAAM';   // <-- yahan apna group ka naam likhein (ya --group "Naam" use karein)
const INPUT_FILE = path.join(__dirname, 'group-members.json');
const STATE_FILE = path.join(__dirname, 'added-to-group.json');
const PROFILE_DIR = path.join(__dirname, 'wa-profile'); // login yahan save rehta hai
const BROWSER = 'cdp';           // 'cdp' (sab se behtar), 'chrome' ya 'firefox'
const CDP_URL = 'http://127.0.0.1:9222';
const SEED_COUNT = 2;             // group banane ke liye pehle itne contacts chahiye (WhatsApp ka rule)
const DAILY_LIMIT = 30;           // roz maximum itne add
const DELAY_MIN_MS = 20000;       // do adds ke beech kam az kam 20 sec
const DELAY_MAX_MS = 45000;       // zyada se zyada 45 sec

// WhatsApp Web badalta rehta hai. Agar kuch na chale to sirf yahan theek karein.
const SELECTORS = {
  chatList: '#pane-side, [aria-label="Chat list"], [data-icon="new-chat-outline"], [data-icon="chats-filled"]',
  groupHeader: '#main header',
  addMemberText: /add member/i,
  dialogRow: '[role="dialog"] [role="listitem"], [role="dialog"] [role="button"][tabindex="0"]',
  confirmButton: /^(confirm|add|add member)$/i,
  // --- naya group banane ke selectors ---
  newChatBtn: /new chat/i,
  newGroupText: /new group/i,
  // Rows: section header ("A", "B"...) bhi role=listitem hota hai, isliye sirf asli contact rows lete hain
  pickRow: '[role="listitem"]:has([data-testid="cell-frame-container"])',
  // Group mein add karte waqt: left wali chat list (#pane-side) ke rows chhod kar
  pickRowAdd: '[role="listitem"]:has([data-testid="cell-frame-container"]):not(#pane-side *)',
  confirmCss: 'button:has-text("Add"), [role="button"]:has-text("Add member"), [aria-label="Confirm"], [data-icon="checkmark-medium"]',
  // Screenshot mein "Next" ek green button hai jis par text likha hai (arrow icon nahi)
  nextBtn: 'button:has-text("Next"), [role="button"]:has-text("Next"), [aria-label="Next"], [data-icon="arrow-forward"]',
  createBtn: 'button:has-text("Create"), [role="button"]:has-text("Create"), [aria-label="Create group"], [aria-label="Create"], [data-icon="checkmark-medium"], [data-icon="checkmark"]',
  groupNameBox: /group name|group subject|subject/i,
  permissionsText: /group permissions|group settings/i,
  sendMessagesText: /send new messages|send messages/i,
};
// ======================

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run');
const groupIdx = args.indexOf('--group');
const GROUP_NAME = groupIdx >= 0 ? args[groupIdx + 1] : GROUP_NAME_DEFAULT;
const createIdx = args.indexOf('--create');
const CREATE_NAME = createIdx >= 0 ? args[createIdx + 1] : null;
const limitIdx = args.indexOf('--limit');
const CLI_LIMIT = limitIdx >= 0 ? Number(args[limitIdx + 1]) : null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (a, b) => Math.floor(a + Math.random() * (b - a));
const today = () => new Date().toISOString().slice(0, 10);

function loadNumbers() {
  const data = JSON.parse(fs.readFileSync(INPUT_FILE, 'utf8'));
  const items = Array.isArray(data) ? data : data.members || Object.values(data);
  return items
    .map((it) => {
      if (typeof it === 'string') return { name: '', number: it.replace(/\D/g, '') };
      const raw = it.phone || it.number || it.id || it.jid || '';
      return { name: it.name || '', number: String(raw).replace(/\D/g, '') };
    })
    .filter((x) => x.number);
}

function loadState() {
  if (!fs.existsSync(STATE_FILE)) return { added: [], notFound: [], log: {} };
  return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
}
const saveState = (s) => fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));

async function shot(page, name) {
  const file = path.join(__dirname, `error-${name}-${Date.now()}.png`);
  await page.screenshot({ path: file }).catch(() => {});
  console.log('Screenshot save hua:', file);
}

// Group info panel kholta hai. Agar pehle se khula hai to dobara click nahi karta
// (khula panel header ke upar aa jata hai aur click "intercepts pointer events" se fail hota hai).
async function ensureGroupInfoOpen(page) {
  const drawer = page.locator('[data-testid="drawer-right"]');
  if (await drawer.isVisible().catch(() => false)) return;
  const header = page.locator(SELECTORS.groupHeader);
  try {
    await header.click({ timeout: 8000 });
  } catch (e) {
    await header.click({ force: true, timeout: 8000 });
  }
  await sleep(1500);
}

async function openGroupInfo(page) {
  // Search box mein group ka naam likh kar group kholte hain
  const search = page.getByRole('textbox', { name: /search/i }).first();
  await search.click();
  await search.fill(GROUP_NAME);
  await sleep(1500);
  await page.locator(`span[title="${GROUP_NAME}"]`).first().click();
  await sleep(1500);
  await ensureGroupInfoOpen(page);
}

// Return: 'added' | 'notfound'
async function addOne(page, number) {
  await ensureGroupInfoOpen(page);

  // Group info mein "Add member" (list wali row) ya upar ka chhota "Add" button
  const drawer = page.locator('[data-testid="drawer-right"]');
  let opener = drawer.getByText(SELECTORS.addMemberText).first();
  if (!(await opener.isVisible().catch(() => false))) {
    opener = drawer.getByText('Add', { exact: true }).first();
  }
  await opener.click({ timeout: 8000 });
  await sleep(1500);

  await page.keyboard.type(number, { delay: 80 });
  await sleep(2000);

  const row = page.locator(SELECTORS.pickRowAdd).first();
  if (!(await row.isVisible().catch(() => false))) {
    await page.keyboard.press('Escape');
    await sleep(800);
    return 'notfound';
  }
  await row.click();
  await sleep(1000);

  // Confirm: neeche ka green "Add member" button (role=button, naam "Add member")
  let confirm = page.getByRole('button', { name: /^add member$/i }).last();
  if (!(await confirm.isVisible().catch(() => false))) {
    confirm = await waitForTextButton(page, /^(add member|add|confirm)$/i, SELECTORS.confirmCss);
  }
  if (!confirm) throw new Error('Confirm (Add member) button nahi mila');

  // Dialog khula hai ya nahi: search box mein likha hua number dikh raha hai to khula hai
  const stillOpen = async () =>
    page.getByText(number, { exact: true }).first().isVisible().catch(() => false);

  try {
    await confirm.click({ timeout: 8000 });
  } catch (e) {
    await confirm.click({ force: true, timeout: 8000 });
  }
  await sleep(2000);
  await page.screenshot({ path: path.join(__dirname, 'debug-step-after-confirm.png') }).catch(() => {});

  // Agar dialog abhi bhi khula hai to dobara try: force click, phir Enter
  if (await stillOpen()) {
    await confirm.click({ force: true, timeout: 8000 }).catch(() => {});
    await sleep(2000);
  }
  if (await stillOpen()) {
    await page.keyboard.press('Enter');
    await sleep(2000);
  }
  if (await stillOpen()) {
    throw new Error('Add member dabane ke baad bhi dialog band nahi hua. debug-step-after-confirm.png bhejein.');
  }

  // Agar alag "Add member?" ka confirm popup aaye to usme bhi confirm
  const popupBtn = page.locator('[role="alertdialog"], [role="dialog"]').getByText(/^(add member|add|confirm)$/i).last();
  if (await popupBtn.isVisible().catch(() => false)) {
    await popupBtn.click({ timeout: 8000 });
  }
  await sleep(2000);
  return 'added';
}

// Debug: screen par jitne buttons/icons hain unki list file mein save karta hai (selectors theek karne ke liye)
async function dumpClickables(page, label) {
  const info = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('button, [role="button"], [data-icon], [aria-label]').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      out.push({
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || '',
        ariaLabel: el.getAttribute('aria-label') || '',
        dataIcon: el.getAttribute('data-icon') || (el.querySelector('[data-icon]') || {}).getAttribute?.('data-icon') || '',
        text: (el.innerText || '').trim().slice(0, 40),
        x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
      });
    });
    // Chhote text wale elements bhi (jaise plain div par likha "Next"), jinka button role nahi hota
    let n = 0;
    document.querySelectorAll('span, div, p').forEach((el) => {
      if (n >= 150 || el.children.length > 0) return;
      const t = (el.innerText || '').trim();
      if (!t || t.length > 25) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      n++;
      out.push({ tag: el.tagName.toLowerCase(), kind: 'text-leaf', text: t, x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
    });
    return out;
  });
  const file = path.join(__dirname, `debug-${label}.json`);
  fs.writeFileSync(file, JSON.stringify(info, null, 2));
  await page.screenshot({ path: path.join(__dirname, `debug-${label}.png`) }).catch(() => {});
  console.log(`Debug save hua: debug-${label}.json aur debug-${label}.png`);
}

// Text se button dhoondta hai (exact match, sab se andar wala element). 10 second tak koshish.
async function waitForTextButton(page, text, cssFallback) {
  for (let i = 0; i < 20; i++) {
    const byText = (text instanceof RegExp ? page.getByText(text) : page.getByText(text, { exact: true })).last();
    if (await byText.isVisible().catch(() => false)) return byText;
    const byCss = page.locator(cssFallback).first();
    if (await byCss.isVisible().catch(() => false)) return byCss;
    await sleep(500);
  }
  return null;
}

async function createGroup(page, name, seedNumbers) {
  await page.getByRole('button', { name: SELECTORS.newChatBtn }).first().click();
  await sleep(1200);
  await page.getByText(SELECTORS.newGroupText).first().click();
  await sleep(1200);
  for (const n of seedNumbers) {
    await page.keyboard.type(n, { delay: 80 });
    await sleep(2000);
    await page.locator(SELECTORS.pickRow).first().click();
    await sleep(1000);
    // Search text sirf tab saaf karein jab bacha ho. Khali box par Backspace dabane se
    // WhatsApp pichla select kiya hua contact hata deta hai (isi se Next button gayab ho jata tha).
    const leftover = await page
      .evaluate(() => (document.activeElement && (document.activeElement.innerText || document.activeElement.value)) || '')
      .catch(() => '');
    if (leftover && leftover.trim()) {
      await page.keyboard.press('Control+A');
      await page.keyboard.press('Backspace');
      await sleep(500);
    }
  }
  await page.screenshot({ path: path.join(__dirname, 'debug-step-picked.png') }).catch(() => {});
  const next = await waitForTextButton(page, 'Next', SELECTORS.nextBtn);
  if (!next) {
    await dumpClickables(page, 'next-button');
    throw new Error('Next button nahi mila (shayad contact select nahi hua). debug-next-button.json/png bhejein.');
  }
  try {
    await next.click({ timeout: 5000 });
  } catch (e) {
    console.log('Normal click fail hua, force click try kar raha hoon...');
    await next.click({ force: true, timeout: 5000 });
  }
  await sleep(1200);
  await page.screenshot({ path: path.join(__dirname, 'debug-step-after-next.png') }).catch(() => {});
  const nameBox = page.getByRole('textbox', { name: SELECTORS.groupNameBox }).first();
  if (await nameBox.isVisible().catch(() => false)) await nameBox.click();
  await page.keyboard.type(name, { delay: 60 });
  await sleep(800);
  const create = await waitForTextButton(page, 'Create', SELECTORS.createBtn);
  if (!create) {
    await dumpClickables(page, 'create-button');
    throw new Error('Create button nahi mila. debug-create-button.json/png bhejein.');
  }
  try {
    await create.click({ timeout: 5000 });
  } catch (e) {
    await create.click({ force: true, timeout: 5000 });
  }
  await sleep(3000);
}

// "Sirf admin message kare" set karna. Fail ho to sirf warning, script chalti rehti hai.
async function setAdminOnly(page) {
  try {
    await ensureGroupInfoOpen(page);
    await page.getByText(SELECTORS.permissionsText).first().click();
    await sleep(1200);
    const toggle = page.getByRole('switch', { name: SELECTORS.sendMessagesText }).first()
      .or(page.getByRole('checkbox', { name: SELECTORS.sendMessagesText }).first());
    const on = await toggle.isChecked().catch(() => null);
    if (on === true) {
      await toggle.click();
      console.log('Admin-only set ho gaya (members message nahi kar sakte).');
    } else if (on === false) {
      console.log('Admin-only pehle se set hai.');
    } else {
      throw new Error('toggle nahi mila');
    }
    await sleep(1000);
  } catch (e) {
    console.log('Admin-only automatically set nahi hua. Khud kar lein: Group info > Group permissions > "Send new messages" band karein.');
  }
}

(async () => {
  const all = loadNumbers();
  const state = loadState();
  const done = new Set([...state.added, ...state.notFound]);
  const pending = all.filter((x) => !done.has(x.number));

  const doneToday = state.log[today()] || 0;
  let allowed = Math.max(0, DAILY_LIMIT - doneToday);
  if (CLI_LIMIT) allowed = Math.min(allowed, CLI_LIMIT);
  let batch = pending.slice(0, allowed);

  console.log(`Total: ${all.length}, pehle se ho chuke: ${done.size}, baqi: ${pending.length}`);
  console.log(`Aaj ki limit mein se ${doneToday} ho chuke. Is run mein: ${batch.length}`);

  if (DRY_RUN) {
    batch.forEach((x) => console.log(' ', x.name, '+' + x.number));
    console.log('--dry-run: kuch add nahi kiya.');
    return;
  }
  if (!CREATE_NAME && GROUP_NAME === 'APNE GROUP KA NAAM') {
    console.error('Group ka naam abhi set nahi hai. File mein GROUP_NAME_DEFAULT likhein ya chalayein:');
    console.error('  node add-to-group.js --group "Apne group ka naam" --limit 2');
    console.error('Ya naya group banane ke liye:  node add-to-group.js --create "Naya naam" --limit 2');
    return;
  }
  if (!batch.length) {
    console.log('Aaj ke liye kuch nahi bacha. Kal dobara chalayein.');
    return;
  }

  const launchOpts = { headless: false, viewport: { width: 1280, height: 850 } };
  let browser = null;
  let context;
  if (BROWSER === 'cdp') {
    // Pehle se khule hue Chrome se judta hai (start-chrome.bat se khola hua)
    try {
      browser = await chromium.connectOverCDP(CDP_URL);
    } catch (e) {
      console.error('Chrome se connect nahi hua. Pehle start-chrome.bat chalayein aur Chrome khula rakhein.');
      console.error(e.message.split('\n')[0]);
      return;
    }
    context = browser.contexts()[0];
  } else if (BROWSER === 'firefox') {
    context = await firefox.launchPersistentContext(PROFILE_DIR, launchOpts);
  } else {
    context = await chromium.launchPersistentContext(PROFILE_DIR, { ...launchOpts, channel: 'chrome' });
  }
  const closeAll = async () => {
    if (browser) await browser.close(); // CDP mein sirf connection tootta hai, Chrome khula rehta hai
    else await context.close();
  };
  const page =
    context.pages().find((p) => p.url().includes('web.whatsapp.com')) ||
    context.pages()[0] ||
    (await context.newPage());
  // WhatsApp Web ka "load" event aksar der se aata hai, isliye domcontentloaded par chalte hain
  for (let attempt = 1; attempt <= 3 && !page.url().includes('web.whatsapp.com'); attempt++) {
    try {
      await page.goto('https://web.whatsapp.com', { waitUntil: 'domcontentloaded', timeout: 120000 });
      break;
    } catch (e) {
      console.log(`Page khulne mein masla (koshish ${attempt}/3): ${e.message.split('\n')[0]}`);
      if (attempt === 3) {
        await shot(page, 'goto');
        console.error('web.whatsapp.com nahi khul raha. Chrome mein khud kholkar check karein (internet/VPN/DNS).');
        await closeAll();
        return;
      }
    }
  }

  console.log('WhatsApp Web khul gaya. Pehli baar QR code scan karein (phone > Linked devices).');
  try {
    await page.waitForSelector(SELECTORS.chatList, { timeout: 300000 });
  } catch (e) {
    await shot(page, 'login-wait');
    const body = (await page.locator('body').innerText().catch(() => '')).slice(0, 400);
    console.error('Chat list nahi dikhi (5 minute). Screen par yeh likha tha:');
    console.error(body || '(kuch nahi)');
    console.error('error-login-wait-....png screenshot dekhein: QR tha? "browser not supported" tha? ya chats khuli hui thi?');
    await closeAll();
    return;
  }
  console.log('Login ho gaya.');

  if (CREATE_NAME) {
    const seeds = batch.slice(0, SEED_COUNT);
    if (seeds.length < 1) {
      console.error('Group banane ke liye kam az kam 1 number chahiye.');
      await closeAll();
      return;
    }
    try {
      console.log(`Naya group ban raha hai: "${CREATE_NAME}" (shuruaati ${seeds.length} contacts ke saath)...`);
      await createGroup(page, CREATE_NAME, seeds.map((x) => x.number));
    } catch (e) {
      await shot(page, 'create-group');
      console.error('Group banane mein fail:', e.message.split('\n')[0]);
      console.error('Screenshot dekhein. Group aadha ban gaya ho to usay WhatsApp mein check/delete kar lein, phir dobara chalayein.');
      await closeAll();
      return;
    }
    for (const x of seeds) {
      state.added.push(x.number);
      state.log[today()] = (state.log[today()] || 0) + 1;
    }
    saveState(state);
    console.log('Group ban gaya.');
    await setAdminOnly(page);
    batch = batch.slice(seeds.length);
    if (!batch.length) {
      console.log('Is run mein aur add karne ke liye numbers nahi bache (limit). Baqi kal ya agle run mein:');
      console.log(`  node add-to-group.js --group "${CREATE_NAME}"`);
      await closeAll();
      return;
    }
  } else {
    try {
      await openGroupInfo(page);
    } catch (e) {
      await shot(page, 'open-group');
      console.error('Group nahi khula. GROUP_NAME check karein.', e.message);
      await closeAll();
      return;
    }
  }

  for (const [i, item] of batch.entries()) {
    try {
      const result = await addOne(page, item.number);
      if (result === 'added') {
        state.added.push(item.number);
        state.log[today()] = (state.log[today()] || 0) + 1;
        console.log(`[${i + 1}/${batch.length}] add hua: ${item.name} +${item.number}`);
      } else {
        state.notFound.push(item.number);
        console.log(`[${i + 1}/${batch.length}] nahi mila (WhatsApp par nahi / sync nahi): +${item.number}`);
      }
      saveState(state);
    } catch (e) {
      await shot(page, item.number);
      await dumpClickables(page, 'add-member').catch(() => {});
      console.error(`Fail hua +${item.number}: ${e.message.split('\n')[0]}`);
      console.error('Ruk gaya. Screenshot dekh kar SELECTORS theek karein.');
      break;
    }
    if (i < batch.length - 1) {
      const wait = rand(DELAY_MIN_MS, DELAY_MAX_MS);
      console.log(`  ${Math.round(wait / 1000)} second intezaar...`);
      await sleep(wait);
    }
  }

  await closeAll();
  console.log('Khatam. Progress added-to-group.json mein save hai, kal dobara chalayein.');
})();