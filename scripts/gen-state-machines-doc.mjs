#!/usr/bin/env node
/**
 * Code-generated State Machine & Core Architecture Documentation Generator
 * for Cherry WMS.
 *
 * Parses `wms-backend/src/common/state-machine.ts` directly as the single
 * source of truth so all Z3-verified state machines can never drift from
 * runtime code.
 *
 * Usage:
 *   node scripts/gen-state-machines-doc.mjs          # write docs/architecture/state-machines.md
 *   node scripts/gen-state-machines-doc.mjs --check  # verify committed doc matches code (CI drift guard)
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

export const STATE_MACHINE_SRC = path.join(ROOT, 'wms-backend', 'src', 'common', 'state-machine.ts');
export const STATE_MACHINE_DOC = path.join(ROOT, 'docs', 'architecture', 'state-machines.md');

const DOMAIN_GROUPS = [
  {
    id: 'core-fulfillment',
    title: '1. Inbound, Outbound & Floor Fulfillment',
    machines: [
      'RECEIVING_TRANSITIONS',
      'PUTAWAY_TASK_TRANSITIONS',
      'OUTBOUND_TRANSITIONS',
      'WAVE_TRANSITIONS',
      'BOX_TRANSITIONS',
      'SHIPMENT_MANIFEST_TRANSITIONS',
      'SECONDARY_SORT_TRANSITIONS',
      'ORDER_INTERCEPT_TRANSITIONS',
    ],
  },
  {
    id: 'inventory-quality-reverse',
    title: '2. Inventory Control, Quality & Reverse Flow',
    machines: [
      'STOCK_COUNT_TRANSITIONS',
      'REPLENISHMENT_TRANSITIONS',
      'RETURN_ORDER_TRANSITIONS',
      'RECEIVING_DISCREPANCY_TRANSITIONS',
      'SERIAL_TRANSITIONS',
      'UNCLAIMED_PARCEL_TRANSITIONS',
      'EXCEPTION_CASE_TRANSITIONS',
    ],
  },
  {
    id: 'billing-finance',
    title: '3. 3PL Billing, Rate Cards & Finance',
    machines: [
      'RATE_CARD_TRANSITIONS',
      'BILL_TRANSITIONS',
      'PAYMENT_NOTICE_TRANSITIONS',
      'CREDIT_APP_TRANSITIONS',
      'MANUAL_CHARGE_TRANSITIONS',
      'CARRIER_BILL_IMPORT_TRANSITIONS',
      'CREDIT_NOTE_TRANSITIONS',
      'BILL_DISPUTE_TRANSITIONS',
    ],
  },
  {
    id: 'fba-transit-vas',
    title: '4. FBA, Cross-Border Transit & Value-Added Services',
    machines: [
      'VAS_WORK_ORDER_TRANSITIONS',
      'LPN_CONTAINER_TRANSITIONS',
      'FBA_ORDER_TRANSITIONS',
      'FBA_TRANSFER_TRANSITIONS',
      'TRANSIT_TRANSITIONS',
      'TRANSIT_DISPATCH_TRANSITIONS',
      'PICKUP_ORDER_TRANSITIONS',
    ],
  },
  {
    id: 'warehouse-ops',
    title: '5. Yard, Automation & Announcements',
    machines: [
      'DOCK_APPOINTMENT_TRANSITIONS',
      'EQUIPMENT_TASK_TRANSITIONS',
      'ANNOUNCEMENT_TRANSITIONS',
    ],
  },
];

const FRIENDLY_NAMES = {
  RECEIVING_TRANSITIONS: 'Receiving Order (ASN Inbound)',
  PUTAWAY_TASK_TRANSITIONS: 'Putaway Task',
  OUTBOUND_TRANSITIONS: 'Outbound Fulfillment Order',
  WAVE_TRANSITIONS: 'Picking Wave',
  BOX_TRANSITIONS: 'Packing / Transit Carton Box',
  SHIPMENT_MANIFEST_TRANSITIONS: 'Carrier Handover Manifest',
  SECONDARY_SORT_TRANSITIONS: 'Wave Secondary Sort Batch',
  ORDER_INTERCEPT_TRANSITIONS: 'Order Interception Request',
  STOCK_COUNT_TRANSITIONS: 'Cycle / Stock Count',
  REPLENISHMENT_TRANSITIONS: 'Pick-Bin Replenishment Task',
  RETURN_ORDER_TRANSITIONS: 'RMA Return Order',
  RECEIVING_DISCREPANCY_TRANSITIONS: 'ASN Receiving Discrepancy',
  SERIAL_TRANSITIONS: 'Serialized Unit (SN / IMEI)',
  UNCLAIMED_PARCEL_TRANSITIONS: 'Unclaimed Inbound Parcel',
  EXCEPTION_CASE_TRANSITIONS: 'Warehouse Exception Case',
  RATE_CARD_TRANSITIONS: 'Commercial Rate Card',
  BILL_TRANSITIONS: 'Monthly Customer Bill',
  PAYMENT_NOTICE_TRANSITIONS: 'Customer Payment Notice',
  CREDIT_APP_TRANSITIONS: 'Credit Limit Application',
  MANUAL_CHARGE_TRANSITIONS: 'Manual Charge / Claim Credit',
  CARRIER_BILL_IMPORT_TRANSITIONS: 'Carrier Invoice Reconciliation',
  CREDIT_NOTE_TRANSITIONS: 'Formal Credit Note (Invoice Adjustment)',
  BILL_DISPUTE_TRANSITIONS: 'Customer Invoice Dispute Case',
  VAS_WORK_ORDER_TRANSITIONS: 'VAS Work Order (Relabel / Kit / Refurb)',
  LPN_CONTAINER_TRANSITIONS: 'FBA LPN Container (Pallet / Carton)',
  FBA_ORDER_TRANSITIONS: 'FBA Prep & Dispatch Order',
  FBA_TRANSFER_TRANSITIONS: 'FBA Cross-Border Transfer',
  TRANSIT_TRANSITIONS: 'Cross-Dock Transit Order',
  TRANSIT_DISPATCH_TRANSITIONS: 'Transit Dispatch Run',
  PICKUP_ORDER_TRANSITIONS: 'First-Mile Pickup Order',
  DOCK_APPOINTMENT_TRANSITIONS: 'Dock Appointment',
  EQUIPMENT_TASK_TRANSITIONS: 'WCS / AGV Equipment Task',
  ANNOUNCEMENT_TRANSITIONS: 'Operations Announcement',
};

/**
 * Parses all `export const <NAME>_TRANSITIONS: TransitionMap<string> = { ... };`
 * definitions directly from `state-machine.ts`.
 */
export function parseStateMachinesFromSource(sourceText) {
  const machines = [];
  const headerRe = /export\s+const\s+([A-Z0-9_]+_TRANSITIONS)\s*:\s*TransitionMap<[^>]+>\s*=\s*\{/g;
  let match;
  while ((match = headerRe.exec(sourceText)) !== null) {
    const name = match[1];
    const startIdx = match.index + match[0].length;
    let depth = 1;
    let i = startIdx;
    while (i < sourceText.length && depth > 0) {
      const ch = sourceText[i];
      if (ch === '{') depth += 1;
      else if (ch === '}') depth -= 1;
      i += 1;
    }
    if (depth !== 0) {
      throw new Error(`Unbalanced braces while parsing ${name}`);
    }
    const body = sourceText.slice(startIdx, i - 1);
    const cleaned = body.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const transitions = {};
    const entryRe = /(['"]?[A-Za-z0-9_]+['"]?)\s*:\s*\[([^\]]*)\]/g;
    let entry;
    while ((entry = entryRe.exec(cleaned)) !== null) {
      const state = entry[1].replace(/^['"]|['"]$/g, '');
      const targets = [...entry[2].matchAll(/['"]([A-Za-z0-9_]+)['"]/g)].map((m) => m[1]);
      transitions[state] = targets;
    }
    const states = Object.keys(transitions);
    if (states.length === 0) {
      throw new Error(`Parsed 0 states for ${name}`);
    }
    const stateSet = new Set(states);
    for (const [from, targets] of Object.entries(transitions)) {
      for (const to of targets) {
        if (!stateSet.has(to)) {
          throw new Error(`Dangling transition in ${name}: ${from} -> ${to}`);
        }
      }
    }
    const terminals = states.filter((s) => transitions[s].length === 0);
    const edgeCount = states.reduce((acc, s) => acc + transitions[s].length, 0);
    machines.push({
      name,
      title: FRIENDLY_NAMES[name] || name.replace(/_TRANSITIONS$/, ''),
      initial: states[0],
      states,
      terminals,
      edgeCount,
      transitions,
    });
  }
  return machines;
}

function renderMermaidStateDiagram(machine) {
  const lines = ['```mermaid', 'stateDiagram-v2', `    [*] --> ${machine.initial}`];
  for (const state of machine.states) {
    const targets = machine.transitions[state];
    if (targets.length === 0) {
      lines.push(`    ${state} --> [*]`);
    } else {
      for (const target of targets) {
        lines.push(`    ${state} --> ${target}`);
      }
    }
  }
  lines.push('```');
  return lines.join('\n');
}

export function generateStateMachinesMarkdown(sourceText) {
  const machines = parseStateMachinesFromSource(sourceText);
  const byName = new Map(machines.map((m) => [m.name, m]));

  // Ensure every parsed machine appears in a domain group (auto-append under "Other" if new ones are added)
  const groupedNames = new Set(DOMAIN_GROUPS.flatMap((g) => g.machines));
  const extraMachines = machines.filter((m) => !groupedNames.has(m.name)).map((m) => m.name);
  const effectiveGroups = [
    ...DOMAIN_GROUPS.map((g) => ({
      ...g,
      machines: g.machines.filter((name) => byName.has(name)),
    })),
    ...(extraMachines.length > 0
      ? [{ id: 'additional', title: '6. Additional State Machines', machines: extraMachines }]
      : []),
  ];

  const totalStates = machines.reduce((s, m) => s + m.states.length, 0);
  const totalEdges = machines.reduce((s, m) => s + m.edgeCount, 0);

  const out = [];
  out.push('<!-- AUTO-GENERATED FILE: DO NOT EDIT MANUALLY. -->');
  out.push('<!-- Source of truth: wms-backend/src/common/state-machine.ts -->');
  out.push('<!-- Regenerate via: node scripts/gen-state-machines-doc.mjs -->');
  out.push('');
  out.push(`# Cherry WMS Architecture & ${machines.length} State Machines`);
  out.push('');
  out.push(
    `Every workflow status transition in Cherry WMS is enforced at runtime by \`assertTransition()\` in [\`wms-backend/src/common/state-machine.ts\`](../../wms-backend/src/common/state-machine.ts) and mathematically proven free of dangling edges, unreachable states, and livelocks by Z3 SMT in [\`scripts/formal-verify-invariants.py\`](../../scripts/formal-verify-invariants.py).`,
  );
  out.push('');
  out.push(
    `- **Live State Machines:** ${machines.length} (${totalStates} states, ${totalEdges} validated transitions)`,
  );
  out.push('- **CI Drift Guard:** `node scripts/gen-state-machines-doc.mjs --check`');
  out.push('');
  out.push('---');
  out.push('');
  out.push('## Order, Inventory & 3PL Billing Core Loop');
  out.push('');
  out.push('```mermaid');
  out.push('flowchart LR');
  out.push('    subgraph Channels["Inbound & Channels"]');
  out.push('        CH1["Shopify & WooCommerce (Webhooks / Pull)"]');
  out.push('        CH2["OpenERP API & Customer Portal"]');
  out.push('        CH3["ASN Receiving & Putaway"]');
  out.push('    end');
  out.push('');
  out.push('    subgraph Ledger["Immutable Inventory Ledger"]');
  out.push('        INV["Inventory Lots (available / frozen / total)"]');
  out.push('        TX["InventoryTransaction (Append-Only DB Trigger)"]');
  out.push('        INV --- TX');
  out.push('    end');
  out.push('');
  out.push('    subgraph Fulfill["Floor Fulfillment & Carriers"]');
  out.push('        ORD["OutboundOrder (FIFO FOR UPDATE)"]');
  out.push('        FLOOR["Wave, Offline PDA 2.0, WebSerial Scale & Camera"]');
  out.push('        CAR["Auto Rate-Shop & Shippo / EasyPost Labels"]');
  out.push('        ORD --> FLOOR --> CAR');
  out.push('    end');
  out.push('');
  out.push('    subgraph Billing["3PL Billing & P&L (Optional in 1PL)"]');
  out.push('        PRE["Prepaid Wallet Hold (ON_HOLD_FUNDS / ON_HOLD_PRICING)"]');
  out.push('        SNAP["Daily Storage & LPN Pallet Snapshots"]');
  out.push('        BILL["Monthly CustomerBill & Customer Contribution P&L"]');
  out.push('        PRE --> BILL');
  out.push('        SNAP --> BILL');
  out.push('    end');
  out.push('');
  out.push('    CH1 --> ORD');
  out.push('    CH2 --> ORD');
  out.push('    CH3 --> INV');
  out.push('    INV --> ORD');
  out.push('    ORD --> PRE');
  out.push('    INV --> SNAP');
  out.push('    CAR -->|"EasyPost Signed Webhook (SHIPPED -> SIGNED)"| ORD');
  out.push('    CAR -->|"Carrier CSV Clawback"| BILL');
  out.push('```');
  out.push('');
  out.push('---');
  out.push('');
  out.push('## State Machine Index');
  out.push('');
  out.push('| # | Machine | Constant | Initial State | Terminal States | States | Edges |');
  out.push('|---:|---|---|---|---|---:|---:|');
  machines.forEach((m, idx) => {
    // GitHub heading slug preserves underscores (e.g. ### `RECEIVING_TRANSITIONS` -> #receiving_transitions)
    const anchor = m.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-');
    const terminals = m.terminals.length > 0 ? m.terminals.map((t) => `\`${t}\``).join(', ') : '_cyclic_';
    out.push(
      `| ${idx + 1} | [${m.title}](#${anchor}) | \`${m.name}\` | \`${m.initial}\` | ${terminals} | ${m.states.length} | ${m.edgeCount} |`,
    );
  });
  out.push('');

  for (const group of effectiveGroups) {
    out.push('---');
    out.push('');
    out.push(`## ${group.title}`);
    out.push('');
    for (const name of group.machines) {
      const m = byName.get(name);
      if (!m) continue;
      out.push(`### \`${m.name}\``);
      out.push('');
      out.push(`**${m.title}** — ${m.states.length} states, ${m.edgeCount} transitions.`);
      out.push('');
      out.push(renderMermaidStateDiagram(m));
      out.push('');
    }
  }

  return `${out.join('\n').trimEnd()}\n`;
}

function normalizeLf(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

function main() {
  const checkOnly = process.argv.includes('--check');
  const src = fs.readFileSync(STATE_MACHINE_SRC, 'utf8');
  const generated = normalizeLf(generateStateMachinesMarkdown(src));

  if (checkOnly) {
    if (!fs.existsSync(STATE_MACHINE_DOC)) {
      console.error(`DRIFT: Missing ${path.relative(ROOT, STATE_MACHINE_DOC)}. Run: node scripts/gen-state-machines-doc.mjs`);
      process.exit(1);
    }
    const existing = normalizeLf(fs.readFileSync(STATE_MACHINE_DOC, 'utf8'));
    if (existing !== generated) {
      console.error(
        `DRIFT: ${path.relative(ROOT, STATE_MACHINE_DOC)} is out of sync with wms-backend/src/common/state-machine.ts.\n` +
          `Run: node scripts/gen-state-machines-doc.mjs`,
      );
      process.exit(1);
    }
    const count = parseStateMachinesFromSource(src).length;
    console.log(`STATE MACHINES DOC OK (${count} machines verified in sync).`);
    return;
  }

  fs.mkdirSync(path.dirname(STATE_MACHINE_DOC), { recursive: true });
  fs.writeFileSync(STATE_MACHINE_DOC, generated, 'utf8');
  const count = parseStateMachinesFromSource(src).length;
  console.log(`Generated ${path.relative(ROOT, STATE_MACHINE_DOC)} (${count} state machines).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    main();
  } catch (err) {
    console.error('GEN-STATE-MACHINES FAILED:', err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
