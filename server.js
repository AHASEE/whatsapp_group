// server.js
// messages.json (scraper ki file) ko padh kar plot listings banata hai aur /api/listings par deta hai.
//
// Setup (data_sc folder mein, jahan messages.json hai):
//   npm i express
//   node server.js
//
// Optional: dealers.json bana kar dealer ke naam ko number se jod sakte hain:
//   { "Adnan": "923001234567", "Aniq": "923009876543" }

const express = require('express');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 5000;
const MESSAGES_FILE = path.join(__dirname, 'messages.json');
const DEALERS_FILE = path.join(__dirname, 'dealers.json');

const app = express();

// ---------- Helpers ----------

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

// "10:30 am, 15/11/2026" -> ISO date (DD/MM/YYYY maana gaya hai)
function parseTime(str) {
  const m = (str || '').match(/(\d{1,2}):(\d{2})\s*(am|pm)?\s*,?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
  if (!m) return null;
  let hour = parseInt(m[1], 10);
  const minute = parseInt(m[2], 10);
  const ampm = (m[3] || '').toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  const date = new Date(parseInt(m[6], 10), parseInt(m[5], 10) - 1, parseInt(m[4], 10), hour, minute);
  return isNaN(date.getTime()) ? null : date.toISOString();
}

// Sender ke naam se dealer ka number nikalo
function dealerPhone(sender, dealers) {
  if (dealers[sender]) return String(dealers[sender]).replace(/\D/g, '');
  const digits = (sender || '').replace(/\D/g, '');
  if (digits.length < 10) return '';
  if (digits.length === 11 && digits.startsWith('0')) return '92' + digits.slice(1);
  return digits;
}

const BULLET = /^[•\-\*·▪●◦]+\s*/;
const SIZE_RE = /(\d{2,4})\s*(?:gz|gaz|gaj|sq\.?\s*yds?|yards?)/i;
const PLOT_WORD_RE = /plot\s*(?:no\.?|#)?\s*(\d+[a-z]?)/i;

// Ek line se ek listing banane ki koshish
function parseLine(clean) {
  let rest = clean;

  // size
  let sizeGaz = null;
  const sizeMatch = rest.match(SIZE_RE);
  if (sizeMatch) {
    sizeGaz = parseInt(sizeMatch[1], 10);
    rest = rest.replace(SIZE_RE, ' ');
  }

  // type
  let type = 'normal';
  if (/semi[\s-]*corner/i.test(rest)) type = 'semi-corner';
  else if (/corner/i.test(rest)) type = 'corner';
  rest = rest.replace(/semi[\s-]*corner/gi, ' ').replace(/corner/gi, ' ');

  // plot number
  let plot = '';
  const plotMatch = rest.match(PLOT_WORD_RE);
  if (plotMatch) {
    plot = plotMatch[1];
    rest = rest.replace(PLOT_WORD_RE, ' ');
  } else {
    const numMatch = rest.match(/\b(\d+[a-z]?)\b/i);
    if (numMatch) {
      plot = numMatch[1];
      rest = rest.replace(numMatch[0], ' ');
    }
  }
  if (!plot) return null;

  // jo bacha woh street hai
  const street = rest
    .replace(/[()\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,\-:]+|[\s,\-:]+$/g, '')
    .trim();

  return { plot, street, sizeGaz, type };
}

// Ek message se kayi listings (area heading + bullet lines)
function parseMessage(msg, dealers) {
  const lines = (msg.text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const postedAt = parseTime(msg.time) || new Date().toISOString();
  const phone = dealerPhone(msg.sender, dealers);
  const results = [];
  let area = 'Unknown area';

  lines.forEach((line, idx) => {
    const isBullet = BULLET.test(line);
    const clean = line.replace(BULLET, '').trim();
    const hasDigit = /\d/.test(clean);
    const looksLikeListing = hasDigit && (isBullet || /plot|corner|gz|gaz|gaj/i.test(clean));

    if (looksLikeListing) {
      const parsed = parseLine(clean);
      if (parsed) {
        results.push({
          id: `${msg.id}-${idx}`,
          area,
          street: parsed.street,
          plot: parsed.plot,
          sizeGaz: parsed.sizeGaz,
          type: parsed.type,
          dealer: msg.sender || 'Dealer',
          dealerPhone: phone,
          postedAt,
        });
      }
    } else if (!hasDigit && clean.split(/\s+/).length <= 4) {
      area = clean.replace(/[:\-]+$/, '').trim() || area; // chhoti line = area ka naam
    }
  });

  return results;
}

function buildListings() {
  const messages = loadJson(MESSAGES_FILE, []);
  const dealers = loadJson(DEALERS_FILE, {});

  const all = messages.flatMap((m) => parseMessage(m, dealers));

  // duplicate hatao: same plot dobara aaye to naya wala rakho
  const map = new Map();
  for (const l of all) {
    const key = [l.area, l.plot, l.street, l.sizeGaz].join('|').toLowerCase();
    const prev = map.get(key);
    if (!prev || new Date(l.postedAt) > new Date(prev.postedAt)) map.set(key, l);
  }
  return [...map.values()];
}

// ---------- Routes ----------

app.get('/api/listings', (req, res) => {
  try {
    res.json(buildListings());
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.listen(PORT, () => {
  console.log(`API chal raha hai: http://localhost:${PORT}/api/listings`);
});