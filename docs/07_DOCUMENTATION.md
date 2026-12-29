# CSYFinproj Documentation

## Overview

Yamaha motorcycle sales and finance management system. Built as a monorepo with Next.js frontend, Express API backend, and PostgreSQL database.

## Getting Started

### Prerequisites

- Node.js >= 20.0.0
- pnpm >= 9.x
- MySQL 8+ (or DigitalOcean Managed MySQL)

### Setup

```bash
# Install dependencies
pnpm install

# Set up environment variables
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env

# Run database migrations
pnpm db:migrate

# Generate Prisma client
pnpm db:generate

# Start development servers
pnpm dev
```

### Environment Variables

**Backend (apps/api/.env)**
- `DATABASE_URL` - MySQL connection string
- `JWT_SECRET` - Secret for JWT signing. It also seals the secrets kept in the database (see [LINE account](#line-account)): with another one they have to be typed in again
- `PORT` - API server port (default: 4000)
- `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET` - LINE Messaging API. The default, until the shop saves its own on the LINE settings page
- `SMS_API_KEY` - SMS gateway API key
- `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS` - Email configuration
- `UPLOAD_DIR` - Directory for file uploads

**Frontend (apps/web/.env)**
- `NEXT_PUBLIC_API_URL` - Backend API URL (default: http://localhost:4000/api/v1)

## Architecture

See `docs/01_ARCHITECTURE.yml` for full system architecture.

## LINE account

The Channel Access Token and the Channel Secret come from one of two places, always both from the same:

1. **The shop's own**, typed in by an admin at ตั้งค่า > ตั้งค่า LINE. Kept in `system_settings` under
   `line_credentials`, sealed with AES-256-GCM (`lib/secret-box.ts`).
2. **The default**: `LINE_CHANNEL_ACCESS_TOKEN` and `LINE_CHANNEL_SECRET` of the server's `.env`, used
   while the shop has saved nothing, and again after กลับไปใช้ค่าเริ่มต้น.

They are looked up for every message, so a change counts at once. Ask `lineCredentials()` or call LINE with
`lineFetch()`, both from `modules/line`; never read the environment variables.

- Once saved, the values are never shown again: no answer of the API, no log and no audit entry holds them.
- The key is made from `JWT_SECRET`. After a new `JWT_SECRET`, or on a copy of the database at another
  server, what was saved can't be read. LINE then stops and the page says so, until an admin types the values in
  again or goes back to the default. The default does not step in by itself, because it may belong to
  another LINE account.
- เช็คการเชื่อมต่อ asks LINE whether the token works, whether the secret is of the same channel, which account it
  is, and whether LINE's calls arrive here. It sends no message to anyone.
- LINE user ids differ between providers. Customers linked to one account may have to link again after a change.

## Showing a motorcycle

Wherever a motorcycle is shown, on a screen or on paper, four things come together and in this
order: แบบ/รุ่นรถ, สี, หมายเลขตัวถัง, หมายเลขเครื่อง. Don't write them out by hand:

- **Screens:** `apps/web/src/components/Bike.tsx`. `BikeHeads` and `BikeCells` give a table its four
  columns (one column below 1280 px), `BikeText` is for cards, choices and dialogs, `BikeList` for
  the page of one motorcycle or sale. An engine number that is not known yet shows as ยังไม่มี.
- **API answers:** select `BIKE_FIELDS` from `apps/api/src/lib/bike.ts`, or the screen can't show them.
- **Papers and reports:** `bikeCells`, `bikeText` and `bikeNumbers` from the same file, and
  `bikeColumns` with `bikeOnReport` from `modules/reports/report.ts`.

## API Reference

See `docs/03_API_CONTRACT.yml` for complete API endpoint documentation.

## Database Schema

See `docs/02_DATABASE.yml` for table definitions and relationships.

## Screen parts

Every screen is built from the same parts, in `apps/web/src/components`. Look there first, and add to them
rather than write a new one on a page. `tests/unit/web-ui.test.ts` counts what is still written by hand,
and the count may only go down.

| Need | Use |
|---|---|
| Button, link that looks like one, small × button | `Button`, `buttonClass()`, `IconButton` from `ui`. Filled blue for the main thing to do, `plain` beside it, `success` to approve, `danger` for what can't be undone. Sizes: `sm` in tables, `md` on pages, `lg` in forms |
| Field with its name, hint and message | `Field` or `Label` with `Input` or `Textarea` from `ui`. `marked` is yellow for "check this", `wrong` is red |
| Select box, date, month | `Select`, `DateInput`, `MonthInput` |
| State of something | `Badge` from `ui`. Green done, amber waiting, red refused or late, blue under way, grey over |
| State of a bike, payment, sale, contract or installment | `StatusBadge`, `SaleBadge`, `ContractBadge`, `InstallmentBadge`, `PaymentStateText` from `StatusBadge`: the same words and colour on every page |
| Coloured box with a message | `Notice` from `ui` |
| Top of a page, white box, table, pages of a list | `PageHeader`, `Card`, `TableCard` with `HeadRow`, `Th`, `EmptyRow` and `LoadingRows`, `Pager` from `ui` |
| Tabs, and a choice between a few | `NavTabs`, `Pills`, `Segments`, `Choices` from `Tabs` |
| Dialog with a form, question or message | `FormModal`, and `confirm`, `alertError`, `toastSuccess` from `lib/swal` |

## Dates

Everything people read or type is day/month/year with the CE year, like `26/12/2026`: screens, date
fields, messages and LINE notifications. Papers and reports have the same shape, with the year chosen in
ตั้งค่า > ตั้งค่าระบบ (`date_format`): ค.ศ. unless the shop picks พ.ศ. The same goes for a paper printed again.

- **Screens:** `formatDate`, `formatDateTime` and `formatMonth` from `apps/web/src/lib/format.ts`.
- **Date fields:** `components/DateInput.tsx` and `components/MonthInput.tsx`. Never `<input type="date">`
  or `type="month"`: those follow the device, and an iPhone in Thai shows the Buddhist year.
- **Messages from the API:** `formatThaiDate` from `apps/api/src/lib/dates.ts`.
- **Papers and reports:** never `formatThaiDate`. They are handed `dates`, from `getPaperDates()`, and write
  `dates.date(…)` or `dates.month(…)`. No paper has a time. A report on screen reads as it does on paper.
- A month alone goes by its name: ธันวาคม 2026.
- Days between the web and the API, and in the database, stay `YYYY-MM-DD`.
- Years typed in the Buddhist era, as on the shop's own papers, are still understood in date fields, in
  the Excel import and by the document reader, and become CE.
- Document numbers that begin with the Buddhist year (`69W-0001`, `6912P-0001`) continue the shop's own
  books and stay as they are.
