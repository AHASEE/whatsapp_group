// make-env.js
// Aap se Grok (xAI) API key poochh kar isi folder mein .env file bana deti hai.
//
// Chalayein (D:\code\data_sc mein):
//   node make-env.js

const fs = require('fs');
const path = require('path');
const readline = require('readline');

const ENV_FILE = path.join(__dirname, '.env');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise((resolve) => rl.question(q, resolve));

(async () => {
  console.log('Is folder mein .env file banayi jayegi:', __dirname);

  const key = (await ask('\nApni xAI API key paste karein aur Enter dabayein: ')).trim().replace(/^["']|["']$/g, '');
  if (!key) {
    console.error('Key khali hai. Dobara chalayein.');
    rl.close();
    process.exit(1);
  }

  const modelInput = (await ask('Model ka naam (seedha Enter dabayein to grok-4.5): ')).trim();
  const model = modelInput || 'grok-4.5';

  if (fs.existsSync(ENV_FILE)) {
    const answer = (await ask('\n.env pehle se maujood hai. Replace karein? (y/n): ')).trim().toLowerCase();
    if (answer !== 'y') {
      console.log('Kuch nahi badla. Bye!');
      rl.close();
      return;
    }
  }

  fs.writeFileSync(ENV_FILE, `XAI_API_KEY=${key}\nXAI_MODEL=${model}\n`, 'utf8');
  console.log('\n.env file ban gayi!');
  console.log('Ab chalayein: node --env-file=.env group-members.js "Ahmed Noorani Broadcast 1 BTK"');
  rl.close();
})();