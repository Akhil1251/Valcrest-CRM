export type InvoiceEffectiveStatus =
  | 'unpaid'
  | 'partially_paid'
  | 'paid'
  | 'overdue'
  | 'expired'
  | 'cancelled'

export type InvoicePaymentMethod =
  | 'razorpay'
  | 'upi'
  | 'bank_transfer'
  | 'cash'
  | 'cheque'
  | 'card'
  | 'other'

export type InvoiceSplitItem = {
  installment_number: number
  label?: string
  amount: number
  due_date: string
}

export type ComputedSplitItem = InvoiceSplitItem & {
  paidAmount: number
  remainingAmount: number
  isPaid: boolean
  isPartiallyPaid: boolean
  isPastDue: boolean
}

export type InvoicePayment = {
  id: string
  invoice_id: string
  receipt_number: string
  installment_number: number
  amount: number
  payment_method: InvoicePaymentMethod | string
  razorpay_order_id?: string | null
  razorpay_payment_id?: string | null
  razorpay_signature?: string | null
  reference_number?: string | null
  notes?: string | null
  recorded_by?: string | null
  paid_at: string
  created_at: string
}

export type InvoiceRecord = {
  id: string
  invoice_number: string
  share_token: string
  title: string
  description?: string | null
  lead_id?: string | null
  assigned_to?: string | null
  created_by?: string | null
  client_name: string
  client_phone: string
  client_email?: string | null
  currency: string
  total_amount: number
  amount_paid: number
  invoice_date: string
  due_date: string
  is_split_payment: boolean
  split_part1_amount?: number | null
  split_due_date?: string | null
  split_part2_amount?: number | null
  split_schedule?: InvoiceSplitItem[] | null
  expire_after_due_date: boolean
  terms_and_conditions?: string | null
  status: string
  created_at: string
  updated_at: string
  invoice_payments?: InvoicePayment[]
}

export type ComputedInvoiceSummary = {
  effectiveStatus: InvoiceEffectiveStatus
  totalAmount: number
  amountPaid: number
  remainingAmount: number
  isPastDueDate: boolean
  isPastSplitDueDate: boolean
  isExpired: boolean
  canPayOnline: boolean
  part1Amount: number
  part2Amount: number
  part1Paid: boolean
  part1Remaining: number
  splits: ComputedSplitItem[]
  nextInstallmentNumber: number
  nextInstallmentAmount: number
  progressPercent: number
}

/**
 * Returns today's date in YYYY-MM-DD format using Asia/Kolkata timezone
 * so due dates and expiration checks match Indian business dates accurately.
 */
export function getTodayISTDateString(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/**
 * Computes real-time effective status, remaining balances, and N-part split installment
 * states for an invoice without requiring background cron jobs.
 */
export function computeInvoiceSummary(
  invoice: Pick<
    InvoiceRecord,
    | 'total_amount'
    | 'amount_paid'
    | 'due_date'
    | 'expire_after_due_date'
    | 'is_split_payment'
    | 'split_part1_amount'
    | 'split_due_date'
    | 'split_part2_amount'
    | 'split_schedule'
    | 'status'
  >,
  todayDateStr: string = getTodayISTDateString()
): ComputedInvoiceSummary {
  const totalAmount = roundMoney(Number(invoice.total_amount) || 0)
  const amountPaid = roundMoney(Number(invoice.amount_paid) || 0)
  const remainingAmount = roundMoney(Math.max(0, totalAmount - amountPaid))
  const isFullyPaid = totalAmount > 0 && remainingAmount <= 0.01

  const isPastDueDate = Boolean(invoice.due_date && todayDateStr > invoice.due_date)
  const isPastSplitDueDate = Boolean(
    invoice.is_split_payment && invoice.split_due_date && todayDateStr > invoice.split_due_date
  )

  let effectiveStatus: InvoiceEffectiveStatus
  if (invoice.status === 'cancelled') {
    effectiveStatus = 'cancelled'
  } else if (isFullyPaid) {
    effectiveStatus = 'paid'
  } else if (isPastDueDate) {
    effectiveStatus = invoice.expire_after_due_date ? 'expired' : 'overdue'
  } else if (amountPaid > 0.01) {
    effectiveStatus = 'partially_paid'
  } else {
    effectiveStatus = 'unpaid'
  }

  const isExpired = effectiveStatus === 'expired'
  const canPayOnline =
    effectiveStatus !== 'paid' &&
    effectiveStatus !== 'expired' &&
    effectiveStatus !== 'cancelled' &&
    remainingAmount > 0.01

  // Build normalized split schedule (supports dynamic N-part split_schedule JSONB or legacy 2-part columns)
  let rawSplits: InvoiceSplitItem[] = []
  if (invoice.is_split_payment) {
    if (Array.isArray(invoice.split_schedule) && invoice.split_schedule.length > 0) {
      rawSplits = invoice.split_schedule.map((item, idx) => ({
        installment_number: item.installment_number || idx + 1,
        label: item.label || `Part ${idx + 1}`,
        amount: roundMoney(Number(item.amount) || 0),
        due_date: item.due_date || invoice.due_date,
      }))
    } else {
      const p1 = roundMoney(Number(invoice.split_part1_amount) || 0)
      const p2 = roundMoney(
        invoice.split_part2_amount != null
          ? Number(invoice.split_part2_amount)
          : Math.max(0, totalAmount - p1)
      )
      rawSplits = [
        {
          installment_number: 1,
          label: 'Part 1',
          amount: p1,
          due_date: invoice.split_due_date || invoice.due_date,
        },
        {
          installment_number: 2,
          label: 'Part 2',
          amount: p2,
          due_date: invoice.due_date,
        },
      ]
    }
  }

  let runningPaidBudget = amountPaid
  const splits: ComputedSplitItem[] = rawSplits.map((sp) => {
    const paidTowardsSplit = roundMoney(Math.min(sp.amount, Math.max(0, runningPaidBudget)))
    runningPaidBudget = roundMoney(Math.max(0, runningPaidBudget - paidTowardsSplit))
    const splitRem = roundMoney(Math.max(0, sp.amount - paidTowardsSplit))
    const isPaid = splitRem <= 0.01
    const isPartiallyPaid = !isPaid && paidTowardsSplit > 0.01
    const isPastDue = !isPaid && Boolean(sp.due_date && todayDateStr > sp.due_date)

    return {
      ...sp,
      paidAmount: paidTowardsSplit,
      remainingAmount: splitRem,
      isPaid,
      isPartiallyPaid,
      isPastDue,
    }
  })

  const part1Amount = splits[0]?.amount ?? totalAmount
  const part2Amount =
    splits.length > 1
      ? roundMoney(splits.slice(1).reduce((sum, s) => sum + s.amount, 0))
      : 0
  const part1Remaining = splits[0]?.remainingAmount ?? remainingAmount
  const part1Paid = splits[0]?.isPaid ?? isFullyPaid

  const firstUnpaidSplit = splits.find((s) => !s.isPaid)
  const nextInstallmentNumber = firstUnpaidSplit
    ? firstUnpaidSplit.installment_number
    : splits.length > 0
      ? splits[splits.length - 1].installment_number
      : 1
  const nextInstallmentAmount = firstUnpaidSplit
    ? Math.min(firstUnpaidSplit.remainingAmount, remainingAmount)
    : remainingAmount

  const progressPercent =
    totalAmount > 0 ? Math.min(100, Math.round((amountPaid / totalAmount) * 100)) : 0

  return {
    effectiveStatus,
    totalAmount,
    amountPaid,
    remainingAmount,
    isPastDueDate,
    isPastSplitDueDate,
    isExpired,
    canPayOnline,
    part1Amount,
    part2Amount,
    part1Paid,
    part1Remaining,
    splits,
    nextInstallmentNumber,
    nextInstallmentAmount,
    progressPercent,
  }
}

export function roundMoney(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100
}

export function formatCurrency(amount: number, currency: string = 'INR'): string {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: currency || 'INR',
    minimumFractionDigits: amount % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  }).format(amount || 0)
}

export function formatDateShort(dateStr?: string | null): string {
  if (!dateStr) return '—'
  const clean = dateStr.includes('T') ? dateStr.split('T')[0] : dateStr
  const parts = clean.split('-')
  if (parts.length === 3) {
    const [y, m, d] = parts
    return `${d}/${m}/${y}`
  }
  return new Date(dateStr).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

export function formatDateTimeIST(dateStr?: string | null): string {
  if (!dateStr) return '—'
  return new Date(dateStr).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  razorpay: 'Razorpay Online',
  upi: 'UPI Transfer',
  bank_transfer: 'Bank Transfer (NEFT/IMPS/RTGS)',
  cash: 'Cash',
  cheque: 'Cheque / DD',
  card: 'Card Machine / POS',
  other: 'Other',
}

export const COMPANY_CONTACT_INFO = {
  companyName: 'Valcrest Solutions',
  registeredAddress: 'MFG CO, B-17, SECTOR-3 Noida',
  corporateAddress: 'Supertech Astralis Business Centre, Noida 94, Delhi NCR',
  phone: '+91 7065555662',
  email: 'support@valcrestsolutions.com',
} as const

export const DEFAULT_INVOICE_TERMS = `1. Please make the payment on or before the due date mentioned above.
2. For split payment invoices, each installment must be cleared by its respective due date and the final balance by the final due date.
3. Payment receipts are automatically updated and remain accessible on this same live invoice link.
4. Fees once paid are non-refundable unless explicitly approved in writing by Valcrest Solutions.`
