<!-- AUTO-GENERATED FILE: DO NOT EDIT MANUALLY. -->
<!-- Source of truth: wms-backend/src/common/state-machine.ts -->
<!-- Regenerate via: node scripts/gen-state-machines-doc.mjs -->

# Cherry WMS Architecture & 31 State Machines

Every workflow status transition in Cherry WMS is enforced at runtime by `assertTransition()` in [`wms-backend/src/common/state-machine.ts`](../../wms-backend/src/common/state-machine.ts) and mathematically proven free of dangling edges, unreachable states, and livelocks by Z3 SMT in [`scripts/formal-verify-invariants.py`](../../scripts/formal-verify-invariants.py).

- **Live State Machines:** 33 (165 states, 256 validated transitions)
- **CI Drift Guard:** `node scripts/gen-state-machines-doc.mjs --check`

---

## Order, Inventory & 3PL Billing Core Loop

```mermaid
flowchart LR
    subgraph Channels["Inbound & Channels"]
        CH1["Shopify & WooCommerce (Webhooks / Pull)"]
        CH2["OpenERP API & Customer Portal"]
        CH3["ASN Receiving & Putaway"]
    end

    subgraph Ledger["Immutable Inventory Ledger"]
        INV["Inventory Lots (available / frozen / total)"]
        TX["InventoryTransaction (Append-Only DB Trigger)"]
        INV --- TX
    end

    subgraph Fulfill["Floor Fulfillment & Carriers"]
        ORD["OutboundOrder (FIFO FOR UPDATE)"]
        FLOOR["Wave, Offline PDA 2.0, WebSerial Scale & Camera"]
        CAR["Auto Rate-Shop & Shippo / EasyPost Labels"]
        ORD --> FLOOR --> CAR
    end

    subgraph Billing["3PL Billing & P&L (Optional in 1PL)"]
        PRE["Prepaid Wallet Hold (ON_HOLD_FUNDS / ON_HOLD_PRICING)"]
        SNAP["Daily Storage & LPN Pallet Snapshots"]
        BILL["Monthly CustomerBill & Customer Contribution P&L"]
        PRE --> BILL
        SNAP --> BILL
    end

    CH1 --> ORD
    CH2 --> ORD
    CH3 --> INV
    INV --> ORD
    ORD --> PRE
    INV --> SNAP
    CAR -->|"EasyPost Signed Webhook (SHIPPED -> SIGNED)"| ORD
    CAR -->|"Carrier CSV Clawback"| BILL
```

---

## State Machine Index

| # | Machine | Constant | Initial State | Terminal States | States | Edges |
|---:|---|---|---|---|---:|---:|
| 1 | [Receiving Order (ASN Inbound)](#receiving_transitions) | `RECEIVING_TRANSITIONS` | `PENDING` | `PUTAWAY_COMPLETED`, `EXCEPTION_CLOSED` | 10 | 15 |
| 2 | [Outbound Fulfillment Order](#outbound_transitions) | `OUTBOUND_TRANSITIONS` | `PENDING` | `SIGNED`, `CANCELLED` | 13 | 35 |
| 3 | [Picking Wave](#wave_transitions) | `WAVE_TRANSITIONS` | `PENDING` | `COMPLETED`, `CANCELLED` | 4 | 3 |
| 4 | [Packing / Transit Carton Box](#box_transitions) | `BOX_TRANSITIONS` | `PENDING` | `SIGNED_OUT` | 3 | 2 |
| 5 | [Commercial Rate Card](#rate_card_transitions) | `RATE_CARD_TRANSITIONS` | `DRAFT` | `ARCHIVED` | 5 | 10 |
| 6 | [Cross-Dock Transit Order](#transit_transitions) | `TRANSIT_TRANSITIONS` | `PENDING` | `SHIPPED` | 3 | 2 |
| 7 | [Cycle / Stock Count](#stock_count_transitions) | `STOCK_COUNT_TRANSITIONS` | `DRAFT` | `APPROVED`, `CANCELLED` | 5 | 7 |
| 8 | [RMA Return Order](#return_order_transitions) | `RETURN_ORDER_TRANSITIONS` | `EXPECTED` | `COMPLETED`, `CANCELLED` | 5 | 7 |
| 9 | [Carrier Handover Manifest](#shipment_manifest_transitions) | `SHIPMENT_MANIFEST_TRANSITIONS` | `DRAFT` | `HANDED_OVER`, `CANCELLED` | 4 | 5 |
| 10 | [Monthly Customer Bill](#bill_transitions) | `BILL_TRANSITIONS` | `unpaid` | _cyclic_ | 3 | 5 |
| 11 | [Putaway Task](#putaway_task_transitions) | `PUTAWAY_TASK_TRANSITIONS` | `PENDING` | `COMPLETED` | 3 | 3 |
| 12 | [Pick-Bin Replenishment Task](#replenishment_transitions) | `REPLENISHMENT_TRANSITIONS` | `PENDING` | `COMPLETED`, `CANCELLED` | 4 | 5 |
| 13 | [WCS / AGV Equipment Task](#equipment_task_transitions) | `EQUIPMENT_TASK_TRANSITIONS` | `PENDING` | `COMPLETED`, `COMPENSATED` | 7 | 13 |
| 14 | [Warehouse Exception Case](#exception_case_transitions) | `EXCEPTION_CASE_TRANSITIONS` | `OPEN` | `CLOSED`, `CANCELLED` | 5 | 7 |
| 15 | [Dock Appointment](#dock_appointment_transitions) | `DOCK_APPOINTMENT_TRANSITIONS` | `SCHEDULED` | `COMPLETED`, `CANCELLED` | 5 | 8 |
| 16 | [Order Interception Request](#order_intercept_transitions) | `ORDER_INTERCEPT_TRANSITIONS` | `REQUESTED` | `COMPLETED`, `FAILED`, `CANCELLED` | 6 | 12 |
| 17 | [Wave Secondary Sort Batch](#secondary_sort_transitions) | `SECONDARY_SORT_TRANSITIONS` | `OPEN` | `COMPLETED`, `CANCELLED` | 3 | 2 |
| 18 | [Serialized Unit (SN / IMEI)](#serial_transitions) | `SERIAL_TRANSITIONS` | `IN_STOCK` | `SCRAPPED` | 6 | 11 |
| 19 | [Unclaimed Inbound Parcel](#unclaimed_parcel_transitions) | `UNCLAIMED_PARCEL_TRANSITIONS` | `UNCLAIMED` | `CONVERTED_RECEIVING`, `CONVERTED_RETURN`, `DISPOSED` | 6 | 9 |
| 20 | [First-Mile Pickup Order](#pickup_order_transitions) | `PICKUP_ORDER_TRANSITIONS` | `REQUESTED` | `CONVERTED`, `CANCELLED` | 5 | 5 |
| 21 | [Transit Dispatch Run](#transit_dispatch_transitions) | `TRANSIT_DISPATCH_TRANSITIONS` | `DRAFT` | `COMPLETED`, `CANCELLED` | 4 | 3 |
| 22 | [FBA Prep & Dispatch Order](#fba_order_transitions) | `FBA_ORDER_TRANSITIONS` | `PENDING` | `DISPATCHED`, `CANCELLED` | 8 | 13 |
| 23 | [FBA Cross-Border Transfer](#fba_transfer_transitions) | `FBA_TRANSFER_TRANSITIONS` | `PENDING` | `COMPLETED`, `CANCELLED` | 9 | 22 |
| 24 | [Customer Payment Notice](#payment_notice_transitions) | `PAYMENT_NOTICE_TRANSITIONS` | `PENDING` | `VERIFIED`, `REJECTED` | 3 | 2 |
| 25 | [Credit Limit Application](#credit_app_transitions) | `CREDIT_APP_TRANSITIONS` | `PENDING` | `APPROVED`, `REJECTED` | 3 | 2 |
| 26 | [Manual Charge / Claim Credit](#manual_charge_transitions) | `MANUAL_CHARGE_TRANSITIONS` | `PENDING` | `BILLED`, `VOID` | 3 | 2 |
| 27 | [Operations Announcement](#announcement_transitions) | `ANNOUNCEMENT_TRANSITIONS` | `DRAFT` | _cyclic_ | 3 | 5 |
| 28 | [VAS Work Order (Relabel / Kit / Refurb)](#vas_work_order_transitions) | `VAS_WORK_ORDER_TRANSITIONS` | `DRAFT` | `COMPLETED`, `CANCELLED` | 7 | 12 |
| 29 | [FBA LPN Container (Pallet / Carton)](#lpn_container_transitions) | `LPN_CONTAINER_TRANSITIONS` | `IN_STORAGE` | `DISPATCHED` | 3 | 4 |
| 30 | [Carrier Invoice Reconciliation](#carrier_bill_import_transitions) | `CARRIER_BILL_IMPORT_TRANSITIONS` | `UPLOADED` | `CLOSED` | 3 | 3 |
| 31 | [ASN Receiving Discrepancy](#receiving_discrepancy_transitions) | `RECEIVING_DISCREPANCY_TRANSITIONS` | `OPEN` | `CLOSED` | 6 | 13 |
| 32 | [Formal Credit Note (Invoice Adjustment)](#credit_note_transitions) | `CREDIT_NOTE_TRANSITIONS` | `DRAFT` | `APPLIED`, `VOID` | 4 | 4 |
| 33 | [Customer Invoice Dispute Case](#bill_dispute_transitions) | `BILL_DISPUTE_TRANSITIONS` | `OPEN` | `RESOLVED_CREDITED`, `RESOLVED_REJECTED` | 4 | 5 |

---

## 1. Inbound, Outbound & Floor Fulfillment

### `RECEIVING_TRANSITIONS`

**Receiving Order (ASN Inbound)** — 10 states, 15 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> ARRIVED
    PENDING --> EXCEPTION
    PENDING --> CHECKING
    ARRIVED --> CHECKING
    ARRIVED --> EXCEPTION
    CHECKING --> RECEIVING
    CHECKING --> EXCEPTION
    RECEIVING --> COMPLETED
    RECEIVING --> EXCEPTION
    COMPLETED --> PUTAWAY_PENDING
    PUTAWAY_PENDING --> PUTAWAY_PARTIAL
    PUTAWAY_PENDING --> PUTAWAY_COMPLETED
    PUTAWAY_PARTIAL --> PUTAWAY_COMPLETED
    PUTAWAY_COMPLETED --> [*]
    EXCEPTION --> EXCEPTION_CLOSED
    EXCEPTION --> CHECKING
    EXCEPTION_CLOSED --> [*]
```

### `PUTAWAY_TASK_TRANSITIONS`

**Putaway Task** — 3 states, 3 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> IN_PROGRESS
    PENDING --> COMPLETED
    IN_PROGRESS --> COMPLETED
    COMPLETED --> [*]
```

### `OUTBOUND_TRANSITIONS`

**Outbound Fulfillment Order** — 13 states, 35 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> ON_HOLD_FUNDS
    PENDING --> ON_HOLD_PRICING
    PENDING --> ALLOCATED
    PENDING --> CANCELLED
    PENDING --> EXCEPTION
    ON_HOLD_FUNDS --> PENDING
    ON_HOLD_FUNDS --> ON_HOLD_PRICING
    ON_HOLD_FUNDS --> ALLOCATED
    ON_HOLD_FUNDS --> CANCELLED
    ON_HOLD_PRICING --> PENDING
    ON_HOLD_PRICING --> ON_HOLD_FUNDS
    ON_HOLD_PRICING --> ALLOCATED
    ON_HOLD_PRICING --> CANCELLED
    ALLOCATED --> WAVE_ASSIGNED
    ALLOCATED --> PICKING
    ALLOCATED --> CANCELLED
    ALLOCATED --> EXCEPTION
    WAVE_ASSIGNED --> PICKING
    WAVE_ASSIGNED --> ALLOCATED
    WAVE_ASSIGNED --> CANCELLED
    WAVE_ASSIGNED --> EXCEPTION
    PICKING --> PICKED
    PICKING --> EXCEPTION
    PICKED --> PACKING
    PICKED --> EXCEPTION
    PACKING --> PACKED
    PACKING --> EXCEPTION
    PACKED --> SHIPPED
    PACKED --> EXCEPTION
    SHIPPED --> SIGNED
    SHIPPED --> EXCEPTION
    SIGNED --> [*]
    EXCEPTION --> PENDING
    EXCEPTION --> CANCELLED
    EXCEPTION --> SHIPPED
    EXCEPTION --> SIGNED
    CANCELLED --> [*]
```

### `WAVE_TRANSITIONS`

**Picking Wave** — 4 states, 3 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> RELEASED
    PENDING --> CANCELLED
    RELEASED --> COMPLETED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `BOX_TRANSITIONS`

**Packing / Transit Carton Box** — 3 states, 2 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> MEASURED
    MEASURED --> SIGNED_OUT
    SIGNED_OUT --> [*]
```

### `SHIPMENT_MANIFEST_TRANSITIONS`

**Carrier Handover Manifest** — 4 states, 5 transitions.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> READY
    DRAFT --> HANDED_OVER
    DRAFT --> CANCELLED
    READY --> HANDED_OVER
    READY --> CANCELLED
    HANDED_OVER --> [*]
    CANCELLED --> [*]
```

### `SECONDARY_SORT_TRANSITIONS`

**Wave Secondary Sort Batch** — 3 states, 2 transitions.

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> COMPLETED
    OPEN --> CANCELLED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `ORDER_INTERCEPT_TRANSITIONS`

**Order Interception Request** — 6 states, 12 transitions.

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> LOGISTICS_NOTIFIED
    REQUESTED --> WAREHOUSE_HOLDING
    REQUESTED --> COMPLETED
    REQUESTED --> FAILED
    REQUESTED --> CANCELLED
    LOGISTICS_NOTIFIED --> WAREHOUSE_HOLDING
    LOGISTICS_NOTIFIED --> COMPLETED
    LOGISTICS_NOTIFIED --> FAILED
    LOGISTICS_NOTIFIED --> CANCELLED
    WAREHOUSE_HOLDING --> COMPLETED
    WAREHOUSE_HOLDING --> FAILED
    WAREHOUSE_HOLDING --> CANCELLED
    COMPLETED --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

---

## 2. Inventory Control, Quality & Reverse Flow

### `STOCK_COUNT_TRANSITIONS`

**Cycle / Stock Count** — 5 states, 7 transitions.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> COUNTING
    DRAFT --> CANCELLED
    COUNTING --> REVIEW
    COUNTING --> CANCELLED
    REVIEW --> COUNTING
    REVIEW --> APPROVED
    REVIEW --> CANCELLED
    APPROVED --> [*]
    CANCELLED --> [*]
```

### `REPLENISHMENT_TRANSITIONS`

**Pick-Bin Replenishment Task** — 4 states, 5 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> IN_PROGRESS
    PENDING --> COMPLETED
    PENDING --> CANCELLED
    IN_PROGRESS --> COMPLETED
    IN_PROGRESS --> CANCELLED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `RETURN_ORDER_TRANSITIONS`

**RMA Return Order** — 5 states, 7 transitions.

```mermaid
stateDiagram-v2
    [*] --> EXPECTED
    EXPECTED --> RECEIVED
    EXPECTED --> CANCELLED
    RECEIVED --> INSPECTING
    RECEIVED --> COMPLETED
    RECEIVED --> CANCELLED
    INSPECTING --> COMPLETED
    INSPECTING --> CANCELLED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `RECEIVING_DISCREPANCY_TRANSITIONS`

**ASN Receiving Discrepancy** — 6 states, 13 transitions.

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> WAITING_CUSTOMER
    OPEN --> APPROVED
    OPEN --> REJECTED
    OPEN --> RESOLVED
    OPEN --> CLOSED
    WAITING_CUSTOMER --> APPROVED
    WAITING_CUSTOMER --> REJECTED
    WAITING_CUSTOMER --> CLOSED
    APPROVED --> RESOLVED
    APPROVED --> CLOSED
    REJECTED --> RESOLVED
    REJECTED --> CLOSED
    RESOLVED --> CLOSED
    CLOSED --> [*]
```

### `SERIAL_TRANSITIONS`

**Serialized Unit (SN / IMEI)** — 6 states, 11 transitions.

```mermaid
stateDiagram-v2
    [*] --> IN_STOCK
    IN_STOCK --> BOUND_OUTBOUND
    IN_STOCK --> DAMAGED
    IN_STOCK --> SCRAPPED
    BOUND_OUTBOUND --> IN_STOCK
    BOUND_OUTBOUND --> SHIPPED
    SHIPPED --> RETURNED
    RETURNED --> IN_STOCK
    RETURNED --> DAMAGED
    RETURNED --> SCRAPPED
    DAMAGED --> IN_STOCK
    DAMAGED --> SCRAPPED
    SCRAPPED --> [*]
```

### `UNCLAIMED_PARCEL_TRANSITIONS`

**Unclaimed Inbound Parcel** — 6 states, 9 transitions.

```mermaid
stateDiagram-v2
    [*] --> UNCLAIMED
    UNCLAIMED --> CLAIM_REQUESTED
    UNCLAIMED --> CLAIMED
    UNCLAIMED --> DISPOSED
    CLAIM_REQUESTED --> CLAIMED
    CLAIM_REQUESTED --> UNCLAIMED
    CLAIM_REQUESTED --> DISPOSED
    CLAIMED --> CONVERTED_RECEIVING
    CLAIMED --> CONVERTED_RETURN
    CLAIMED --> DISPOSED
    CONVERTED_RECEIVING --> [*]
    CONVERTED_RETURN --> [*]
    DISPOSED --> [*]
```

### `EXCEPTION_CASE_TRANSITIONS`

**Warehouse Exception Case** — 5 states, 7 transitions.

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> IN_PROGRESS
    OPEN --> RESOLVED
    OPEN --> CANCELLED
    IN_PROGRESS --> RESOLVED
    IN_PROGRESS --> CANCELLED
    RESOLVED --> CLOSED
    RESOLVED --> CANCELLED
    CLOSED --> [*]
    CANCELLED --> [*]
```

---

## 3. 3PL Billing, Rate Cards & Finance

### `RATE_CARD_TRANSITIONS`

**Commercial Rate Card** — 5 states, 10 transitions.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PENDING_REVIEW
    DRAFT --> ACTIVE
    DRAFT --> ARCHIVED
    PENDING_REVIEW --> ACTIVE
    PENDING_REVIEW --> REJECTED
    PENDING_REVIEW --> DRAFT
    REJECTED --> DRAFT
    REJECTED --> PENDING_REVIEW
    REJECTED --> ARCHIVED
    ACTIVE --> ARCHIVED
    ARCHIVED --> [*]
```

### `BILL_TRANSITIONS`

**Monthly Customer Bill** — 3 states, 5 transitions.

```mermaid
stateDiagram-v2
    [*] --> unpaid
    unpaid --> partially_paid
    unpaid --> paid
    partially_paid --> partially_paid
    partially_paid --> paid
    paid --> partially_paid
```

### `PAYMENT_NOTICE_TRANSITIONS`

**Customer Payment Notice** — 3 states, 2 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> VERIFIED
    PENDING --> REJECTED
    VERIFIED --> [*]
    REJECTED --> [*]
```

### `CREDIT_APP_TRANSITIONS`

**Credit Limit Application** — 3 states, 2 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> APPROVED
    PENDING --> REJECTED
    APPROVED --> [*]
    REJECTED --> [*]
```

### `MANUAL_CHARGE_TRANSITIONS`

**Manual Charge / Claim Credit** — 3 states, 2 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> BILLED
    PENDING --> VOID
    BILLED --> [*]
    VOID --> [*]
```

### `CARRIER_BILL_IMPORT_TRANSITIONS`

**Carrier Invoice Reconciliation** — 3 states, 3 transitions.

```mermaid
stateDiagram-v2
    [*] --> UPLOADED
    UPLOADED --> RECONCILED
    UPLOADED --> CLOSED
    RECONCILED --> CLOSED
    CLOSED --> [*]
```

### `CREDIT_NOTE_TRANSITIONS`

**Formal Credit Note (Invoice Adjustment)** — 4 states, 4 transitions.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> APPROVED
    DRAFT --> VOID
    APPROVED --> APPLIED
    APPROVED --> VOID
    APPLIED --> [*]
    VOID --> [*]
```

### `BILL_DISPUTE_TRANSITIONS`

**Customer Invoice Dispute Case** — 4 states, 5 transitions.

```mermaid
stateDiagram-v2
    [*] --> OPEN
    OPEN --> UNDER_REVIEW
    OPEN --> RESOLVED_CREDITED
    OPEN --> RESOLVED_REJECTED
    UNDER_REVIEW --> RESOLVED_CREDITED
    UNDER_REVIEW --> RESOLVED_REJECTED
    RESOLVED_CREDITED --> [*]
    RESOLVED_REJECTED --> [*]
```

---

## 4. FBA, Cross-Border Transit & Value-Added Services

### `VAS_WORK_ORDER_TRANSITIONS`

**VAS Work Order (Relabel / Kit / Refurb)** — 7 states, 12 transitions.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> QUOTED_PENDING_CONFIRM
    DRAFT --> MATERIAL_FROZEN
    DRAFT --> CANCELLED
    QUOTED_PENDING_CONFIRM --> MATERIAL_FROZEN
    QUOTED_PENDING_CONFIRM --> CANCELLED
    MATERIAL_FROZEN --> IN_PROGRESS
    MATERIAL_FROZEN --> CANCELLED
    IN_PROGRESS --> QC_REVIEW
    IN_PROGRESS --> CANCELLED
    QC_REVIEW --> IN_PROGRESS
    QC_REVIEW --> COMPLETED
    QC_REVIEW --> CANCELLED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `LPN_CONTAINER_TRANSITIONS`

**FBA LPN Container (Pallet / Carton)** — 3 states, 4 transitions.

```mermaid
stateDiagram-v2
    [*] --> IN_STORAGE
    IN_STORAGE --> STAGED
    IN_STORAGE --> DISPATCHED
    STAGED --> IN_STORAGE
    STAGED --> DISPATCHED
    DISPATCHED --> [*]
```

### `FBA_ORDER_TRANSITIONS`

**FBA Prep & Dispatch Order** — 8 states, 13 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> ALLOCATED
    PENDING --> CANCELLED
    ALLOCATED --> PICKING
    ALLOCATED --> PICKED
    ALLOCATED --> CANCELLED
    PICKING --> PICKED
    PICKING --> CANCELLED
    PICKED --> PACKED
    PICKED --> CANCELLED
    PACKED --> LABELED
    PACKED --> DISPATCHED
    PACKED --> CANCELLED
    LABELED --> DISPATCHED
    DISPATCHED --> [*]
    CANCELLED --> [*]
```

### `FBA_TRANSFER_TRANSITIONS`

**FBA Cross-Border Transfer** — 9 states, 22 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> FIRST_MILE_RECEIVED
    PENDING --> EXCEPTION
    PENDING --> CANCELLED
    FIRST_MILE_RECEIVED --> PACKED_LABELED
    FIRST_MILE_RECEIVED --> EXCEPTION
    FIRST_MILE_RECEIVED --> CANCELLED
    PACKED_LABELED --> FIRST_MILE_DISPATCHED
    PACKED_LABELED --> LAST_MILE_DISPATCHED
    PACKED_LABELED --> EXCEPTION
    PACKED_LABELED --> CANCELLED
    FIRST_MILE_DISPATCHED --> LAST_MILE_RECEIVED
    FIRST_MILE_DISPATCHED --> EXCEPTION
    LAST_MILE_RECEIVED --> LAST_MILE_DISPATCHED
    LAST_MILE_RECEIVED --> EXCEPTION
    LAST_MILE_DISPATCHED --> COMPLETED
    LAST_MILE_DISPATCHED --> EXCEPTION
    EXCEPTION --> PENDING
    EXCEPTION --> FIRST_MILE_RECEIVED
    EXCEPTION --> PACKED_LABELED
    EXCEPTION --> FIRST_MILE_DISPATCHED
    EXCEPTION --> LAST_MILE_RECEIVED
    EXCEPTION --> CANCELLED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `TRANSIT_TRANSITIONS`

**Cross-Dock Transit Order** — 3 states, 2 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> RECEIVED
    RECEIVED --> SHIPPED
    SHIPPED --> [*]
```

### `TRANSIT_DISPATCH_TRANSITIONS`

**Transit Dispatch Run** — 4 states, 3 transitions.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> DISPATCHED
    DRAFT --> CANCELLED
    DISPATCHED --> COMPLETED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `PICKUP_ORDER_TRANSITIONS`

**First-Mile Pickup Order** — 5 states, 5 transitions.

```mermaid
stateDiagram-v2
    [*] --> REQUESTED
    REQUESTED --> SCHEDULED
    REQUESTED --> CANCELLED
    SCHEDULED --> PICKED_UP
    SCHEDULED --> CANCELLED
    PICKED_UP --> CONVERTED
    CONVERTED --> [*]
    CANCELLED --> [*]
```

---

## 5. Yard, Automation & Announcements

### `DOCK_APPOINTMENT_TRANSITIONS`

**Dock Appointment** — 5 states, 8 transitions.

```mermaid
stateDiagram-v2
    [*] --> SCHEDULED
    SCHEDULED --> CHECKED_IN
    SCHEDULED --> IN_PROGRESS
    SCHEDULED --> CANCELLED
    CHECKED_IN --> IN_PROGRESS
    CHECKED_IN --> COMPLETED
    CHECKED_IN --> CANCELLED
    IN_PROGRESS --> COMPLETED
    IN_PROGRESS --> CANCELLED
    COMPLETED --> [*]
    CANCELLED --> [*]
```

### `EQUIPMENT_TASK_TRANSITIONS`

**WCS / AGV Equipment Task** — 7 states, 13 transitions.

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> DISPATCHED
    PENDING --> FAILED
    DISPATCHED --> ACKED
    DISPATCHED --> COMPLETED
    DISPATCHED --> TIMEOUT
    DISPATCHED --> FAILED
    DISPATCHED --> COMPENSATED
    ACKED --> COMPLETED
    ACKED --> TIMEOUT
    ACKED --> FAILED
    ACKED --> COMPENSATED
    TIMEOUT --> COMPENSATED
    FAILED --> COMPENSATED
    COMPLETED --> [*]
    COMPENSATED --> [*]
```

### `ANNOUNCEMENT_TRANSITIONS`

**Operations Announcement** — 3 states, 5 transitions.

```mermaid
stateDiagram-v2
    [*] --> DRAFT
    DRAFT --> PUBLISHED
    DRAFT --> ARCHIVED
    PUBLISHED --> ARCHIVED
    PUBLISHED --> DRAFT
    ARCHIVED --> DRAFT
```
