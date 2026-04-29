const express    = require('express');
const cors       = require('cors');
const nodemailer = require('nodemailer');

const app = express();
app.use(cors());
app.use(express.json());

// ── Health check ──────────────────────────────────────────────────────────────
app.get('/health', (_req, res) => res.json({ ok: true, ts: Date.now() }));

// ── Send email ────────────────────────────────────────────────────────────────
app.post('/send', async (req, res) => {
  const { host, port, username, password, from, to, subject, body } = req.body;

  if (!username || !password || !to) {
    return res.status(400).json({ ok: false, error: 'Missing required fields.' });
  }

  // port may arrive as a string from JSON — coerce to Number
  const smtpPort = Number(port) || 465;
  const secure   = smtpPort === 465;   // true for SSL/465, false for STARTTLS/587

  try {
    const transporter = nodemailer.createTransport({
      host:   host || 'smtp.gmail.com',
      port:   smtpPort,
      secure,
      auth: {
        user: username,
        pass: password
      }
    });

    const info = await transporter.sendMail({
      from:    from || username,
      to,
      subject: subject || '(no subject)',
      html:    body   || ''
    });

    console.log(`[✓] Sent → ${to}  msgId: ${info.messageId}`);
    res.json({ ok: true, messageId: info.messageId });

  } catch (error) {
    console.error(`[✗] Mail Error → ${to}:`, error.message);
    res.status(500).json({ ok: false, error: error.message });
  }
});

// ── Start server ──────────────────────────────────────────────────────────────
const PORT = 3000;
const server = app.listen(PORT, () => {
  console.log('=========================================');
  console.log(`📧 Mail Proxy Server is running on port ${PORT}`);
  console.log('Ready to relay emails from the extension!');
  console.log('=========================================');
});

server.on('error', err => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n❌  Port ${PORT} is already in use.`);
    console.error(`    Kill the existing process first, then restart.\n`);
    process.exit(1);
  } else {
    throw err;
  }
});
