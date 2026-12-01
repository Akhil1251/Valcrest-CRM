-- ============================================================
-- INVOICES & PAYMENTS SCHEMA FOR VALCREST CRM
-- Run this script in your Supabase SQL Editor
-- ============================================================

-- 1. Create Invoices Table
CREATE TABLE IF NOT EXISTS public.invoices (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  invoice_number TEXT UNIQUE NOT NULL,
  share_token TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  lead_id UUID REFERENCES public.leads(id) ON DELETE SET NULL,
  assigned_to UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  client_name TEXT NOT NULL,
  client_phone TEXT NOT NULL,
  client_email TEXT,
  currency TEXT DEFAULT 'INR' NOT NULL,
  total_amount NUMERIC(12, 2) NOT NULL CHECK (total_amount > 0),
  amount_paid NUMERIC(12, 2) DEFAULT 0 NOT NULL CHECK (amount_paid >= 0),
  invoice_date DATE NOT NULL,
  due_date DATE NOT NULL,
  is_split_payment BOOLEAN DEFAULT false NOT NULL,
  split_part1_amount NUMERIC(12, 2),
  split_due_date DATE,
  split_part2_amount NUMERIC(12, 2),
  split_schedule JSONB,
  expire_after_due_date BOOLEAN DEFAULT false NOT NULL,
  terms_and_conditions TEXT,
  status TEXT DEFAULT 'unpaid' NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
  CONSTRAINT invoices_dates_check CHECK (due_date >= invoice_date),
  CONSTRAINT invoices_split_dates_check CHECK (
    NOT is_split_payment OR (
      split_due_date IS NOT NULL
      AND split_due_date >= invoice_date
      AND due_date > split_due_date
      AND split_part1_amount IS NOT NULL
      AND split_part1_amount > 0
      AND split_part1_amount < total_amount
    )
  )
);

-- Safe migration if invoices table was already created earlier
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS split_schedule JSONB;

-- 2. Create Invoice Payments / Receipts Table
CREATE TABLE IF NOT EXISTS public.invoice_payments (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  invoice_id UUID REFERENCES public.invoices(id) ON DELETE CASCADE NOT NULL,
  receipt_number TEXT UNIQUE NOT NULL,
  installment_number INTEGER DEFAULT 1 NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT UNIQUE,
  razorpay_signature TEXT,
  reference_number TEXT,
  notes TEXT,
  recorded_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  paid_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 3. Useful Indexes
CREATE INDEX IF NOT EXISTS idx_invoices_share_token ON public.invoices(share_token);
CREATE INDEX IF NOT EXISTS idx_invoices_lead_id ON public.invoices(lead_id);
CREATE INDEX IF NOT EXISTS idx_invoices_assigned_to ON public.invoices(assigned_to);
CREATE INDEX IF NOT EXISTS idx_invoices_due_date ON public.invoices(due_date);
CREATE INDEX IF NOT EXISTS idx_invoices_client_phone ON public.invoices(client_phone);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice_id ON public.invoice_payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_rzp_order_id ON public.invoice_payments(razorpay_order_id);

-- 4. Enable Row Level Security
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.invoice_payments ENABLE ROW LEVEL SECURITY;

-- 5. RLS Policies for Invoices
DROP POLICY IF EXISTS "Admins have full access to invoices" ON public.invoices;
CREATE POLICY "Admins have full access to invoices"
  ON public.invoices
  FOR ALL
  USING (public.is_admin());

DROP POLICY IF EXISTS "Users can view own or assigned invoices" ON public.invoices;
CREATE POLICY "Users can view own or assigned invoices"
  ON public.invoices
  FOR SELECT
  USING (assigned_to = auth.uid() OR created_by = auth.uid());

DROP POLICY IF EXISTS "Users can create invoices" ON public.invoices;
CREATE POLICY "Users can create invoices"
  ON public.invoices
  FOR INSERT
  WITH CHECK (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "Users can update own or assigned invoices" ON public.invoices;
CREATE POLICY "Users can update own or assigned invoices"
  ON public.invoices
  FOR UPDATE
  USING (assigned_to = auth.uid() OR created_by = auth.uid());

-- 6. RLS Policies for Invoice Payments
DROP POLICY IF EXISTS "Admins have full access to invoice payments" ON public.invoice_payments;
CREATE POLICY "Admins have full access to invoice payments"
  ON public.invoice_payments
  FOR ALL
  USING (public.is_admin());

DROP POLICY IF EXISTS "Users can view payments for accessible invoices" ON public.invoice_payments;
CREATE POLICY "Users can view payments for accessible invoices"
  ON public.invoice_payments
  FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.invoices inv
      WHERE inv.id = invoice_id
        AND (inv.assigned_to = auth.uid() OR inv.created_by = auth.uid())
    )
  );

DROP POLICY IF EXISTS "Users can insert payments for accessible invoices" ON public.invoice_payments;
CREATE POLICY "Users can insert payments for accessible invoices"
  ON public.invoice_payments
  FOR INSERT
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.invoices inv
      WHERE inv.id = invoice_id
        AND (inv.assigned_to = auth.uid() OR inv.created_by = auth.uid() OR public.is_admin())
    )
  );
