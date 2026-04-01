'use strict';

/**
 * freelance-shield: Freelancer client hub combining contracts, project approvals,
 * and automated payment reminders — stop chasing clients.
 */

require('dotenv').config();
const express = require('express');
const Database = require('better-sqlite3');
const Anthropic = require('@anthropic-ai/sdk');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const cron = require('node-cron');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || 'freelance_shield.db';
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

// --- Database ---
const db = new Database(DB_PATH);

db.exec(`
  CREATE TABLE IF NOT EXISTS clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    company TEXT,
    email TEXT NOT NULL UNIQUE,
    phone TEXT,
    billing_address TEXT,
    notes TEXT,
    total_billed REAL DEFAULT 0,
    total_paid REAL DEFAULT 0,
    status TEXT DEFAULT 'active',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    rate_type TEXT DEFAULT 'fixed',
    rate_amount REAL NOT NULL,
    currency TEXT DEFAULT 'USD',
    start_date TEXT,
    end_date TEXT,
    status TEXT DEFAULT 'proposal',
    contract_signed INTEGER DEFAULT 0,
    contract_token TEXT UNIQUE,
    contract_signed_at DATETIME,
    client_ip TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(client_id) REFERENCES clients(id)
  );

  CREATE TABLE IF NOT EXISTS deliverables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    due_date TEXT,
    status TEXT DEFAULT 'pending',
    approval_token TEXT UNIQUE,
    approved_at DATETIME,
    revision_notes TEXT,
    file_url TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(project_id) REFERENCES projects(id)
  );

  CREATE TABLE IF NOT EXISTS invoices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL,
    project_id INTEGER,
    invoice_number TEXT UNIQUE NOT NULL,
    amount REAL NOT NULL,
    tax_rate REAL DEFAULT 0,
    tax_amount REAL DEFAULT 0,
    total_amount REAL NOT NULL,
    issue_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    status TEXT DEFAULT 'draft',
    paid_date TEXT,
    payment_method TEXT,
    notes TEXT,
    reminder_count INTEGER DEFAULT 0,
    last_reminder_at DATETIME,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY(client_id) REFERENCES clients(id),
    FOREIGN KEY(project_id) REFERENCES projects(id)
  );

  CREATE TABLE IF NOT EXISTS payment_reminders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id INTEGER NOT NULL,
    sent_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    email_to TEXT,
    subject TEXT,
    body TEXT,
    FOREIGN KEY(invoice_id) REFERENCES invoices(id)
  );
`);

// --- AI & Email ---
const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null;

function createTransporter() {
  if (!process.env.SMTP_USER) return null;
  return nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp.gmail.com',
    port: Number(process.env.SMTP_PORT || 587),
    secure: false,
    auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
  });
}

async function sendEmail(to, subject, html) {
  const transporter = createTransporter();
  if (!transporter) {
    console.log(`[EMAIL MOCK] To: ${to}\nSubject: ${subject}\n${html.slice(0, 200)}...`);
    return;
  }
  await transporter.sendMail({ from: process.env.SMTP_USER, to, subject, html });
}

async function generateReminderEmail(invoice, client, projectTitle, attemptNumber) {
  const tones = { 1: 'friendly', 2: 'firm', 3: 'urgent' };
  const tone = tones[Math.min(attemptNumber, 3)] || 'urgent';
  const daysOverdue = Math.floor((Date.now() - new Date(invoice.due_date).getTime()) / 86400000);

  if (!anthropic) {
    return {
      subject: `Payment Reminder: Invoice #${invoice.invoice_number} - ${attemptNumber > 1 ? `${attemptNumber}nd Notice` : ''}`,
      body: `<p>Hi ${client.name},</p><p>This is a reminder that Invoice #${invoice.invoice_number} for $${invoice.total_amount} was due on ${invoice.due_date}${daysOverdue > 0 ? ` (${daysOverdue} days ago)` : ''}.</p><p>Please process payment at your earliest convenience.</p><p>Thank you.</p>`
    };
  }

  const prompt = `You are a professional freelancer sending a payment reminder email.

Invoice #${invoice.invoice_number}
Amount Due: $${invoice.total_amount}
Due Date: ${invoice.due_date}
Days Overdue: ${daysOverdue}
Client: ${client.name}${client.company ? ` at ${client.company}` : ''}
Project: ${projectTitle || 'Project services'}
Reminder Number: ${attemptNumber} of 3

Write a ${tone} payment reminder email. Guidelines:
- Friendly first reminder: polite, assume it was an oversight
- Firm second reminder: professional, clear deadline
- Urgent third reminder: serious tone, mention next steps
- Keep it concise (3-4 short paragraphs)
- Include the invoice number and amount prominently
- End with a clear call-to-action

Return JSON: {"subject": "...", "body": "..."}
The body should be HTML.`;

  const msg = await anthropic.messages.create({
    model: 'claude-haiku-4-5-20251001',
    max_tokens: 600,
    messages: [{ role: 'user', content: prompt }],
  });

  try {
    const text = msg.content[0].text.trim();
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    return JSON.parse(jsonMatch[0]);
  } catch {
    return {
      subject: `Payment Reminder - Invoice #${invoice.invoice_number}`,
      body: `<p>Hi ${client.name},</p><p>Invoice #${invoice.invoice_number} for $${invoice.total_amount} is overdue. Please process payment as soon as possible.</p>`
    };
  }
}

function generateInvoiceNumber() {
  const now = new Date();
  const seq = db.prepare('SELECT COUNT(*) as c FROM invoices').get().c + 1;
  return `INV-${now.getFullYear()}-${String(seq).padStart(4, '0')}`;
}

// --- Client Routes ---

app.get('/', (req, res) => res.json({ service: 'freelance-shield', version: '1.0.0' }));

app.post('/clients', (req, res) => {
  const { name, company, email, phone, billing_address, notes } = req.body;
  if (!name || !email) return res.status(400).json({ error: 'name and email required' });

  try {
    const stmt = db.prepare(
      'INSERT INTO clients (name, company, email, phone, billing_address, notes) VALUES (?, ?, ?, ?, ?, ?)'
    );
    const result = stmt.run(name, company || null, email, phone || null, billing_address || null, notes || null);
    res.status(201).json(db.prepare('SELECT * FROM clients WHERE id = ?').get(result.lastInsertRowid));
  } catch (err) {
    if (err.message.includes('UNIQUE')) return res.status(400).json({ error: 'Client email already exists' });
    res.status(500).json({ error: err.message });
  }
});

app.get('/clients', (req, res) => {
  const clients = db.prepare('SELECT * FROM clients ORDER BY name').all();
  res.json({ clients });
});

app.get('/clients/:id', (req, res) => {
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(req.params.id);
  if (!client) return res.status(404).json({ error: 'Client not found' });
  const projects = db.prepare('SELECT id, title, status, rate_amount FROM projects WHERE client_id = ?').all(req.params.id);
  const invoices = db.prepare('SELECT id, invoice_number, total_amount, status, due_date FROM invoices WHERE client_id = ? ORDER BY issue_date DESC').all(req.params.id);
  res.json({ client, projects, invoices });
});

// --- Project / Contract Routes ---

app.post('/projects', (req, res) => {
  const { client_id, title, description, rate_type, rate_amount, currency, start_date, end_date, notes } = req.body;
  if (!client_id || !title || !rate_amount) return res.status(400).json({ error: 'client_id, title, rate_amount required' });

  const contract_token = crypto.randomBytes(32).toString('hex');
  const result = db.prepare(
    'INSERT INTO projects (client_id, title, description, rate_type, rate_amount, currency, start_date, end_date, notes, contract_token) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(client_id, title, description || null, rate_type || 'fixed', rate_amount, currency || 'USD', start_date || null, end_date || null, notes || null, contract_token);

  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({
    project,
    contract_signing_url: `${BASE_URL}/sign-contract/${contract_token}`,
  });
});

app.get('/projects', (req, res) => {
  const { client_id, status } = req.query;
  let query = 'SELECT p.*, c.name as client_name, c.email as client_email FROM projects p JOIN clients c ON p.client_id = c.id WHERE 1=1';
  const params = [];
  if (client_id) { query += ' AND p.client_id = ?'; params.push(client_id); }
  if (status) { query += ' AND p.status = ?'; params.push(status); }
  res.json(db.prepare(query + ' ORDER BY p.created_at DESC').all(...params));
});

// Contract signing page (client-facing)
app.get('/sign-contract/:token', (req, res) => {
  const project = db.prepare(
    'SELECT p.*, c.name as client_name, c.email as client_email FROM projects p JOIN clients c ON p.client_id = c.id WHERE p.contract_token = ?'
  ).get(req.params.token);

  if (!project) return res.status(404).send('<h1>Contract not found or already signed</h1>');

  if (project.contract_signed) {
    return res.send(`<html><body style="font-family:sans-serif;max-width:600px;margin:40px auto">
      <h2>✅ Contract Already Signed</h2>
      <p>This contract was signed on ${project.contract_signed_at}.</p>
    </body></html>`);
  }

  res.send(`<html><body style="font-family:sans-serif;max-width:600px;margin:40px auto;padding:20px">
    <h1>Project Agreement</h1>
    <h2>${project.title}</h2>
    <p><strong>Client:</strong> ${project.client_name}</p>
    <p><strong>Rate:</strong> $${project.rate_amount} (${project.rate_type})</p>
    <p><strong>Currency:</strong> ${project.currency}</p>
    ${project.description ? `<p><strong>Scope:</strong> ${project.description}</p>` : ''}
    ${project.start_date ? `<p><strong>Start:</strong> ${project.start_date}</p>` : ''}
    ${project.end_date ? `<p><strong>End:</strong> ${project.end_date}</p>` : ''}
    <hr/>
    <p style="color:#555">By clicking "I Agree", ${project.client_name} agrees to the project terms above and authorizes payment as described.</p>
    <form method="POST" action="/sign-contract/${req.params.token}">
      <input type="text" name="full_name" placeholder="Type your full name to sign" required
        style="width:100%;padding:10px;font-size:16px;margin-bottom:10px;border:1px solid #ccc;border-radius:4px">
      <br/>
      <button type="submit" style="background:#2563eb;color:white;padding:12px 24px;font-size:16px;border:none;border-radius:6px;cursor:pointer">
        ✍️ I Agree — Sign Contract
      </button>
    </form>
  </body></html>`);
});

app.post('/sign-contract/:token', express.urlencoded({ extended: true }), (req, res) => {
  const project = db.prepare('SELECT * FROM projects WHERE contract_token = ?').get(req.params.token);
  if (!project || project.contract_signed) return res.status(400).send('<h1>Invalid or already signed.</h1>');

  const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  db.prepare('UPDATE projects SET contract_signed=1, contract_signed_at=CURRENT_TIMESTAMP, client_ip=?, status=? WHERE contract_token=?')
    .run(clientIp, 'active', req.params.token);

  res.send(`<html><body style="font-family:sans-serif;max-width:600px;margin:40px auto;padding:20px">
    <h1>✅ Contract Signed!</h1>
    <p>Thank you for signing the contract for <strong>${project.title}</strong>.</p>
    <p>Signed at: ${new Date().toLocaleString()}</p>
    <p>IP: ${clientIp}</p>
    <p>You'll receive a copy via email shortly.</p>
  </body></html>`);
});

// --- Deliverable / Approval Routes ---

app.post('/deliverables', (req, res) => {
  const { project_id, title, description, due_date, file_url } = req.body;
  if (!project_id || !title) return res.status(400).json({ error: 'project_id and title required' });

  const approval_token = crypto.randomBytes(32).toString('hex');
  const result = db.prepare(
    'INSERT INTO deliverables (project_id, title, description, due_date, file_url, approval_token) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(project_id, title, description || null, due_date || null, file_url || null, approval_token);

  const deliverable = db.prepare('SELECT * FROM deliverables WHERE id = ?').get(result.lastInsertRowid);
  res.status(201).json({
    deliverable,
    approval_url: `${BASE_URL}/approve/${approval_token}`,
  });
});

// Client-facing approval page
app.get('/approve/:token', (req, res) => {
  const d = db.prepare(
    'SELECT d.*, p.title as project_title, c.name as client_name FROM deliverables d JOIN projects p ON d.project_id = p.id JOIN clients c ON p.client_id = c.id WHERE d.approval_token = ?'
  ).get(req.params.token);

  if (!d) return res.status(404).send('<h1>Deliverable not found</h1>');

  if (d.status === 'approved') {
    return res.send(`<html><body style="font-family:sans-serif;max-width:600px;margin:40px auto">
      <h2>✅ Already Approved</h2><p>Approved on ${d.approved_at}</p></body></html>`);
  }

  res.send(`<html><body style="font-family:sans-serif;max-width:600px;margin:40px auto;padding:20px">
    <h1>Review Deliverable</h1>
    <h2>${d.title}</h2>
    <p><strong>Project:</strong> ${d.project_title}</p>
    <p><strong>Client:</strong> ${d.client_name}</p>
    ${d.description ? `<p>${d.description}</p>` : ''}
    ${d.file_url ? `<p><a href="${d.file_url}" target="_blank">📎 View Deliverable</a></p>` : ''}
    <hr/>
    <form method="POST" action="/approve/${req.params.token}">
      <input type="hidden" name="action" value="approve">
      <button type="submit" style="background:#16a34a;color:white;padding:10px 20px;border:none;border-radius:4px;cursor:pointer;margin-right:10px">
        ✅ Approve
      </button>
    </form>
    <form method="POST" action="/approve/${req.params.token}" style="margin-top:20px">
      <input type="hidden" name="action" value="revise">
      <textarea name="notes" placeholder="Revision notes..." required style="width:100%;height:80px;padding:8px;border:1px solid #ccc;border-radius:4px"></textarea><br/><br/>
      <button type="submit" style="background:#dc2626;color:white;padding:10px 20px;border:none;border-radius:4px;cursor:pointer">
        🔄 Request Revision
      </button>
    </form>
  </body></html>`);
});

app.post('/approve/:token', express.urlencoded({ extended: true }), (req, res) => {
  const d = db.prepare('SELECT * FROM deliverables WHERE approval_token = ?').get(req.params.token);
  if (!d) return res.status(404).send('<h1>Not found</h1>');

  const { action, notes } = req.body;
  if (action === 'approve') {
    db.prepare('UPDATE deliverables SET status=?, approved_at=CURRENT_TIMESTAMP WHERE approval_token=?')
      .run('approved', req.params.token);
    res.send('<html><body style="font-family:sans-serif;max-width:600px;margin:40px auto"><h1>✅ Approved!</h1><p>The deliverable has been approved.</p></body></html>');
  } else {
    db.prepare('UPDATE deliverables SET status=?, revision_notes=? WHERE approval_token=?')
      .run('revision_requested', notes || '', req.params.token);
    res.send('<html><body style="font-family:sans-serif;max-width:600px;margin:40px auto"><h1>🔄 Revision Requested</h1><p>Your notes have been sent.</p></body></html>');
  }
});

// --- Invoice Routes ---

app.post('/invoices', (req, res) => {
  const { client_id, project_id, amount, tax_rate, due_days, notes } = req.body;
  if (!client_id || !amount) return res.status(400).json({ error: 'client_id and amount required' });

  const tax = (amount * (tax_rate || 0)) / 100;
  const total = amount + tax;
  const today = new Date().toISOString().split('T')[0];
  const dueDate = new Date(Date.now() + (due_days || 30) * 86400000).toISOString().split('T')[0];
  const invoice_number = generateInvoiceNumber();

  const result = db.prepare(
    'INSERT INTO invoices (client_id, project_id, invoice_number, amount, tax_rate, tax_amount, total_amount, issue_date, due_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(client_id, project_id || null, invoice_number, amount, tax_rate || 0, tax, total, today, dueDate, notes || null);

  // Update client total_billed
  db.prepare('UPDATE clients SET total_billed = total_billed + ? WHERE id = ?').run(total, client_id);

  res.status(201).json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(result.lastInsertRowid));
});

app.get('/invoices', (req, res) => {
  const { status, client_id } = req.query;
  let query = 'SELECT i.*, c.name as client_name, c.email as client_email FROM invoices i JOIN clients c ON i.client_id = c.id WHERE 1=1';
  const params = [];
  if (status) { query += ' AND i.status = ?'; params.push(status); }
  if (client_id) { query += ' AND i.client_id = ?'; params.push(client_id); }
  res.json(db.prepare(query + ' ORDER BY i.due_date ASC').all(...params));
});

app.patch('/invoices/:id/mark-paid', (req, res) => {
  const invoice = db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id);
  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });

  const { payment_method } = req.body;
  const today = new Date().toISOString().split('T')[0];
  db.prepare("UPDATE invoices SET status='paid', paid_date=?, payment_method=? WHERE id=?")
    .run(today, payment_method || null, req.params.id);
  db.prepare('UPDATE clients SET total_paid = total_paid + ? WHERE id = ?')
    .run(invoice.total_amount, invoice.client_id);
  res.json(db.prepare('SELECT * FROM invoices WHERE id = ?').get(req.params.id));
});

app.post('/invoices/:id/send-reminder', async (req, res) => {
  const invoice = db.prepare(
    'SELECT i.*, c.name as client_name, c.email as client_email, p.title as project_title FROM invoices i JOIN clients c ON i.client_id = c.id LEFT JOIN projects p ON i.project_id = p.id WHERE i.id = ?'
  ).get(req.params.id);

  if (!invoice) return res.status(404).json({ error: 'Invoice not found' });
  if (invoice.status === 'paid') return res.status(400).json({ error: 'Invoice already paid' });

  const attemptNumber = (invoice.reminder_count || 0) + 1;
  const client = { name: invoice.client_name, email: invoice.client_email, company: null };

  const { subject, body } = await generateReminderEmail(invoice, client, invoice.project_title, attemptNumber);

  await sendEmail(invoice.client_email, subject, body);

  db.prepare("UPDATE invoices SET reminder_count=reminder_count+1, last_reminder_at=CURRENT_TIMESTAMP, status='sent' WHERE id=?")
    .run(req.params.id);
  db.prepare('INSERT INTO payment_reminders (invoice_id, email_to, subject, body) VALUES (?, ?, ?, ?)')
    .run(req.params.id, invoice.client_email, subject, body);

  res.json({ message: `Reminder #${attemptNumber} sent to ${invoice.client_email}`, subject });
});

// --- Dashboard ---

app.get('/dashboard', (req, res) => {
  const outstanding = db.prepare("SELECT SUM(total_amount) as s FROM invoices WHERE status IN ('draft','sent','overdue')").get().s || 0;
  const overdue = db.prepare("SELECT SUM(total_amount) as s FROM invoices WHERE status IN ('draft','sent') AND due_date < date('now')").get().s || 0;
  const collected_30d = db.prepare("SELECT SUM(total_amount) as s FROM invoices WHERE status='paid' AND paid_date >= date('now','-30 days')").get().s || 0;
  const pending_approvals = db.prepare("SELECT COUNT(*) as c FROM deliverables WHERE status='pending'").get().c;
  const unsigned_contracts = db.prepare("SELECT COUNT(*) as c FROM projects WHERE contract_signed=0 AND status='proposal'").get().c;
  const active_projects = db.prepare("SELECT COUNT(*) as c FROM projects WHERE status='active'").get().c;

  res.json({
    financials: { outstanding, overdue, collected_last_30_days: collected_30d },
    workflow: { pending_approvals, unsigned_contracts, active_projects },
  });
});

// --- Cron: Auto-send reminders for overdue invoices ---
cron.schedule('0 9 * * *', async () => {
  console.log('[Cron] Checking for overdue invoices...');
  const today = new Date().toISOString().split('T')[0];
  const overdue = db.prepare(
    "SELECT i.*, c.name as client_name, c.email as client_email, p.title as project_title FROM invoices i JOIN clients c ON i.client_id = c.id LEFT JOIN projects p ON i.project_id = p.id WHERE i.status IN ('draft','sent') AND i.due_date < ? AND i.reminder_count < 3"
  ).all(today);

  for (const inv of overdue) {
    db.prepare("UPDATE invoices SET status='overdue' WHERE id=?").run(inv.id);
    const attempt = (inv.reminder_count || 0) + 1;
    const client = { name: inv.client_name, email: inv.client_email, company: null };
    const { subject, body } = await generateReminderEmail(inv, client, inv.project_title, attempt);
    await sendEmail(inv.client_email, subject, body).catch(e => console.error('Email error:', e.message));
    db.prepare('UPDATE invoices SET reminder_count=reminder_count+1, last_reminder_at=CURRENT_TIMESTAMP WHERE id=?').run(inv.id);
    db.prepare('INSERT INTO payment_reminders (invoice_id, email_to, subject, body) VALUES (?, ?, ?, ?)').run(inv.id, inv.client_email, subject, body);
    console.log(`[Cron] Reminder sent for invoice ${inv.invoice_number} to ${inv.client_email}`);
  }
});

app.listen(PORT, () => {
  console.log(`freelance-shield running on http://localhost:${PORT}`);
  console.log('Client contract signing: GET /sign-contract/:token');
  console.log('Deliverable approval: GET /approve/:token');
});

module.exports = app;
