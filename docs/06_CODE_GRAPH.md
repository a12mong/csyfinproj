# Code Graph

## Module Dependency Map

```
csyfinproj/
├── apps/
│   ├── web/          (Next.js frontend)
│   │   └── depends: @csyfinproj/shared
│   └── api/          (Express backend)
│       └── depends: @csyfinproj/shared, prisma
└── packages/
    └── shared/       (shared types & utilities)
        └── depends: (none)
```

## API Module Map

One program, made of modules. Each has one entrance, `index.ts`, which starts with what
the module is for and lists what others may use. `apps/api/src/index.ts` puts them together.

Below, a module needs only modules above it. All of them stand on `lib/` and `middleware/`.

| Layer | Module | Needs |
|---:|---|---|
| 1 | addons, auth, bike-cards, financial-institutions, installments, late-fees, permissions, roles, settings | nothing but lib and middleware |
| 2 | audit | auth, settings |
| 2 | contracts | late-fees, settings |
| 2 | customers | installments, late-fees, settings |
| 2 | grn | bike-cards |
| 2 | inventory | bike-cards |
| 2 | users | auth, permissions |
| 3 | balances | inventory |
| 3 | bike-receiving | bike-cards, grn |
| 3 | contract-import | contracts |
| 4 | cash-drawer | balances |
| 4 | purchase-invoices | bike-cards, bike-receiving, grn |
| 4 | receipts | balances, settings |
| 5 | deposits | balances, cash-drawer, inventory, receipts |
| 5 | notifications | installments, receipts |
| 5 | tax-invoices | receipts |
| 6 | payments | balances, late-fees, notifications, receipts, settings, tax-invoices |
| 6 | reports | balances, cash-drawer, receipts, settings, tax-invoices |
| 7 | dashboard | installments, payments |
| 7 | finance | installments, late-fees, notifications, payments |
| 7 | promotion-fees | payments, receipts, settings |
| 7 | webhooks | audit, customers, payments |
| 7 | wholesale | balances, deposits, inventory, payments, receipts, settings, tax-invoices |
| 8 | sales | balances, deposits, inventory, payments, receipts, tax-invoices, wholesale |

To let one module use something of another: export it from that module's `index.ts`, and
check that the arrow points up in the table. If it would close a circle, the thing they share
belongs in a module below both, as `balances` does for deposits and wholesale bills.
`tests/unit/architecture.test.ts` checks all of this, and who writes each table.

## Frontend Page Map

```
apps/web/src/app/
├── (auth)/login/
├── (dashboard)/
│   ├── page.tsx          → Dashboard
│   ├── inventory/        → Motorcycle inventory
│   ├── sales/            → Sales management
│   ├── customers/        → Customer management
│   ├── finance/          → Installment tracking
│   └── payments/         → Payment collection
```
