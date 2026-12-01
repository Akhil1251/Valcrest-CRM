import crypto from 'crypto'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import {
  computeInvoiceSummary,
  getTodayISTDateString,
  roundMoney,
  type InvoicePayment,
  type InvoiceRecord,
} from './invoices'

export function getAdminSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceKey) {
    throw new Error('Supabase URL or Service Role Key is missing.')
  }

  return createSupabaseClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  })
}

export function generateReceiptNumber(): string {
  const today = getTodayISTDateString().replace(/-/g, '')
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase()
  return `RCPT-${today}-${rand}`
}

export function generateInvoiceNumber(): string {
  const today = getTodayISTDateString().replace(/-/g, '')
  const rand = crypto.randomBytes(2).toString('hex').toUpperCase()
  return `INV-${today}-${rand}`
}

export function generateShareToken(): string {
  return crypto.randomBytes(16).toString('hex')
}

/**
 * Idempotently inserts an invoice payment row (deduplicating on razorpay_payment_id if provided),
 * recalculates total amount_paid from all recorded payments, and updates invoice status.
 */
export async function applyInvoicePayment(params: {
  invoiceId: string
  amount: number
  paymentMethod: string
  installmentNumber?: number
  razorpayOrderId?: string | null
  razorpayPaymentId?: string | null
  razorpaySignature?: string | null
  referenceNumber?: string | null
  notes?: string | null
  recordedBy?: string | null
  paidAt?: string
}): Promise<{
  payment: InvoicePayment
  invoice: InvoiceRecord
  alreadyRecorded: boolean
}> {
  const supabaseAdmin = getAdminSupabase()

  // 1. Idempotency check for Razorpay payments
  if (params.razorpayPaymentId) {
    const { data: existingPayment } = await supabaseAdmin
      .from('invoice_payments')
      .select('*')
      .eq('razorpay_payment_id', params.razorpayPaymentId)
      .maybeSingle()

    if (existingPayment) {
      const { data: currentInvoice } = await supabaseAdmin
        .from('invoices')
        .select('*, invoice_payments(*)')
        .eq('id', params.invoiceId)
        .single()

      return {
        payment: existingPayment as InvoicePayment,
        invoice: currentInvoice as InvoiceRecord,
        alreadyRecorded: true,
      }
    }
  }

  // 2. Load current invoice to determine installment number & status safely
  const { data: existingInvoice, error: invError } = await supabaseAdmin
    .from('invoices')
    .select('*')
    .eq('id', params.invoiceId)
    .single()

  if (invError || !existingInvoice) {
    throw new Error('Invoice not found while recording payment.')
  }

  const currentSummary = computeInvoiceSummary(existingInvoice as InvoiceRecord)
  const installmentNumber =
    params.installmentNumber ||
    (existingInvoice.is_split_payment ? currentSummary.nextInstallmentNumber : 1)

  const receiptNumber = generateReceiptNumber()
  const cleanAmount = roundMoney(params.amount)

  const { data: insertedPayment, error: insertError } = await supabaseAdmin
    .from('invoice_payments')
    .insert({
      invoice_id: params.invoiceId,
      receipt_number: receiptNumber,
      installment_number: installmentNumber,
      amount: cleanAmount,
      payment_method: params.paymentMethod,
      razorpay_order_id: params.razorpayOrderId || null,
      razorpay_payment_id: params.razorpayPaymentId || null,
      razorpay_signature: params.razorpaySignature || null,
      reference_number: params.referenceNumber || params.razorpayPaymentId || null,
      notes: params.notes || null,
      recorded_by: params.recordedBy || null,
      paid_at: params.paidAt || new Date().toISOString(),
    })
    .select('*')
    .single()

  if (insertError) {
    // Handle race condition on unique razorpay_payment_id
    if (params.razorpayPaymentId && insertError.code === '23505') {
      const { data: racePayment } = await supabaseAdmin
        .from('invoice_payments')
        .select('*')
        .eq('razorpay_payment_id', params.razorpayPaymentId)
        .single()

      const { data: raceInvoice } = await supabaseAdmin
        .from('invoices')
        .select('*, invoice_payments(*)')
        .eq('id', params.invoiceId)
        .single()

      if (racePayment && raceInvoice) {
        return {
          payment: racePayment as InvoicePayment,
          invoice: raceInvoice as InvoiceRecord,
          alreadyRecorded: true,
        }
      }
    }
    throw new Error(insertError.message)
  }

  // 3. Recompute total paid from all payment rows so amount_paid is always exact
  const { data: allPayments } = await supabaseAdmin
    .from('invoice_payments')
    .select('*')
    .eq('invoice_id', params.invoiceId)
    .order('paid_at', { ascending: true })

  const totalPaid = roundMoney(
    (allPayments || []).reduce((acc, row) => acc + (Number(row.amount) || 0), 0)
  )

  const updatedSummary = computeInvoiceSummary({
    ...(existingInvoice as InvoiceRecord),
    amount_paid: totalPaid,
  })

  const { data: updatedInvoice, error: updateError } = await supabaseAdmin
    .from('invoices')
    .update({
      amount_paid: totalPaid,
      status: updatedSummary.effectiveStatus,
      updated_at: new Date().toISOString(),
    })
    .eq('id', params.invoiceId)
    .select('*, invoice_payments(*)')
    .single()

  if (updateError) {
    throw new Error(updateError.message)
  }

  return {
    payment: insertedPayment as InvoicePayment,
    invoice: updatedInvoice as InvoiceRecord,
    alreadyRecorded: false,
  }
}
