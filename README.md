# FrameX Grocery App

Mobile-first grocery POS SaaS foundation, designed around FrameX green/blue branding and the supplied POS reference.

## Run locally

1. The local `.env.local` contains the configured public Supabase project URL and publishable key. For another environment, copy `.env.example` and enter its public values.
2. In Supabase SQL Editor (or the Supabase CLI), apply `supabase/migrations/001_initial_schema.sql`.
3. Run `npm install`, then `npm run dev`.

The migration introduces shop ownership, subscription states, tenant-scoped product/category/sales tables, unique per-shop barcodes, and row-level security. It intentionally exposes no service role credential to the browser.

## Current UI

The starting app provides a polished responsive dashboard and a touch-first POS flow: product search, quick add, cart quantities, totals, payment choices, barcode-scanner permission UX, and completion confirmation. The layout switches from desktop navigation to a mobile bottom bar.

## Before production

Configure authentication providers and storage policies in Supabase, then extend the migration with the remaining features in the brief (payments, batches/FEFO, customer ledger, returns, offline queue, printer integrations, and protected admin server actions). Sales completion must be implemented as a PostgreSQL RPC transaction before live use; client-side UI alone is not an inventory-safe checkout implementation.
