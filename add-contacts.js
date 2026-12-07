// add-contacts.js
// group-members.json ke numbers ko WhatsApp Web ke "New contact" form se contacts mein save karta hai
// ("Sync contact to phone" ke saath, taake phone ke contacts mein bhi aa jayein).
//
// Dhyan: yeh ek ek karke form bharta hai, isliye dheere chalta hai (har contact ke baad 8 se 13 second ka wait).
// Ek din mein 50 se 100 contacts se zyada na karein, warna WhatsApp aap ke number par pabandi laga sakta hai.
//
// Chalayein (pehle baaki Chromium windows band kar dein):
//   node add-contacts.js                      (test: sirf 5 contacts)
//   node add-contacts.js --limit=50           (50 contacts)
//   node add-contacts.js --limit=50 --delay=10 --prefix=BTK --no-sync
//
// Flags:
//   --limit=N     is run mein zyada se zyada N contacts save karo (default 5)
//   --delay=N     har contact ke baad kam az kam N second ruko (default 8)
//   --prefix=XYZ  naam ke shuru mein lagne wala prefix (default BTK)
//   --no-sync     "Sync contact to phone" on na karo
//
// Jo contacts ho chuke hain woh contacts-done.json mein likhe jate hain, agli baar dobara nahi hote.
// Sirf Pakistan (+92) ke numbers khud hote hain. Baaqi contacts-skipped.json mein likh diye jate hain.

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const IN_FILE = path.join(__dirname, 'group-members.json');
const STATE_FILE = path.join(__dirname, 'contacts-done.json');
const SKIPPED_FILE = path.join(__dirname, 'contacts-skipped.json');

const arg = (name, def) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split('=').slice(1).join('=') : def;
};
const LIMIT = parseInt(arg('limit', '5'), 10) || 5;
const DELAY = parseInt(arg('delay', '8'), 10) || 8;
const PREFIX = arg('prefix', 'BTK').trim();
const SYNC = !process.argv.includes('--no-sync');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// base delay + thora random, taake sab kuch ek jaisi raftar se na ho
const pause = () => sleep((DELAY + Math.random() * DELAY * 0.6) * 1000);

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

// Number ko Pakistan ke national format (bina 0 aur bina 92) mein badlo. Pakistani na ho to null.
function pakistanNational(raw) {
  const hadPlus = String(raw).trim().startsWith('+');
  const digits = String(raw).replace(/\D/g, '');
  if (digits.startsWith('92') && digits.length === 12) return digits.slice(2);
  if (!hadPlus && digits.startsWith('0') && digits.length === 11) return digits.slice(1);
  if (!hadPlus && digits.startsWith('3') && digits.length === 10) return digits;
  return null;
}

// ---------- WhatsApp Web ke steps ----------

async function formOpen(page) {
  return (await page.getByText('First name', { exact: true }).count()) > 0;
}

// Phone mein contacts ki setting band ho to WhatsApp Web yeh popup dikhata hai
async function contactsSettingOff(page) {
  return (await page.getByText(/Manage contacts from web/i).count()) > 0;
}

async function openNewContactForm(page) {
  // pehle koi chat ya panel khula ho to band karo
  await page.keyboard.press('Escape');
  await sleep(400);
  await page.keyboard.press('Escape');
  await sleep(600);

  // tareeqa 1: home screen ka "Add contact" button
  const tile = page.getByText('Add contact', { exact: true }).first();
  if ((await tile.count()) > 0) {
    await tile.click({ timeout: 4000 }).catch(() => {});
    await sleep(1000);
    if (await contactsSettingOff(page)) throw new Error('CONTACTS_SETTING_OFF');
  }

  // tareeqa 2: New chat -> New contact
  if (!(await formOpen(page))) {
    const newChat = page.locator('[aria-label="New chat"]').first();
    const newChat2 = page.getByRole('button', { name: /new chat/i }).first();
    const btn = (await newChat.count()) > 0 ? newChat : newChat2;
    await btn.click({ timeout: 5000 });
    await sleep(1000);
    await page.getByText('New contact', { exact: true }).first().click({ timeout: 5000 });
  }

  await page.getByText('First name', { exact: true }).first().waitFor({ state: 'visible', timeout: 8000 });
}

async function fillField(page, label, value) {
  const strategies = [
    () => page.getByLabel(label, { exact: true }).first(),
    () => page.getByPlaceholder(label, { exact: true }).first(),
    () => page.getByRole('textbox', { name: label }).first(),
  ];
  for (const s of strategies) {
    const loc = s();
    if ((await loc.count()) > 0) {
      await loc.click({ timeout: 3000 }).catch(() => {});
      await page.keyboard.type(value, { delay: 40 });
      return;
    }
  }
  // aakhri tareeqa: label ke text par click karke type karo
  await page.getByText(label, { exact: true }).first().click({ timeout: 3000 });
  await page.keyboard.type(value, { delay: 40 });
}

async function setSync(page, wanted) {
  let loc = page.getByRole('switch', { name: /sync contact/i }).first();
  if ((await loc.count()) === 0) loc = page.getByRole('checkbox', { name: /sync contact/i }).first();
  if ((await loc.count()) === 0) loc = page.getByText('Sync contact to phone', { exact: true }).first();
  if ((await loc.count()) === 0) return;

  const state = await loc.getAttribute('aria-checked').catch(() => null);
  const isOn = state === 'true';
  if (isOn !== wanted) await loc.click({ timeout: 3000 }).catch(() => {});
}

async function clickSave(page) {
  const candidates = [
    () => page.getByRole('button', { name: /^save$/i }).first(),
    () => page.getByRole('button', { name: /save/i }).first(),
    () => page.getByText(/^Save$/).first(),
    () => page.locator('[aria-label*="Save" i]').first(),
    () => page.locator('[data-icon="checkmark"], [data-icon="check"]').first(),
  ];
  for (const c of candidates) {
    const loc = c();
    if ((await loc.count()) > 0) {
      try {
        await loc.click({ timeout: 3000 });
        return true;
      } catch (_) {
        // agla candidate
      }
    }
  }
  await page.keyboard.press('Enter'); // aakhri koshish
  return false;
}

// ---------- Main ----------

(async () => {
  if (!fs.existsSync(IN_FILE)) {
    console.error('group-members.json nahi mili. Pehle node group-members.js chalayein.');
    process.exit(1);
  }

  const members = loadJson(IN_FILE, []);
  const state = loadJson(STATE_FILE, { done: [], failed: {}, notOnWhatsApp: [] });
  if (!Array.isArray(state.done)) state.done = [];
  if (!state.failed) state.failed = {};
  if (!state.labels) state.labels = {}; // jin ka naam nahi, unka serial number (number -> "1", "2", ...)
  if (!state.nextSerial) state.nextSerial = 1;
  if (!Array.isArray(state.notOnWhatsApp)) state.notOnWhatsApp = [];
  const doneSet = new Set(state.done);

  // tayyari: kaun kaun sa number kiya jaye
  const todo = [];
  const skipped = [];
  const seen = new Set();
  for (const m of members) {
    if (!m.phone) continue;
    const digits = String(m.phone).replace(/\D/g, '');
    if (!digits || seen.has(digits)) continue;
    seen.add(digits);
    if (doneSet.has(digits)) continue;

    const national = pakistanNational(m.phone);
    if (!national) {
      skipped.push({ name: m.name, phone: m.phone });
      continue;
    }
    todo.push({ name: m.name, phone: m.phone, digits, national });
  }
  fs.writeFileSync(SKIPPED_FILE, JSON.stringify(skipped, null, 2), 'utf8');

  console.log(`Total ${seen.size} numbers, ${doneSet.size} pehle ho chuke, ${skipped.length} Pakistani nahi (contacts-skipped.json mein).`);
  console.log(`Abhi baqi: ${todo.length}. Is run mein zyada se zyada ${LIMIT} contacts honge.`);
  if (todo.length === 0) {
    console.log('Kuch karne ko nahi bacha.');
    return;
  }

  const context = await chromium.launchPersistentContext('./wa-session', {
    headless: false,
    viewport: { width: 1280, height: 900 },
  });
  const page = context.pages()[0] || (await context.newPage());

  await page.goto('https://web.whatsapp.com', { waitUntil: 'domcontentloaded', timeout: 120000 });
  console.log('WhatsApp Web khul gaya. Agar QR aaye to phone se scan karein...');
  await page.waitForSelector('#pane-side span[title]', { timeout: 600000 });
  console.log('Chats load ho gaye.');
  await sleep(3000);

  const save = () => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');

  let added = 0;
  let failStreak = 0;

  for (const m of todo) {
    if (added >= LIMIT) break;

    // naam na ho to BTK 1, BTK 2... (har number ka serial save rehta hai, dobara chalane par wahi rehta hai)
    let label = m.name;
    if (!label) {
      if (!state.labels[m.digits]) state.labels[m.digits] = String(state.nextSerial++);
      label = state.labels[m.digits];
    }
    const fullName = `${PREFIX} ${label}`.trim();
    try {
      await openNewContactForm(page);
      await fillField(page, 'First name', fullName);
      await fillField(page, 'Phone', m.national);
      await setSync(page, SYNC);
      await sleep(600);

      // number WhatsApp par na ho to form kuch dikhata hai
      if ((await page.getByText(/not on WhatsApp|isn't on WhatsApp/i).count()) > 0) {
        state.notOnWhatsApp.push(m.digits);
        console.log(`[-] ${fullName}: WhatsApp par nahi hai, chor diya`);
        await page.keyboard.press('Escape');
        save();
        failStreak = 0;
        await pause();
        continue;
      }

      await clickSave(page);
      await sleep(2500);

      if (await formOpen(page)) throw new Error('Save ke baad bhi form khula hai (Save button nahi mila?)');

      state.done.push(m.digits);
      delete state.failed[m.digits];
      added++;
      failStreak = 0;
      console.log(`[${added}/${LIMIT}] Save hua: ${fullName}`);
    } catch (err) {
      if (err.message === 'CONTACTS_SETTING_OFF' || (await contactsSettingOff(page).catch(() => false))) {
        console.error('\nWhatsApp Web keh raha hai: "Manage contacts from web".');
        console.error('Phone mein WhatsApp kholein > Settings > Privacy > Contacts, wahan contacts ki setting on karein.');
        console.error('Phir yeh script dobara chalayein. (Popup mein "Learn more" par is setting ki tafseel hai.)');
        break;
      }
      failStreak++;
      state.failed[m.digits] = err.message;
      console.error(`[x] ${fullName}: ${err.message}`);
      await page.screenshot({ path: 'contact-fail.png' }).catch(() => {});
      if (failStreak >= 3) {
        console.error('\nLagatar 3 baar fail. Ruk raha hoon. contact-fail.png dekhein aur mujhe bhejein.');
        save();
        break;
      }
    }

    save();
    await pause();
  }

  save();
  await context.close();

  const remaining = todo.length - added;
  console.log(`\nKhatam. Is run mein ${added} contacts save hue. Abhi ${remaining} baqi hain (dobara chalane par wahin se shuru hoga).`);
})();