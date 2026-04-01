/**
 * demo.js — Demonstrates the full freelancer workflow.
 * Run: node demo.js (while server is running)
 */

require('dotenv').config();
const axios = require('axios').default;

const BASE = `http://localhost:${process.env.PORT || 3000}`;

async function runDemo() {
  console.log('freelance-shield Demo\n' + '='.repeat(40) + '\n');

  try {
    // 1. Create a client
    console.log('1. Creating client...');
    const { data: client } = await axios.post(`${BASE}/clients`, {
      name: 'Alexandra Rodriguez',
      company: 'Bright Digital Agency',
      email: 'alex@brightdigital.com',
      phone: '415-555-0101',
    });
    console.log(`   Client: ${client.name} (${client.company})\n`);

    // 2. Create a project with contract
    console.log('2. Creating project...');
    const { data: projectData } = await axios.post(`${BASE}/projects`, {
      client_id: client.id,
      title: 'Website Redesign & Brand Refresh',
      description: 'Complete redesign of brightdigital.com including new brand guidelines, 10 pages, and mobile optimization.',
      rate_type: 'fixed',
      rate_amount: 8500,
      start_date: '2026-01-15',
      end_date: '2026-03-15',
    });
    console.log(`   Project: ${projectData.project.title}`);
    console.log(`   Contract signing URL: ${projectData.contract_signing_url}\n`);

    // 3. Add a deliverable
    console.log('3. Adding deliverable...');
    const { data: delivData } = await axios.post(`${BASE}/deliverables`, {
      project_id: projectData.project.id,
      title: 'Brand Style Guide v1',
      description: 'Complete brand guidelines including logo usage, color palette, typography, and iconography.',
      due_date: '2026-02-01',
      file_url: 'https://figma.com/file/example-brand-guide',
    });
    console.log(`   Deliverable: ${delivData.deliverable.title}`);
    console.log(`   Approval URL: ${delivData.approval_url}\n`);

    // 4. Create an invoice
    console.log('4. Creating invoice (50% deposit)...');
    const { data: invoice } = await axios.post(`${BASE}/invoices`, {
      client_id: client.id,
      project_id: projectData.project.id,
      amount: 4250,
      tax_rate: 0,
      due_days: 7,
      notes: '50% project deposit due before work begins.',
    });
    console.log(`   Invoice: ${invoice.invoice_number} — $${invoice.total_amount}`);
    console.log(`   Due: ${invoice.due_date}\n`);

    // 5. Send a reminder
    console.log('5. Sending payment reminder...');
    const { data: reminder } = await axios.post(`${BASE}/invoices/${invoice.id}/send-reminder`);
    console.log(`   Reminder sent: "${reminder.subject}"\n`);

    // 6. Dashboard
    console.log('6. Dashboard:');
    const { data: dash } = await axios.get(`${BASE}/dashboard`);
    console.log(`   Outstanding: $${dash.financials.outstanding}`);
    console.log(`   Overdue: $${dash.financials.overdue}`);
    console.log(`   Pending Approvals: ${dash.workflow.pending_approvals}`);
    console.log(`   Unsigned Contracts: ${dash.workflow.unsigned_contracts}`);

    console.log('\n✅ Demo complete!');
    console.log(`\nTest the contract signing in your browser:`);
    console.log(`  ${projectData.contract_signing_url}`);
    console.log(`\nTest the deliverable approval:`);
    console.log(`  ${delivData.approval_url}`);
  } catch (err) {
    console.error('Demo error:', err.response?.data || err.message);
    console.error('Make sure the server is running: npm start');
  }
}

runDemo();
