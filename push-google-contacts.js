// push-google-contacts.js
// group-members.json ke numbers ko Google Contacts mein (People API se) daalta hai.
//  - Har contact ka naam "BTK Naam" (ya naam na ho to "BTK 1", "BTK 2"...) aur label "BTK".
//  - Jo number Google Contacts mein pehle se hai usay dobara nahi daalta (duplicate check).
//  - Jo contacts ho chuke hain woh google-contacts-done.json mein likhe jate hain, dobara nahi hote.
//
// Setup (ek baar):
//   1) npm i googleapis
//   2) Google Cloud se OAuth "Desktop app" ki credentials file download karke
//      isi folder mein google-credentials.json naam se rakhein (steps mere jawab mein hain)
//
// Chalayein:
//   node push-google-contacts.js --dry-run         (kuch likhe baghair sirf dikhao ke kya hoga)
//   node push-google-contacts.js                   (test: sirf 20 contacts)
//   node push-google-contacts.js --limit=300       (is run mein 300 contacts tak)
//
// Flags:
//   --limit=N     is run mein zyada se zyada N contacts (default 20)
//   --prefix=XYZ  naam ka prefix aur label (default BTK)
//   --batch=N     ek request mein kitne contacts (default 100, zyada se zyada 200)
//   --dry-run     sirf dikhao, kuch save na karo

const fs = require('fs');
const path = require('path');
const http = require('http');
const { exec } = require('child_process');
const { google } = require('googleapis');

const CREDENTIALS_FILE = path.join(__dirname, 'google-credentials.json');
const TOKEN_FILE = path.join(__dirname, 'google-token.json');
const IN_FILE = path.join(__dirname, 'group-members.json');
const STATE_FILE = path.join(__dirname, 'google-contacts-done.json');

const SCOPES = ['https://www.googleapis.com/auth/contacts'];
const PORT = 3000;
const REDIRECT_URI = `http://localhost:${PORT}`;

const arg = (name, def) => {
  const a = process.argv.find((x) => x.startsWith(`--${name}=`));
  return a ? a.split('=').slice(1).join('=') : def;
};
const LIMIT = 1000;
const PREFIX = arg('prefix', 'BTK').trim();
const BATCH = Math.min(parseInt(arg('batch', '100'), 10) || 100, 200);
const DRY_RUN = process.argv.includes('--dry-run');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

// "+92 300 1234567", "0300-1234567", "923001234567" -> { phone: "+923001234567", digits: "923001234567" }
function normalizePhone(raw) {
  const hadPlus = String(raw).trim().startsWith('+');
  let digits = String(raw).replace(/\D/g, '');
  if (digits.length < 8) return null;
  if (!hadPlus && digits.startsWith('0') && digits.length === 11) digits = '92' + digits.slice(1); // Pakistan
  return { phone: '+' + digits, digits };
}

// Google Contacts ke kisi bhi format ke number ko digits mein badlo (0300... ko 92300... banao)
function toDigits(value) {
  let d = String(value || '').replace(/\D/g, '');
  if (d.startsWith('0') && d.length === 11) d = '92' + d.slice(1);
  return d;
}

// ---------- Google login (OAuth) ----------

function openBrowser(url) {
  const cmd =
    process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

function waitForCode() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, REDIRECT_URI);
      const code = url.searchParams.get('code');
      const error = url.searchParams.get('error');
      if (!code && !error) {
        res.writeHead(404);
        res.end();
        return; // favicon wagaira
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(code ? 'Login ho gaya. Ab aap yeh tab band kar sakte hain.' : `Login nahi hua: ${error}`);
      server.close();
      if (code) resolve(code);
      else reject(new Error(`Google login fail: ${error}`));
    });
    server.listen(PORT);
  });
}

async function getAuthClient() {
  if (!fs.existsSync(CREDENTIALS_FILE)) {
    console.error('google-credentials.json nahi mili. Google Cloud se OAuth "Desktop app" credentials download karke isi folder mein rakhein.');
    process.exit(1);
  }
  const creds = loadJson(CREDENTIALS_FILE, {});
  const c = creds.installed || creds.web;
  if (!c) {
    console.error('google-credentials.json ka format samajh nahi aaya. "Desktop app" type ki credentials chahiye.');
    process.exit(1);
  }

  const client = new google.auth.OAuth2(c.client_id, c.client_secret, REDIRECT_URI);

  // naye tokens milen (refresh hone par) to save kar do
  client.on('tokens', (t) => {
    const old = loadJson(TOKEN_FILE, {});
    fs.writeFileSync(TOKEN_FILE, JSON.stringify({ ...old, ...t }, null, 2), 'utf8');
  });

  if (fs.existsSync(TOKEN_FILE)) {
    client.setCredentials(loadJson(TOKEN_FILE, {}));
    return client;
  }

  const authUrl = client.generateAuthUrl({ access_type: 'offline', scope: SCOPES, prompt: 'consent' });
  console.log('Browser mein Google login ka page khul raha hai. Na khule to yeh link kholein:\n');
  console.log(authUrl + '\n');
  const codePromise = waitForCode();
  openBrowser(authUrl);
  const code = await codePromise;

  const { tokens } = await client.getToken(code);
  client.setCredentials(tokens);
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(tokens, null, 2), 'utf8');
  console.log('Login ho gaya, google-token.json save ho gayi.\n');
  return client;
}

// ---------- People API ----------

async function getOrCreateGroup(people, name) {
  let pageToken;
  do {
    const res = await people.contactGroups.list({ pageSize: 200, pageToken });
    for (const g of res.data.contactGroups || []) {
      if (g.name === name && g.groupType === 'USER_CONTACT_GROUP') return g.resourceName;
    }
    pageToken = res.data.nextPageToken;
  } while (pageToken);

  const created = await people.contactGroups.create({ requestBody: { contactGroup: { name } } });
  console.log(`Label "${name}" bana diya.`);
  return created.data.resourceName;
}

// Google Contacts mein pehle se jo numbers hain unki list
async function loadExistingPhones(people) {
  const set = new Set();
  let pageToken;
  do {
    const res = await people.people.connections.list({
      resourceName: 'people/me',
      personFields: 'phoneNumbers',
      pageSize: 1000,
      pageToken,
    });
    for (const p of res.data.connections || []) {
      for (const ph of p.phoneNumbers || []) {
        const d = toDigits(ph.canonicalForm || ph.value);
        if (d) set.add(d);
      }
    }
    pageToken = res.data.nextPageToken;
  } while (pageToken);
  return set;
}

async function createBatch(people, items, groupResourceName) {
  const contacts = items.map((c) => ({
    contactPerson: {
      names: [{ givenName: c.label }],
      phoneNumbers: [{ value: c.phone, type: 'mobile' }],
      memberships: [{ contactGroupMembership: { contactGroupResourceName: groupResourceName } }],
    },
  }));

  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await people.people.batchCreateContacts({ requestBody: { contacts, readMask: 'names' } });
      return;
    } catch (err) {
      const status = err.code || err.response?.status;
      const retryable = status === 429 || (status >= 500 && status < 600);
      if (retryable && attempt < 3) {
        console.log(`Google ne ruk jaane ko kaha (${status}), ${attempt * 10} second baad dobara...`);
        await sleep(attempt * 10000);
        continue;
      }
      throw err;
    }
  }
}

// ---------- Main ----------

(async () => {
  if (!fs.existsSync(IN_FILE)) {
    console.error('group-members.json nahi mili. Pehle node group-members.js chalayein.');
    process.exit(1);
  }

  const members = loadJson(IN_FILE, []);
  const state = loadJson(STATE_FILE, { done: [], labels: {}, nextSerial: 1 });
  if (!Array.isArray(state.done)) state.done = [];
  if (!state.labels) state.labels = {};
  if (!state.nextSerial) state.nextSerial = 1;
  const doneSet = new Set(state.done);

  const auth = await getAuthClient();
  const people = google.people({ version: 'v1', auth });

  console.log('Google Contacts mein pehle se maujood numbers dekh raha hoon...');
  const existing = await loadExistingPhones(people);
  console.log(`Pehle se ${existing.size} numbers hain.`);

  // kaun kaun se contacts daalne hain
  const todo = [];
  const seen = new Set();
  let alreadyThere = 0;
  for (const m of members) {
    if (!m.phone) continue;
    const n = normalizePhone(m.phone);
    if (!n || seen.has(n.digits)) continue;
    seen.add(n.digits);

    if (doneSet.has(n.digits) || existing.has(n.digits)) {
      alreadyThere++;
      continue;
    }

    // naam na ho to BTK 1, BTK 2... (serial save rehta hai taake dobara chalane par wahi rahe)
    let name = m.name;
    if (!name) {
      if (!state.labels[n.digits]) state.labels[n.digits] = String(state.nextSerial++);
      name = state.labels[n.digits];
    }
    todo.push({ digits: n.digits, phone: n.phone, label: `${PREFIX} ${name}`.trim() });
  }

  console.log(`group-members.json mein ${seen.size} numbers, ${alreadyThere} pehle se Google Contacts mein, ${todo.length} naye.`);

  const batchAll = todo.slice(0, LIMIT);
  console.log(`Is run mein ${batchAll.length} contacts daale jayenge (limit ${LIMIT}).`);

  if (DRY_RUN) {
    console.log('\n--dry-run: kuch save nahi kiya. Pehle 10 contacts jo daale jate:');
    batchAll.slice(0, 10).forEach((c) => console.log(`  ${c.label}  ${c.phone}`));
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8'); // serial labels save
    return;
  }
  if (batchAll.length === 0) {
    console.log('Kuch daalne ko nahi bacha.');
    return;
  }

  const groupResourceName = await getOrCreateGroup(people, PREFIX);

  let added = 0;
  for (let i = 0; i < batchAll.length; i += BATCH) {
    const chunk = batchAll.slice(i, i + BATCH);
    try {
      await createBatch(people, chunk, groupResourceName);
    } catch (err) {
      const msg = err.response?.data?.error?.message || err.message;
      console.error(`\nFail: ${msg}`);
      console.error('Agar yeh rozana limit (quota) ka masla hai to kal dobara chalayein, jahan se ruka tha wahin se shuru hoga.');
      break;
    }
    chunk.forEach((c) => state.done.push(c.digits));
    added += chunk.length;
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
    console.log(`${added}/${batchAll.length} contacts Google mein save ho gaye`);
    await sleep(3000); // requests ek ke baad ek, thora ruk kar
  }

  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
  const remaining = todo.length - added;
  console.log(`\nKhatam. ${added} contacts save hue, ${remaining} abhi baqi hain.`);
  console.log(`contacts.google.com mein label "${PREFIX}" mein dekh sakte hain. Phone mein sync hone mein kuch minute lag sakte hain.`);
})();