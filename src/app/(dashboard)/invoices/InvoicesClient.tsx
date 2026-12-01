'use client'

import { useState, useMemo, useRef, useEffect, useCallback } from 'react'
import { createClient } from '@/utils/supabase/client'
import {
  Receipt,
  Plus,
  Search,
  Copy,
  Check,
  ExternalLink,
  Wallet,
  Calendar,
  Clock,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Split,
  ShieldAlert,
  UserCheck,
  Phone,
  Mail,
  Trash2,
  X,
  Loader2,
  Share2,
  FileText,
  IndianRupee,
  RefreshCw,
  MoreVertical,
  Edit2,
  Eye,
  Save,
} from 'lucide-react'
import { useRouter } from 'next/navigation'
import {
  COMPANY_CONTACT_INFO,
  computeInvoiceSummary,
  DEFAULT_INVOICE_TERMS,
  formatCurrency,
  formatDateShort,
  formatDateTimeIST,
  PAYMENT_METHOD_LABELS,
  roundMoney,
  type InvoiceEffectiveStatus,
  type InvoiceRecord,
} from '@/lib/invoices'
import {
  createInvoice,
  deleteInvoice,
  deleteInvoicesBulk,
  deleteInvoicePayment,
  getInvoices,
  recordManualPayment,
  searchLeadsForInvoice,
  updateInvoice,
  updateInvoiceSettings,
  type LeadSearchResult,
} from './actions'

type Profile = {
  id: string
  email: string
  full_name?: string | null
  role: string
}

type Pipeline = {
  id: string
  name: string
}

type Stage = {
  id: string
  pipeline_id: string
  name: string
  order_index: number
}

type SplitRowDraft = {
  id: string
  label: string
  amount: string
  due_date: string
}

function addDaysToDateString(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number)
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days))
  return dt.toISOString().slice(0, 10)
}

function StatusBadge({ status }: { status: InvoiceEffectiveStatus }) {
  const styles: Record<InvoiceEffectiveStatus, { label: string; cls: string }> = {
    paid: {
      label: 'Paid',
      cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800',
    },
    partially_paid: {
      label: 'Partially Paid',
      cls: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:border-amber-800',
    },
    unpaid: {
      label: 'Unpaid',
      cls: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    },
    overdue: {
      label: 'Overdue',
      cls: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:border-orange-800',
    },
    expired: {
      label: 'Expired',
      cls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/50 dark:text-red-300 dark:border-red-800',
    },
    cancelled: {
      label: 'Cancelled',
      cls: 'bg-zinc-100 text-zinc-500 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:border-zinc-700',
    },
  }

  const item = styles[status] || styles.unpaid
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold border whitespace-nowrap ${item.cls}`}
    >
      {item.label}
    </span>
  )
}

export default function InvoicesClient({
  initialInvoices,
  users,
  pipelines,
  stages,
  isAdmin,
  currentUserId,
  razorpayConfigured,
  schemaMissing = false,
  schemaErrorMessage,
  todayDateStr,
}: {
  initialInvoices: InvoiceRecord[]
  users: Profile[]
  pipelines: Pipeline[]
  stages: Stage[]
  isAdmin: boolean
  currentUserId: string
  razorpayConfigured: boolean
  schemaMissing?: boolean
  schemaErrorMessage?: string
  todayDateStr: string
}) {
  const router = useRouter()
  const [invoices, setInvoices] = useState<InvoiceRecord[]>(initialInvoices)
  const [prevInitialInvoices, setPrevInitialInvoices] = useState<InvoiceRecord[]>(initialInvoices)

  if (initialInvoices !== prevInitialInvoices) {
    setPrevInitialInvoices(initialInvoices)
    setInvoices(initialInvoices)
  }
  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'all' | InvoiceEffectiveStatus>('all')
  const [ownerFilter, setOwnerFilter] = useState<string>('all')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [isBulkDeleteOpen, setIsBulkDeleteOpen] = useState(false)
  const [isBulkDeleting, setIsBulkDeleting] = useState(false)

  // Detail, Edit & Manual Payment Modals
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<string | null>(null)
  const [paymentModalInvoiceId, setPaymentModalInvoiceId] = useState<string | null>(null)
  const [editingInvoiceId, setEditingInvoiceId] = useState<string | null>(null)
  const [actionMenu, setActionMenu] = useState<{
    invoice: InvoiceRecord
    top: number
    right: number
  } | null>(null)

  // Create Invoice Modal State
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [clientPhone, setClientPhone] = useState('')
  const [clientName, setClientName] = useState('')
  const [clientEmail, setClientEmail] = useState('')
  const [matchedLead, setMatchedLead] = useState<LeadSearchResult | null>(null)
  const [leadSearchResults, setLeadSearchResults] = useState<LeadSearchResult[]>([])
  const [hasSearchedPhone, setHasSearchedPhone] = useState(false)
  const [isSearchingLead, setIsSearchingLead] = useState(false)
  const [assignedTo, setAssignedTo] = useState(currentUserId)
  const [syncLeadOwner, setSyncLeadOwner] = useState(false)
  const [createNewLead, setCreateNewLead] = useState(false)
  const [newLeadPipelineId, setNewLeadPipelineId] = useState(pipelines[0]?.id || '')
  const [newLeadStageId, setNewLeadStageId] = useState(
    stages.find((s) => s.pipeline_id === pipelines[0]?.id)?.id || ''
  )

  const [totalAmount, setTotalAmount] = useState('')
  const [invoiceDate, setInvoiceDate] = useState(todayDateStr)
  const [dueDate, setDueDate] = useState(addDaysToDateString(todayDateStr, 7))
  const [isSplitPayment, setIsSplitPayment] = useState(false)
  const [splitRows, setSplitRows] = useState<SplitRowDraft[]>([
    { id: 'split-1', label: 'Part 1', amount: '', due_date: addDaysToDateString(todayDateStr, 2) },
    { id: 'split-2', label: 'Part 2', amount: '', due_date: addDaysToDateString(todayDateStr, 7) },
  ])
  const [expireAfterDueDate, setExpireAfterDueDate] = useState(false)
  const [termsAndConditions, setTermsAndConditions] = useState(DEFAULT_INVOICE_TERMS)

  const [formError, setFormError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Manual Payment Modal Form State
  const [manualAmount, setManualAmount] = useState('')
  const [manualMethod, setManualMethod] = useState('upi')
  const [manualRef, setManualRef] = useState('')
  const [manualNotes, setManualNotes] = useState('')
  const [manualDate, setManualDate] = useState(todayDateStr)
  const [manualError, setManualError] = useState<string | null>(null)
  const [isRecordingPayment, setIsRecordingPayment] = useState(false)

  // Schema Copy Toast
  const [copiedSql, setCopiedSql] = useState(false)

  const userMap = useMemo(() => {
    const map = new Map<string, Profile>()
    users.forEach((u) => map.set(u.id, u))
    return map
  }, [users])

  const pipelineMap = useMemo(() => {
    const map = new Map<string, string>()
    pipelines.forEach((p) => map.set(p.id, p.name))
    return map
  }, [pipelines])

  const getUserDisplayName = (id?: string | null) => {
    if (!id) return 'Unassigned'
    const u = userMap.get(id)
    if (!u) return 'Team Member'
    return u.full_name || u.email.split('@')[0]
  }

  const enrichedInvoices = useMemo(() => {
    return invoices.map((inv) => ({
      invoice: inv,
      summary: computeInvoiceSummary(inv, todayDateStr),
    }))
  }, [invoices, todayDateStr])

  const stats = useMemo(() => {
    let totalInvoiced = 0
    let totalCollected = 0
    let totalPending = 0
    let overdueCount = 0
    let overdueAmount = 0

    for (const { invoice, summary } of enrichedInvoices) {
      if (summary.effectiveStatus === 'cancelled') continue
      totalInvoiced += summary.totalAmount
      totalCollected += summary.amountPaid
      totalPending += summary.remainingAmount
      if (summary.effectiveStatus === 'overdue' || summary.effectiveStatus === 'expired') {
        overdueCount += 1
        overdueAmount += summary.remainingAmount
      }
      void invoice
    }

    return {
      totalInvoiced: roundMoney(totalInvoiced),
      totalCollected: roundMoney(totalCollected),
      totalPending: roundMoney(totalPending),
      overdueCount,
      overdueAmount: roundMoney(overdueAmount),
    }
  }, [enrichedInvoices])

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: enrichedInvoices.length,
      unpaid: 0,
      partially_paid: 0,
      paid: 0,
      overdue: 0,
      expired: 0,
      cancelled: 0,
    }
    for (const { summary } of enrichedInvoices) {
      counts[summary.effectiveStatus] = (counts[summary.effectiveStatus] || 0) + 1
    }
    return counts
  }, [enrichedInvoices])

  const filteredInvoices = useMemo(() => {
    return enrichedInvoices.filter(({ invoice, summary }) => {
      if (statusFilter !== 'all' && summary.effectiveStatus !== statusFilter) return false
      if (isAdmin && ownerFilter !== 'all') {
        if (ownerFilter === 'unassigned' && invoice.assigned_to) return false
        if (ownerFilter !== 'unassigned' && invoice.assigned_to !== ownerFilter) return false
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim()
        const hay = [
          invoice.invoice_number,
          invoice.title,
          invoice.client_name,
          invoice.client_phone,
          invoice.client_email || '',
        ]
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [enrichedInvoices, statusFilter, isAdmin, ownerFilter, searchQuery])

  const selectedInvoiceEntry = useMemo(
    () => enrichedInvoices.find((item) => item.invoice.id === selectedInvoiceId) || null,
    [enrichedInvoices, selectedInvoiceId]
  )

  const paymentModalEntry = useMemo(
    () => enrichedInvoices.find((item) => item.invoice.id === paymentModalInvoiceId) || null,
    [enrichedInvoices, paymentModalInvoiceId]
  )

  const splitAllocationSummary = useMemo(() => {
    const targetTotal = roundMoney(Number(totalAmount) || 0)
    const allocatedTotal = roundMoney(
      splitRows.reduce((acc, row) => acc + (Number(row.amount) || 0), 0)
    )
    const difference = roundMoney(targetTotal - allocatedTotal)
    const isExactMatch = targetTotal > 0 && Math.abs(difference) <= 0.01
    return { targetTotal, allocatedTotal, difference, isExactMatch }
  }, [totalAmount, splitRows])

  const editingInvoice = useMemo(
    () => invoices.find((inv) => inv.id === editingInvoiceId) || null,
    [invoices, editingInvoiceId]
  )

  // Live split validation feedback inside Create/Edit Modal
  const createDateValidationError = useMemo(() => {
    const targetTotal = Number(totalAmount) || 0
    if (editingInvoice && targetTotal > 0 && targetTotal < Number(editingInvoice.amount_paid) - 0.01) {
      return `Total amount cannot be less than already paid amount (${formatCurrency(Number(editingInvoice.amount_paid))}).`
    }
    if (invoiceDate && dueDate && dueDate < invoiceDate) {
      return 'Final due date cannot be earlier than the invoice date.'
    }
    if (isSplitPayment) {
      if (splitRows.length < 2) {
        return 'Split payment requires at least 2 installments.'
      }
      for (let i = 0; i < splitRows.length; i++) {
        const row = splitRows[i]
        const amt = Number(row.amount) || 0
        if (splitAllocationSummary.targetTotal > 0 && amt <= 0) {
          return `${row.label || `Part ${i + 1}`} amount must be greater than ₹0.`
        }
        if (!row.due_date) {
          return `Please choose a due date for ${row.label || `Part ${i + 1}`}.`
        }
        if (row.due_date < invoiceDate) {
          return `${row.label || `Part ${i + 1}`} due date cannot be earlier than the invoice date.`
        }
        if (i < splitRows.length - 1 && row.due_date >= dueDate) {
          return `${row.label || `Part ${i + 1}`} due date must be strictly before the Final Due Date (${formatDateShort(dueDate)}).`
        }
        if (row.due_date > dueDate) {
          return `${row.label || `Part ${i + 1}`} due date cannot be after the Final Due Date.`
        }
      }
      if (splitAllocationSummary.targetTotal > 0 && !splitAllocationSummary.isExactMatch) {
        if (splitAllocationSummary.difference > 0) {
          return `Split amounts total ${formatCurrency(splitAllocationSummary.allocatedTotal)} — add ${formatCurrency(splitAllocationSummary.difference)} more to match the main Total Amount (${formatCurrency(splitAllocationSummary.targetTotal)}).`
        }
        return `Split amounts total ${formatCurrency(splitAllocationSummary.allocatedTotal)} — exceeds main Total Amount (${formatCurrency(splitAllocationSummary.targetTotal)}) by ${formatCurrency(Math.abs(splitAllocationSummary.difference))}.`
      }
    }
    return null
  }, [editingInvoice, totalAmount, invoiceDate, dueDate, isSplitPayment, splitRows, splitAllocationSummary])

  const getPublicPayUrl = (shareToken: string) => {
    if (typeof window === 'undefined') return `/pay/${shareToken}`
    return `${window.location.origin}/pay/${shareToken}`
  }

  const copyShareLink = async (invoice: InvoiceRecord) => {
    const url = getPublicPayUrl(invoice.share_token)
    try {
      await navigator.clipboard.writeText(url)
      setCopiedId(invoice.id)
      setTimeout(() => setCopiedId((prev) => (prev === invoice.id ? null : prev)), 2000)
    } catch {
      alert(`Copy link: ${url}`)
    }
  }

  const shareOnWhatsApp = (invoice: InvoiceRecord) => {
    const summary = computeInvoiceSummary(invoice, todayDateStr)
    const link = getPublicPayUrl(invoice.share_token)
    const cleanDigits = invoice.client_phone.replace(/\D/g, '')
    const waPhone = cleanDigits.length === 10 ? `91${cleanDigits}` : cleanDigits
    const text = `Hi ${invoice.client_name},\n\nHere is your invoice *${invoice.invoice_number}* for *${invoice.title}*.\nTotal Amount: ${formatCurrency(summary.totalAmount)}\nRemaining Due: ${formatCurrency(summary.remainingAmount)}\nDue Date: ${formatDateShort(invoice.due_date)}\n\nView invoice, pay securely via Razorpay, or download your receipt on this live link:\n${link}`
    const waUrl = `https://wa.me/${waPhone}?text=${encodeURIComponent(text)}`
    window.open(waUrl, '_blank', 'noopener,noreferrer')
  }

  const resetCreateForm = () => {
    setEditingInvoiceId(null)
    setTitle('')
    setDescription('')
    setClientPhone('')
    setClientName('')
    setClientEmail('')
    setMatchedLead(null)
    setLeadSearchResults([])
    setHasSearchedPhone(false)
    setAssignedTo(currentUserId)
    setSyncLeadOwner(false)
    setCreateNewLead(false)
    setTotalAmount('')
    setInvoiceDate(todayDateStr)
    setDueDate(addDaysToDateString(todayDateStr, 7))
    setIsSplitPayment(false)
    setSplitRows([
      { id: 'split-1', label: 'Part 1', amount: '', due_date: addDaysToDateString(todayDateStr, 2) },
      { id: 'split-2', label: 'Part 2', amount: '', due_date: addDaysToDateString(todayDateStr, 7) },
    ])
    setExpireAfterDueDate(false)
    setTermsAndConditions(DEFAULT_INVOICE_TERMS)
    setFormError(null)
  }

  const applySelectedLead = (lead: LeadSearchResult) => {
    setMatchedLead(lead)
    setClientName(lead.name)
    if (lead.phone) setClientPhone(lead.phone)
    if (lead.email) setClientEmail(lead.email)
    if (lead.assigned_to) {
      setAssignedTo(lead.assigned_to)
    }
    setCreateNewLead(false)
    setLeadSearchResults([])
  }

  const handlePhoneOrLeadLookupChange = (value: string) => {
    setClientPhone(value)
    // Clear matched lead if phone changes significantly
    if (matchedLead && matchedLead.phone !== value) {
      setMatchedLead(null)
    }

    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current)

    const trimmed = value.trim()
    if (trimmed.length < 3) {
      setLeadSearchResults([])
      setHasSearchedPhone(false)
      return
    }

    searchDebounceRef.current = setTimeout(async () => {
      setIsSearchingLead(true)
      const res = await searchLeadsForInvoice(trimmed)
      setIsSearchingLead(false)
      setHasSearchedPhone(true)
      const results = res.leads || []
      setLeadSearchResults(results)

      // Auto-select if exact normalized 10-digit phone match is unique
      const inputDigits = trimmed.replace(/\D/g, '').slice(-10)
      if (inputDigits.length >= 10) {
        const exactMatches = results.filter(
          (l) => (l.phone || '').replace(/\D/g, '').slice(-10) === inputDigits
        )
        if (exactMatches.length === 1) {
          applySelectedLead(exactMatches[0])
        }
      }
    }, 250)
  }

  const openEditInvoiceModal = (invoice: InvoiceRecord) => {
    const summary = computeInvoiceSummary(invoice, todayDateStr)
    setEditingInvoiceId(invoice.id)
    setTitle(invoice.title)
    setDescription(invoice.description || '')
    setClientPhone(invoice.client_phone)
    setClientName(invoice.client_name)
    setClientEmail(invoice.client_email || '')
    setMatchedLead(
      invoice.lead_id
        ? {
            id: invoice.lead_id,
            name: invoice.client_name,
            phone: invoice.client_phone,
            email: invoice.client_email || null,
            assigned_to: invoice.assigned_to || null,
            pipeline_id: '',
            stage_id: '',
          }
        : null
    )
    setLeadSearchResults([])
    setHasSearchedPhone(false)
    setAssignedTo(invoice.assigned_to || currentUserId)
    setSyncLeadOwner(false)
    setCreateNewLead(false)
    setTotalAmount(String(invoice.total_amount))
    setInvoiceDate(invoice.invoice_date)
    setDueDate(invoice.due_date)
    setIsSplitPayment(invoice.is_split_payment)
    if (invoice.is_split_payment && summary.splits.length > 0) {
      setSplitRows(
        summary.splits.map((s, idx) => ({
          id: `edit-split-${idx}-${s.installment_number}`,
          label: s.label || `Part ${idx + 1}`,
          amount: String(s.amount),
          due_date: s.due_date,
        }))
      )
    } else {
      setSplitRows([
        { id: 'split-1', label: 'Part 1', amount: '', due_date: addDaysToDateString(invoice.invoice_date, 2) },
        { id: 'split-2', label: 'Part 2', amount: '', due_date: invoice.due_date },
      ])
    }
    setExpireAfterDueDate(invoice.expire_after_due_date)
    setTermsAndConditions(invoice.terms_and_conditions || '')
    setFormError(null)
    setActionMenu(null)
    setIsCreateOpen(true)
  }

  const openActionMenu = (e: React.MouseEvent<HTMLButtonElement>, invoice: InvoiceRecord) => {
    e.stopPropagation()
    if (actionMenu?.invoice.id === invoice.id) {
      setActionMenu(null)
      return
    }
    const rect = e.currentTarget.getBoundingClientRect()
    const menuHeight = 250
    const openUpwards = window.innerHeight - rect.bottom < menuHeight
    setActionMenu({
      invoice,
      top: openUpwards ? Math.max(12, rect.top - menuHeight) : rect.bottom + 6,
      right: Math.max(12, window.innerWidth - rect.right),
    })
  }

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setFormError(null)

    if (createDateValidationError) {
      setFormError(createDateValidationError)
      return
    }

    setIsSubmitting(true)
    const payload = {
      title,
      description,
      client_name: clientName,
      client_phone: clientPhone,
      client_email: clientEmail,
      total_amount: Number(totalAmount),
      invoice_date: invoiceDate,
      due_date: dueDate,
      is_split_payment: isSplitPayment,
      splits: isSplitPayment
        ? splitRows.map((r, idx) => ({
            label: r.label.trim() || `Part ${idx + 1}`,
            amount: Number(r.amount),
            due_date: r.due_date,
          }))
        : undefined,
      expire_after_due_date: expireAfterDueDate,
      terms_and_conditions: termsAndConditions,
      lead_id: matchedLead?.id || null,
      assigned_to: assignedTo || null,
      create_new_lead: !matchedLead && createNewLead,
      new_lead_pipeline_id: newLeadPipelineId,
      new_lead_stage_id: newLeadStageId,
      sync_lead_owner: syncLeadOwner,
    }

    const res = editingInvoiceId
      ? await updateInvoice({ ...payload, invoiceId: editingInvoiceId })
      : await createInvoice(payload)

    setIsSubmitting(false)

    if (res.error || !res.invoice) {
      setFormError(res.error || (editingInvoiceId ? 'Could not update invoice' : 'Could not create invoice'))
      return
    }

    if (editingInvoiceId) {
      setInvoices((prev) =>
        prev.map((inv) => (inv.id === res.invoice!.id ? res.invoice! : inv))
      )
    } else {
      setInvoices((prev) => [res.invoice!, ...prev])
      setSelectedInvoiceId(res.invoice.id)
    }
    setIsCreateOpen(false)
    resetCreateForm()
    router.refresh()
  }

  const divideTotalEqually = (rows: SplitRowDraft[], targetTotal: number): SplitRowDraft[] => {
    if (rows.length === 0 || targetTotal <= 0) return rows
    const each = Math.floor((targetTotal / rows.length) * 100) / 100
    let running = 0
    return rows.map((row, idx) => {
      if (idx === rows.length - 1) {
        return { ...row, amount: String(roundMoney(targetTotal - running)) }
      }
      running = roundMoney(running + each)
      return { ...row, amount: String(each) }
    })
  }

  const handleAddSplitRow = () => {
    const nextIdx = splitRows.length + 1
    const unallocated = Math.max(0, splitAllocationSummary.difference)
    const lastPrevIdx = splitRows.length - 1
    const updatedPrev = splitRows.map((r, idx) => {
      // If previous last split was sitting on Final Due Date, shift it back by 1 day if possible
      if (idx === lastPrevIdx && r.due_date === dueDate && dueDate > invoiceDate) {
        const shifted = addDaysToDateString(dueDate, -1)
        return { ...r, due_date: shifted >= invoiceDate ? shifted : invoiceDate }
      }
      return r
    })
    setSplitRows([
      ...updatedPrev,
      {
        id: `split-${Date.now()}-${nextIdx}`,
        label: `Part ${nextIdx}`,
        amount: unallocated > 0 ? String(unallocated) : '',
        due_date: dueDate,
      },
    ])
  }

  const handleRemoveSplitRow = (id: string) => {
    if (splitRows.length <= 2) return
    const filtered = splitRows
      .filter((r) => r.id !== id)
      .map((r, idx) => ({
        ...r,
        label: /^Part \d+$/.test(r.label.trim()) ? `Part ${idx + 1}` : r.label,
      }))
    setSplitRows(filtered)
  }

  const handleUpdateSplitRow = (
    id: string,
    field: 'label' | 'amount' | 'due_date',
    value: string
  ) => {
    setSplitRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)))
  }

  const handleAutoAdjustLastSplit = () => {
    const target = roundMoney(Number(totalAmount) || 0)
    if (target <= 0 || splitRows.length === 0) return
    const otherSum = roundMoney(
      splitRows.slice(0, -1).reduce((acc, r) => acc + (Number(r.amount) || 0), 0)
    )
    const remaining = roundMoney(Math.max(0, target - otherSum))
    setSplitRows((prev) =>
      prev.map((r, idx) => (idx === prev.length - 1 ? { ...r, amount: String(remaining) } : r))
    )
  }

  const openManualPaymentModal = (invoice: InvoiceRecord) => {
    const summary = computeInvoiceSummary(invoice, todayDateStr)
    const defaultAmt =
      summary.nextInstallmentAmount > 0 ? summary.nextInstallmentAmount : summary.remainingAmount
    setPaymentModalInvoiceId(invoice.id)
    setManualAmount(defaultAmt > 0 ? String(defaultAmt) : '')
    setManualMethod('upi')
    setManualRef('')
    setManualNotes('')
    setManualDate(todayDateStr)
    setManualError(null)
  }

  const handleManualPaymentSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!paymentModalInvoiceId) return
    setManualError(null)
    setIsRecordingPayment(true)

    const res = await recordManualPayment({
      invoiceId: paymentModalInvoiceId,
      amount: Number(manualAmount),
      paymentMethod: manualMethod,
      referenceNumber: manualRef,
      notes: manualNotes,
      paidAt: manualDate,
    })

    setIsRecordingPayment(false)
    if (res.error || !res.invoice) {
      setManualError(res.error || 'Failed to record payment')
      return
    }

    setInvoices((prev) => prev.map((inv) => (inv.id === res.invoice!.id ? res.invoice! : inv)))
    setPaymentModalInvoiceId(null)
    router.refresh()
  }

  const handleUpdateInvoiceSettings = async (
    invoiceId: string,
    updates: Parameters<typeof updateInvoiceSettings>[0]
  ) => {
    const res = await updateInvoiceSettings({ ...updates, invoiceId })
    if (res.error || !res.invoice) {
      alert(res.error || 'Failed to update invoice')
      return
    }
    setInvoices((prev) => prev.map((inv) => (inv.id === res.invoice!.id ? res.invoice! : inv)))
    router.refresh()
  }

  const handleDeletePayment = async (paymentId: string) => {
    if (!confirm('Remove this recorded payment entry? Remaining balance will be recalculated.')) {
      return
    }
    const res = await deleteInvoicePayment(paymentId)
    if (res.error || !res.invoice) {
      alert(res.error || 'Failed to remove payment')
      return
    }
    setInvoices((prev) => prev.map((inv) => (inv.id === res.invoice!.id ? res.invoice! : inv)))
    router.refresh()
  }

  const handleDeleteInvoice = async (invoiceId: string) => {
    if (!confirm('Permanently delete this invoice and all its receipts?')) return
    const res = await deleteInvoice(invoiceId)
    if (res.error) {
      alert(res.error)
      return
    }
    setInvoices((prev) => prev.filter((inv) => inv.id !== invoiceId))
    setSelectedIds((prev) => {
      const next = new Set(prev)
      next.delete(invoiceId)
      return next
    })
    if (selectedInvoiceId === invoiceId) setSelectedInvoiceId(null)
    router.refresh()
  }

  const toggleSelectInvoice = (invoiceId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(invoiceId)
      else next.delete(invoiceId)
      return next
    })
  }

  const allFilteredSelected =
    filteredInvoices.length > 0 && filteredInvoices.every(({ invoice }) => selectedIds.has(invoice.id))
  const someFilteredSelected =
    filteredInvoices.some(({ invoice }) => selectedIds.has(invoice.id)) && !allFilteredSelected

  const toggleSelectAllFiltered = (checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) {
        filteredInvoices.forEach(({ invoice }) => next.add(invoice.id))
      } else {
        filteredInvoices.forEach(({ invoice }) => next.delete(invoice.id))
      }
      return next
    })
  }

  const handleBulkDeleteConfirm = async () => {
    const idsToDelete = Array.from(selectedIds)
    if (idsToDelete.length === 0) return

    setIsBulkDeleting(true)
    const res = await deleteInvoicesBulk(idsToDelete)
    setIsBulkDeleting(false)

    if (res.error) {
      alert(res.error)
      return
    }

    const deletedSet = new Set(idsToDelete)
    setInvoices((prev) => prev.filter((inv) => !deletedSet.has(inv.id)))
    setSelectedIds(new Set())
    if (selectedInvoiceId && deletedSet.has(selectedInvoiceId)) {
      setSelectedInvoiceId(null)
    }
    setIsBulkDeleteOpen(false)
    router.refresh()
  }

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true)
    try {
      const res = await getInvoices()
      if (res.invoices) {
        setInvoices(res.invoices)
      }
      router.refresh()
    } finally {
      setIsRefreshing(false)
    }
  }, [router])

  useEffect(() => {
    if (schemaMissing) return

    const supabase = createClient()
    const channel = supabase
      .channel('invoices_live_updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoices' }, () => {
        void handleRefresh()
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'invoice_payments' }, () => {
        void handleRefresh()
      })
      .subscribe()

    const onFocus = () => {
      void handleRefresh()
    }
    window.addEventListener('focus', onFocus)

    return () => {
      window.removeEventListener('focus', onFocus)
      supabase.removeChannel(channel)
    }
  }, [schemaMissing, handleRefresh])

  // If DB table hasn't been created in Supabase yet
  if (schemaMissing) {
    const sqlSnippet = `-- Run invoices_schema.sql from project root in your Supabase SQL Editor`
    return (
      <div className="max-w-3xl mx-auto mt-6 bg-white dark:bg-slate-900 rounded-2xl border border-amber-200 dark:border-amber-800 p-6 shadow-sm">
        <div className="flex items-start gap-4">
          <div className="p-3 bg-amber-100 dark:bg-amber-900/40 text-amber-600 rounded-xl shrink-0">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-xl font-bold text-slate-900 dark:text-white">
              Invoices Database Setup Required
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
              The <code className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 rounded">invoices</code>{' '}
              and <code className="px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 rounded">invoice_payments</code>{' '}
              tables do not exist in your Supabase project yet.
            </p>
            {schemaErrorMessage && (
              <p className="text-xs text-red-600 mt-2 font-mono bg-red-50 dark:bg-red-950/30 p-2 rounded">
                {schemaErrorMessage}
              </p>
            )}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button
                onClick={async () => {
                  await navigator.clipboard.writeText(sqlSnippet)
                  setCopiedSql(true)
                  setTimeout(() => setCopiedSql(false), 2000)
                }}
                className="inline-flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-medium rounded-lg cursor-pointer"
              >
                {copiedSql ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                Open & Run invoices_schema.sql in Supabase SQL Editor
              </button>
              <button
                onClick={() => window.location.reload()}
                className="inline-flex items-center gap-2 px-4 py-2 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-sm font-medium rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" /> Refresh Page
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-5 w-full min-w-0 max-w-full pb-20 md:pb-6">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 dark:text-white flex items-center gap-2.5">
            <Receipt className="w-6 h-6 text-indigo-600" />
            Invoices & Razorpay Payments
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Create split or full invoices, match CRM leads by mobile number, share live payment links & receipts.
          </p>
        </div>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <button
            onClick={handleRefresh}
            className="p-2 text-slate-500 hover:text-indigo-600 border border-slate-200 dark:border-slate-700 rounded-lg hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors cursor-pointer"
            title="Refresh invoices"
          >
            <RefreshCw className={`w-4 h-4 ${isRefreshing ? 'animate-spin text-indigo-600' : ''}`} />
          </button>
          <button
            onClick={() => {
              resetCreateForm()
              setIsCreateOpen(true)
            }}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold rounded-lg shadow-sm transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" /> New Invoice
          </button>
        </div>
      </div>

      {/* Razorpay Config Warning if env vars aren't set yet */}
      {!razorpayConfigured && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-xl p-3.5 flex items-start gap-3 text-xs sm:text-sm text-amber-800 dark:text-amber-300">
          <AlertTriangle className="w-5 h-5 shrink-0 text-amber-600 mt-0.5" />
          <div>
            <span className="font-semibold">Razorpay API Keys Not Configured:</span> Add{' '}
            <code className="px-1 py-0.5 bg-amber-100 dark:bg-amber-900/60 rounded font-mono text-xs">
              RAZORPAY_KEY_ID
            </code>{' '}
            and{' '}
            <code className="px-1 py-0.5 bg-amber-100 dark:bg-amber-900/60 rounded font-mono text-xs">
              RAZORPAY_KEY_SECRET
            </code>{' '}
            to <code className="font-mono text-xs">.env.local</code> to activate live online payments. Invoice creation, shareable links, and manual payment recording work immediately.
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Invoiced</span>
            <IndianRupee className="w-4 h-4 text-indigo-500" />
          </div>
          <p className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
            {formatCurrency(stats.totalInvoiced)}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">{invoices.length} total invoices</p>
        </div>

        <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Collected</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-500" />
          </div>
          <p className="text-lg sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {formatCurrency(stats.totalCollected)}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            {statusCounts.paid} paid • {statusCounts.partially_paid} partial
          </p>
        </div>

        <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Pending Receivable</span>
            <Clock className="w-4 h-4 text-amber-500" />
          </div>
          <p className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
            {formatCurrency(stats.totalPending)}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">Across open invoices</p>
        </div>

        <div className="bg-white dark:bg-slate-900 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Overdue / Expired</span>
            <AlertTriangle className="w-4 h-4 text-red-500" />
          </div>
          <p className="text-lg sm:text-2xl font-bold text-red-600 dark:text-red-400 mt-1">
            {formatCurrency(stats.overdueAmount)}
          </p>
          <p className="text-[11px] text-slate-400 mt-0.5">
            {stats.overdueCount} past due ({statusCounts.expired} expired)
          </p>
        </div>
      </div>

      {/* Filters & Search Bar */}
      <div className="bg-white dark:bg-slate-900 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none">
          {(
            [
              { key: 'all', label: 'All' },
              { key: 'unpaid', label: 'Unpaid' },
              { key: 'partially_paid', label: 'Partially Paid' },
              { key: 'paid', label: 'Paid' },
              { key: 'overdue', label: 'Overdue' },
              { key: 'expired', label: 'Expired' },
              { key: 'cancelled', label: 'Cancelled' },
            ] as const
          ).map((tab) => {
            const active = statusFilter === tab.key
            return (
              <button
                key={tab.key}
                onClick={() => setStatusFilter(tab.key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer flex items-center gap-1.5 ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.5 rounded-full text-[10px] ${
                    active ? 'bg-indigo-500 text-white' : 'bg-white dark:bg-slate-700 text-slate-500'
                  }`}
                >
                  {statusCounts[tab.key] || 0}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search invoice #, title, client name, phone..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg focus:ring-2 focus:ring-indigo-500/50"
            />
          </div>

          {isAdmin && (
            <select
              value={ownerFilter}
              onChange={(e) => setOwnerFilter(e.target.value)}
              className="px-3 py-2 text-sm bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-200"
            >
              <option value="all">Owner: All Team Members</option>
              <option value="unassigned">Owner: Unassigned</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.full_name || u.email.split('@')[0]}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Bulk Selection Action Bar */}
      {selectedIds.size > 0 && (
        <div className="bg-slate-900 dark:bg-slate-800 text-white px-4 py-3 rounded-xl shadow-md flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-sm">
            <span className="inline-flex items-center justify-center px-2.5 py-0.5 rounded-full bg-indigo-500 text-white text-xs font-bold">
              {selectedIds.size}
            </span>
            <span className="font-medium">
              invoice{selectedIds.size === 1 ? '' : 's'} selected
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="px-3 py-1.5 rounded-lg border border-slate-600 text-slate-200 hover:bg-slate-700 text-xs font-medium cursor-pointer"
            >
              Clear Selection
            </button>
            <button
              type="button"
              onClick={() => setIsBulkDeleteOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete Selected ({selectedIds.size})
            </button>
          </div>
        </div>
      )}

      {/* Invoices List — Desktop Table */}
      <div className="hidden md:block bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    aria-label="Select all filtered invoices"
                    checked={allFilteredSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someFilteredSelected
                    }}
                    onChange={(e) => toggleSelectAllFiltered(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer"
                  />
                </th>
                <th className="py-3 px-4">Invoice</th>
                <th className="py-3 px-4">Client & Lead</th>
                <th className="py-3 px-4">Payment Owner</th>
                <th className="py-3 px-4">Amount & Progress</th>
                <th className="py-3 px-4">Dates</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {filteredInvoices.map(({ invoice, summary }) => (
                <tr
                  key={invoice.id}
                  onClick={() => setSelectedInvoiceId(invoice.id)}
                  className={`hover:bg-slate-50/80 dark:hover:bg-slate-800/40 transition-colors cursor-pointer ${
                    selectedIds.has(invoice.id) ? 'bg-indigo-50/50 dark:bg-indigo-950/20' : ''
                  }`}
                >
                  <td
                    className="py-3.5 pl-4 pr-2 align-top"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      aria-label={`Select invoice ${invoice.invoice_number}`}
                      checked={selectedIds.has(invoice.id)}
                      onChange={(e) => toggleSelectInvoice(invoice.id, e.target.checked)}
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4 mt-0.5 cursor-pointer"
                    />
                  </td>
                  <td className="py-3.5 px-4 align-top">
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {invoice.title}
                    </div>
                    <div className="text-xs text-slate-500 font-mono mt-0.5 flex items-center gap-1.5 flex-wrap">
                      <span>{invoice.invoice_number}</span>
                      {invoice.is_split_payment && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-950/60 text-indigo-600 dark:text-indigo-300 text-[10px] font-sans font-semibold">
                          <Split className="w-2.5 h-2.5" /> Split ({summary.splits.length}x)
                        </span>
                      )}
                      {invoice.expire_after_due_date && (
                        <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 text-[10px] font-sans">
                          Auto-Expires
                        </span>
                      )}
                    </div>
                  </td>

                  <td className="py-3.5 px-4 align-top">
                    <div className="font-medium text-slate-800 dark:text-slate-200">
                      {invoice.client_name}
                    </div>
                    <div className="text-xs text-slate-500 flex items-center gap-1 mt-0.5">
                      <Phone className="w-3 h-3 text-emerald-600" />
                      {invoice.client_phone}
                    </div>
                    {invoice.lead_id && (
                      <span className="inline-block mt-1 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        Linked CRM Lead
                      </span>
                    )}
                  </td>

                  <td className="py-3.5 px-4 align-top">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-2.5 py-1 rounded-md">
                      <UserCheck className="w-3.5 h-3.5 text-indigo-500" />
                      {getUserDisplayName(invoice.assigned_to)}
                    </span>
                  </td>

                  <td className="py-3.5 px-4 align-top min-w-[170px]">
                    <div className="font-bold text-slate-900 dark:text-white">
                      {formatCurrency(summary.totalAmount)}
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5">
                      Paid:{' '}
                      <span className="text-emerald-600 font-semibold">
                        {formatCurrency(summary.amountPaid)}
                      </span>{' '}
                      • Due:{' '}
                      <span className="text-slate-700 dark:text-slate-300 font-semibold">
                        {formatCurrency(summary.remainingAmount)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full mt-1.5 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          summary.effectiveStatus === 'paid'
                            ? 'bg-emerald-500'
                            : summary.effectiveStatus === 'overdue' ||
                                summary.effectiveStatus === 'expired'
                              ? 'bg-orange-500'
                              : 'bg-indigo-600'
                        }`}
                        style={{ width: `${summary.progressPercent}%` }}
                      />
                    </div>
                  </td>

                  <td className="py-3.5 px-4 align-top text-xs text-slate-600 dark:text-slate-400">
                    <div>Issued: {formatDateShort(invoice.invoice_date)}</div>
                    <div className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
                      Due: {formatDateShort(invoice.due_date)}
                    </div>
                    {invoice.is_split_payment && invoice.split_due_date && (
                      <div className="text-[11px] text-indigo-600 dark:text-indigo-400 mt-0.5">
                        Part 1 Due: {formatDateShort(invoice.split_due_date)}
                      </div>
                    )}
                  </td>

                  <td className="py-3.5 px-4 align-top">
                    <StatusBadge status={summary.effectiveStatus} />
                    {(invoice.invoice_payments?.length || 0) > 0 && (
                      <div className="text-[11px] text-slate-400 mt-1">
                        {invoice.invoice_payments!.length} receipt(s)
                      </div>
                    )}
                  </td>

                  <td
                    className="py-3.5 px-4 align-top text-right"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => copyShareLink(invoice)}
                        title="Copy live payment & receipt link"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium cursor-pointer"
                      >
                        {copiedId === invoice.id ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" /> Copy Link
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={(e) => openActionMenu(e, invoice)}
                        title="More actions"
                        aria-label={`More actions for ${invoice.invoice_number}`}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        <MoreVertical className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredInvoices.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500 text-sm">
                    No invoices match your filter. Click &ldquo;New Invoice&rdquo; to create one.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Invoices List — Mobile Cards */}
      <div className="md:hidden flex flex-col gap-3">
        {filteredInvoices.map(({ invoice, summary }) => (
          <div
            key={invoice.id}
            onClick={() => setSelectedInvoiceId(invoice.id)}
            className={`bg-white dark:bg-slate-900 p-4 rounded-xl border shadow-sm flex flex-col gap-2.5 cursor-pointer ${
              selectedIds.has(invoice.id)
                ? 'border-indigo-400 bg-indigo-50/30 dark:bg-indigo-950/20'
                : 'border-slate-200 dark:border-slate-800'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="pt-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                  <input
                    type="checkbox"
                    aria-label={`Select invoice ${invoice.invoice_number}`}
                    checked={selectedIds.has(invoice.id)}
                    onChange={(e) => toggleSelectInvoice(invoice.id, e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 w-4 h-4 cursor-pointer"
                  />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900 dark:text-white truncate">
                    {invoice.title}
                  </div>
                  <div className="text-xs text-slate-500 font-mono">{invoice.invoice_number}</div>
                </div>
              </div>
              <StatusBadge status={summary.effectiveStatus} />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                {invoice.client_name} ({invoice.client_phone})
              </span>
              <span className="shrink-0 ml-2">Owner: {getUserDisplayName(invoice.assigned_to)}</span>
            </div>

            <div className="bg-slate-50 dark:bg-slate-800/60 p-2.5 rounded-lg flex items-center justify-between text-xs">
              <div>
                <span className="text-slate-400">Total:</span>{' '}
                <span className="font-bold text-slate-900 dark:text-white">
                  {formatCurrency(summary.totalAmount)}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Paid:</span>{' '}
                <span className="font-semibold text-emerald-600">
                  {formatCurrency(summary.amountPaid)}
                </span>
              </div>
              <div>
                <span className="text-slate-400">Due:</span>{' '}
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {formatCurrency(summary.remainingAmount)}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Due: {formatDateShort(invoice.due_date)}</span>
              {invoice.is_split_payment && (
                <span className="text-indigo-600 font-medium">
                  Split 1 Due: {formatDateShort(invoice.split_due_date)}
                </span>
              )}
            </div>

            <div
              className="flex items-center gap-2 pt-2 border-t border-slate-100 dark:border-slate-800"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => copyShareLink(invoice)}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300"
              >
                {copiedId === invoice.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" /> Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" /> Copy Link
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={(e) => openActionMenu(e, invoice)}
                title="More actions"
                aria-label={`More actions for ${invoice.invoice_number}`}
                className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
            </div>
          </div>
        ))}
        {filteredInvoices.length === 0 && (
          <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 p-8 text-center text-sm text-slate-500">
            No invoices found.
          </div>
        )}
      </div>

      {/* ============================================================ */}
      {/* MODAL 1: CREATE OR EDIT INVOICE                              */}
      {/* ============================================================ */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-2xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Receipt className="w-5 h-5 text-indigo-600" />
                  {editingInvoice
                    ? `Edit Invoice (${editingInvoice.invoice_number})`
                    : 'Create New Invoice'}
                </h2>
                <p className="text-xs text-slate-500">
                  {editingInvoice
                    ? 'Update invoice details, split schedule, due dates, expiry rule, or terms & conditions.'
                    : 'Lookup client by phone number in CRM, configure Razorpay split schedule, and share live link.'}
                </p>
              </div>
              <button
                onClick={() => {
                  setIsCreateOpen(false)
                  setEditingInvoiceId(null)
                }}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="overflow-y-auto p-5 space-y-5">
              {/* 1. Invoice Name */}
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-500 mb-1">
                    Invoice Name / Title *
                  </label>
                  <input
                    required
                    type="text"
                    placeholder="e.g., NEET PG Mentorship Package"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:ring-2 focus:ring-indigo-500/50"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                    Description / Service Details (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="Counseling session details or package deliverables..."
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm focus:ring-2 focus:ring-indigo-500/50"
                  />
                </div>
              </div>

              {/* 2. Phone Lookup & CRM Lead Assignment */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-800/30 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5" /> Client Phone Lookup & Lead Assignment
                  </span>
                  {isSearchingLead && (
                    <span className="text-xs text-slate-400 inline-flex items-center gap-1">
                      <Loader2 className="w-3 h-3 animate-spin" /> Searching CRM...
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="relative">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Client Phone Number *
                    </label>
                    <input
                      required
                      type="tel"
                      placeholder="Enter mobile number to search CRM..."
                      value={clientPhone}
                      onChange={(e) => handlePhoneOrLeadLookupChange(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:ring-2 focus:ring-indigo-500/50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Client Full Name *
                    </label>
                    <input
                      required
                      type="text"
                      placeholder="Client name"
                      value={clientName}
                      onChange={(e) => setClientName(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:ring-2 focus:ring-indigo-500/50"
                    />
                  </div>
                </div>

                {/* Matching CRM Lead Suggestions */}
                {leadSearchResults.length > 0 && !matchedLead && (
                  <div className="bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-800 rounded-lg divide-y divide-slate-100 dark:divide-slate-800 max-h-40 overflow-y-auto shadow-sm">
                    <div className="px-3 py-1.5 text-[11px] font-semibold text-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40">
                      Existing CRM Leads Found — Click to Link & Auto-Fill:
                    </div>
                    {leadSearchResults.map((lead) => (
                      <button
                        type="button"
                        key={lead.id}
                        onClick={() => applySelectedLead(lead)}
                        className="w-full text-left px-3 py-2 hover:bg-indigo-50/50 dark:hover:bg-slate-800 flex items-center justify-between gap-2 text-xs cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 dark:text-white truncate">
                            {lead.name}
                          </div>
                          <div className="text-slate-500">
                            {lead.phone || 'No phone'} • {pipelineMap.get(lead.pipeline_id) || 'CRM Lead'}
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] font-medium px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          Owner: {getUserDisplayName(lead.assigned_to)}
                        </span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Selected Matched Lead Banner */}
                {matchedLead && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 rounded-lg px-3 py-2 text-xs">
                    <div className="flex items-center gap-2 text-emerald-800 dark:text-emerald-300">
                      <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                      <span>
                        Matched CRM Lead: <strong>{matchedLead.name}</strong> (
                        {pipelineMap.get(matchedLead.pipeline_id) || 'Lead'}) • Current Owner:{' '}
                        <strong>{getUserDisplayName(matchedLead.assigned_to)}</strong>
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMatchedLead(null)}
                      className="text-emerald-700 dark:text-emerald-300 underline font-medium self-start sm:self-auto cursor-pointer"
                    >
                      Unlink
                    </button>
                  </div>
                )}

                {/* No CRM Lead Found -> Option to add as New Lead in CRM */}
                {!matchedLead && hasSearchedPhone && leadSearchResults.length === 0 && !isSearchingLead && (
                  <div className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-lg p-3 space-y-2.5 text-xs">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-amber-800 dark:text-amber-300 font-medium">
                        No existing lead found for &ldquo;{clientPhone}&rdquo;. Creating for a new client.
                      </span>
                      <label className="inline-flex items-center gap-2 font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={createNewLead}
                          onChange={(e) => setCreateNewLead(e.target.checked)}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                        />
                        Also save as New Lead in CRM
                      </label>
                    </div>

                    {createNewLead && (
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Pipeline
                          </label>
                          <select
                            value={newLeadPipelineId}
                            onChange={(e) => {
                              const pid = e.target.value
                              setNewLeadPipelineId(pid)
                              const firstStage = stages.find((s) => s.pipeline_id === pid)
                              setNewLeadStageId(firstStage?.id || '')
                            }}
                            className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 bg-white dark:bg-slate-900 text-xs"
                          >
                            {pipelines.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-slate-600 mb-1">
                            Stage
                          </label>
                          <select
                            value={newLeadStageId}
                            onChange={(e) => setNewLeadStageId(e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded-md border border-slate-300 bg-white dark:bg-slate-900 text-xs"
                          >
                            {stages
                              .filter((s) => s.pipeline_id === newLeadPipelineId)
                              .map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.name}
                                </option>
                              ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Client Email (Optional)
                    </label>
                    <input
                      type="email"
                      placeholder="client@example.com"
                      value={clientEmail}
                      onChange={(e) => setClientEmail(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:ring-2 focus:ring-indigo-500/50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                      Payment Owner (Assigned User)
                    </label>
                    <select
                      value={assignedTo}
                      onChange={(e) => setAssignedTo(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm focus:ring-2 focus:ring-indigo-500/50"
                    >
                      <option value="">-- Unassigned --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name || u.email.split('@')[0]} ({u.role})
                        </option>
                      ))}
                    </select>
                    {matchedLead && matchedLead.assigned_to !== assignedTo && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 mt-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncLeadOwner}
                          onChange={(e) => setSyncLeadOwner(e.target.checked)}
                          className="rounded border-slate-300 text-indigo-600"
                        />
                        Also update owner on matched CRM lead
                      </label>
                    )}
                  </div>
                </div>
              </div>

              {/* 3. Pricing, Dates & Split Payment */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Total Amount (₹ INR) *
                    </label>
                    <input
                      required
                      type="number"
                      min="1"
                      step="0.01"
                      placeholder="e.g., 25000"
                      value={totalAmount}
                      onChange={(e) => setTotalAmount(e.target.value)}
                      className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-semibold focus:ring-2 focus:ring-indigo-500/50"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Date of Invoice *
                    </label>
                    <input
                      required
                      type="date"
                      value={invoiceDate}
                      onChange={(e) => setInvoiceDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                      Final Due Date *
                    </label>
                    <input
                      required
                      type="date"
                      value={dueDate}
                      min={invoiceDate}
                      onChange={(e) => setDueDate(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                    />
                  </div>
                </div>

                {/* Split Payment Toggle */}
                <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-3">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <div>
                      <span className="text-sm font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                        <Split className="w-4 h-4 text-indigo-600" />
                        Enable Split Payment
                      </span>
                      <p className="text-xs text-slate-500">
                        Add custom split installments using the same live payment link. Split sum must match Total Amount.
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={isSplitPayment}
                      onChange={(e) => {
                        const checked = e.target.checked
                        setIsSplitPayment(checked)
                        if (checked) {
                          const hasAnyAmt = splitRows.some((r) => Number(r.amount) > 0)
                          const target = Number(totalAmount) || 0
                          if (!hasAnyAmt && target > 0) {
                            setSplitRows(divideTotalEqually(splitRows, target))
                          }
                        }
                      }}
                      className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                  </label>

                  {isSplitPayment && (
                    <div className="bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-800 rounded-xl p-3.5 space-y-3">
                      {/* Split Builder Toolbar */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
                          Custom Split Schedule ({splitRows.length} Parts)
                        </span>
                        <div className="flex items-center gap-2">
                          {Number(totalAmount) > 0 && (
                            <button
                              type="button"
                              onClick={() =>
                                setSplitRows((prev) =>
                                  divideTotalEqually(prev, roundMoney(Number(totalAmount)))
                                )
                              }
                              className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-700 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:bg-indigo-50 cursor-pointer"
                            >
                              Split Equally
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={handleAddSplitRow}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-semibold cursor-pointer"
                          >
                            <Plus className="w-3 h-3" /> Add Split
                          </button>
                        </div>
                      </div>

                      {/* Dynamic Split Rows */}
                      <div className="space-y-2">
                        {splitRows.map((row, idx) => {
                          const isLast = idx === splitRows.length - 1
                          return (
                            <div
                              key={row.id}
                              className="grid grid-cols-12 gap-2 items-end bg-white dark:bg-slate-900 p-2.5 rounded-lg border border-indigo-100 dark:border-indigo-900"
                            >
                              <div className="col-span-12 sm:col-span-4">
                                <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-0.5">
                                  Split Label
                                </label>
                                <input
                                  type="text"
                                  required={isSplitPayment}
                                  placeholder={`Part ${idx + 1}`}
                                  value={row.label}
                                  onChange={(e) =>
                                    handleUpdateSplitRow(row.id, 'label', e.target.value)
                                  }
                                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium"
                                />
                              </div>

                              <div className="col-span-6 sm:col-span-3">
                                <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-0.5">
                                  Amount (₹) *
                                </label>
                                <input
                                  type="number"
                                  required={isSplitPayment}
                                  min="1"
                                  step="0.01"
                                  placeholder="Amount"
                                  value={row.amount}
                                  onChange={(e) =>
                                    handleUpdateSplitRow(row.id, 'amount', e.target.value)
                                  }
                                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold"
                                />
                              </div>

                              <div className={splitRows.length > 2 ? 'col-span-5 sm:col-span-4' : 'col-span-6 sm:col-span-5'}>
                                <label className="block text-[10px] font-semibold uppercase text-slate-400 mb-0.5">
                                  {isLast ? 'Due Date (≤ Final) *' : 'Split Due Date *'}
                                </label>
                                <input
                                  type="date"
                                  required={isSplitPayment}
                                  value={row.due_date}
                                  min={invoiceDate}
                                  max={dueDate}
                                  onChange={(e) =>
                                    handleUpdateSplitRow(row.id, 'due_date', e.target.value)
                                  }
                                  className="w-full px-2.5 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs"
                                />
                              </div>

                              {splitRows.length > 2 && (
                                <div className="col-span-1 flex justify-end pb-1">
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveSplitRow(row.id)}
                                    title="Remove split"
                                    className="p-1.5 text-slate-400 hover:text-red-600 rounded-md hover:bg-red-50 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>

                      {/* Main Total Matching Reconciliation Bar */}
                      <div
                        className={`rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs border ${
                          splitAllocationSummary.targetTotal <= 0
                            ? 'bg-white dark:bg-slate-900 border-slate-200 text-slate-600'
                            : splitAllocationSummary.isExactMatch
                              ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
                              : 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                        }`}
                      >
                        <div>
                          <span>
                            Allocated:{' '}
                            <strong>{formatCurrency(splitAllocationSummary.allocatedTotal)}</strong> /{' '}
                            Main Total:{' '}
                            <strong>{formatCurrency(splitAllocationSummary.targetTotal)}</strong>
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          {splitAllocationSummary.targetTotal <= 0 ? (
                            <span>Enter Total Amount above to match splits</span>
                          ) : splitAllocationSummary.isExactMatch ? (
                            <span className="inline-flex items-center gap-1 font-bold text-emerald-700 dark:text-emerald-300">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Matches Total Amount
                            </span>
                          ) : (
                            <>
                              <span className="font-semibold">
                                {splitAllocationSummary.difference > 0
                                  ? `Unallocated: ${formatCurrency(splitAllocationSummary.difference)}`
                                  : `Over by: ${formatCurrency(Math.abs(splitAllocationSummary.difference))}`}
                              </span>
                              <button
                                type="button"
                                onClick={handleAutoAdjustLastSplit}
                                className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-amber-300 text-amber-800 dark:text-amber-200 font-semibold hover:bg-amber-100 cursor-pointer"
                              >
                                Auto-match last split
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      <p className="text-[11px] text-indigo-700 dark:text-indigo-300">
                        Rule: Earlier split due dates must fall between Invoice Date ({formatDateShort(invoiceDate)}) and before Final Due Date ({formatDateShort(dueDate)}).
                      </p>
                    </div>
                  )}

                  {createDateValidationError && (
                    <div className="text-xs text-red-600 bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 rounded-lg px-3 py-2 flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      {createDateValidationError}
                    </div>
                  )}
                </div>

                {/* Expire After Due Date Option */}
                <div className="border-t border-slate-100 dark:border-slate-800 pt-3">
                  <label className="flex items-start justify-between gap-3 cursor-pointer">
                    <div>
                      <span className="text-sm font-semibold text-slate-800 dark:text-slate-200">
                        Expire invoice after due date
                      </span>
                      <p className="text-xs text-slate-500">
                        {expireAfterDueDate
                          ? 'Selected: Invoice will automatically EXPIRE after the due date and block online payments.'
                          : 'Unchecked: Invoice becomes OVERDUE after the due date, and the client can still pay via the link.'}
                      </p>
                    </div>
                    <input
                      type="checkbox"
                      checked={expireAfterDueDate}
                      onChange={(e) => setExpireAfterDueDate(e.target.checked)}
                      className="w-4 h-4 mt-0.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                  </label>
                </div>
              </div>

              {/* 4. Terms & Conditions */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5" /> Terms & Conditions
                  </label>
                  <button
                    type="button"
                    onClick={() => setTermsAndConditions(DEFAULT_INVOICE_TERMS)}
                    className="text-xs text-indigo-600 hover:underline font-medium cursor-pointer"
                  >
                    Reset Standard T&amp;Cs
                  </button>
                </div>
                <textarea
                  rows={4}
                  placeholder="Enter invoice terms & conditions..."
                  value={termsAndConditions}
                  onChange={(e) => setTermsAndConditions(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs sm:text-sm focus:ring-2 focus:ring-indigo-500/50"
                />
              </div>

              {formError && (
                <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-xs sm:text-sm text-red-600">
                  {formError}
                </div>
              )}

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    setIsCreateOpen(false)
                    setEditingInvoiceId(null)
                  }}
                  className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || Boolean(createDateValidationError)}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm disabled:opacity-50 cursor-pointer"
                >
                  {isSubmitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />{' '}
                      {editingInvoice ? 'Saving...' : 'Creating...'}
                    </>
                  ) : editingInvoice ? (
                    <>
                      <Save className="w-4 h-4" /> Save Changes
                    </>
                  ) : (
                    <>
                      <Plus className="w-4 h-4" /> Create Invoice & Generate Link
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL 2: RECORD MANUAL PAYMENT                               */}
      {/* ============================================================ */}
      {paymentModalEntry && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Wallet className="w-5 h-5 text-emerald-600" />
                  Record Manual Payment
                </h2>
                <p className="text-xs text-slate-500">
                  {paymentModalEntry.invoice.invoice_number} • {paymentModalEntry.invoice.client_name}
                </p>
              </div>
              <button
                onClick={() => setPaymentModalInvoiceId(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleManualPaymentSubmit} className="p-5 space-y-4">
              <div className="bg-slate-50 dark:bg-slate-800/60 rounded-xl p-3 flex items-center justify-between text-xs">
                <div>
                  <span className="text-slate-400">Remaining Balance</span>
                  <div className="text-base font-bold text-slate-900 dark:text-white">
                    {formatCurrency(paymentModalEntry.summary.remainingAmount)}
                  </div>
                </div>
                {paymentModalEntry.invoice.is_split_payment && (
                  <div className="flex gap-1.5 flex-wrap justify-end">
                    {paymentModalEntry.summary.nextInstallmentAmount > 0 &&
                      paymentModalEntry.summary.nextInstallmentAmount <
                        paymentModalEntry.summary.remainingAmount - 0.01 && (
                        <button
                          type="button"
                          onClick={() =>
                            setManualAmount(String(paymentModalEntry.summary.nextInstallmentAmount))
                          }
                          className="px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-700 font-semibold border border-indigo-200 cursor-pointer"
                        >
                          Part {paymentModalEntry.summary.nextInstallmentNumber} (
                          {formatCurrency(paymentModalEntry.summary.nextInstallmentAmount)})
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() =>
                        setManualAmount(String(paymentModalEntry.summary.remainingAmount))
                      }
                      className="px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 font-semibold border border-emerald-200 cursor-pointer"
                    >
                      Full Due
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Amount Received (₹) *
                </label>
                <input
                  required
                  type="number"
                  min="1"
                  max={paymentModalEntry.summary.remainingAmount}
                  step="0.01"
                  value={manualAmount}
                  onChange={(e) => setManualAmount(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Payment Method *
                  </label>
                  <select
                    value={manualMethod}
                    onChange={(e) => setManualMethod(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                  >
                    <option value="upi">UPI</option>
                    <option value="bank_transfer">Bank Transfer</option>
                    <option value="cash">Cash</option>
                    <option value="cheque">Cheque / DD</option>
                    <option value="card">Card / POS</option>
                    <option value="razorpay">Razorpay (Manual)</option>
                    <option value="other">Other</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                    Payment Date *
                  </label>
                  <input
                    required
                    type="date"
                    value={manualDate}
                    onChange={(e) => setManualDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Transaction / UTR / Reference ID (Optional)
                </label>
                <input
                  type="text"
                  placeholder="e.g., UTR1234567890"
                  value={manualRef}
                  onChange={(e) => setManualRef(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Notes (Optional)
                </label>
                <input
                  type="text"
                  placeholder="Any payment remarks..."
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm"
                />
              </div>

              {manualError && (
                <div className="p-2.5 rounded-lg bg-red-50 text-red-600 border border-red-200 text-xs">
                  {manualError}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPaymentModalInvoiceId(null)}
                  className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRecordingPayment}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {isRecordingPayment ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  Save Payment & Generate Receipt
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL 3: INVOICE DETAILS, SHARE LINK & RECEIPTS              */}
      {/* ============================================================ */}
      {selectedInvoiceEntry && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6 bg-slate-900/60 backdrop-blur-sm overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-3xl border border-slate-200 dark:border-slate-800 overflow-hidden flex flex-col max-h-[92vh]">
            <div className="flex items-start justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800 shrink-0 gap-3">
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                    {selectedInvoiceEntry.invoice.title}
                  </h2>
                  <StatusBadge status={selectedInvoiceEntry.summary.effectiveStatus} />
                </div>
                <p className="text-xs text-slate-500 font-mono mt-0.5">
                  {selectedInvoiceEntry.invoice.invoice_number} • Created{' '}
                  {formatDateTimeIST(selectedInvoiceEntry.invoice.created_at)}
                </p>
              </div>
              <button
                onClick={() => setSelectedInvoiceId(null)}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-full cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-y-auto p-5 space-y-5">
              {/* Live Shareable Link Box */}
              <div className="bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                    Live Payment & Receipt Link
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-400 truncate font-mono mt-0.5">
                    {getPublicPayUrl(selectedInvoiceEntry.invoice.share_token)}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 flex-wrap">
                  <button
                    onClick={() => copyShareLink(selectedInvoiceEntry.invoice)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-indigo-200 dark:border-indigo-700 text-xs font-semibold text-indigo-700 dark:text-indigo-300 cursor-pointer"
                  >
                    {copiedId === selectedInvoiceEntry.invoice.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-600" /> Copied
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Copy Link
                      </>
                    )}
                  </button>
                  <button
                    onClick={() => shareOnWhatsApp(selectedInvoiceEntry.invoice)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                  >
                    <Share2 className="w-3.5 h-3.5" /> WhatsApp
                  </button>
                  <a
                    href={`/pay/${selectedInvoiceEntry.invoice.share_token}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                  >
                    <ExternalLink className="w-3.5 h-3.5" /> Open Live Link
                  </a>
                </div>
              </div>

              {/* Client & Ownership Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Client Details
                  </div>
                  <div className="font-semibold text-slate-900 dark:text-white">
                    {selectedInvoiceEntry.invoice.client_name}
                  </div>
                  <div className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                    <Phone className="w-3.5 h-3.5 text-emerald-600" />
                    {selectedInvoiceEntry.invoice.client_phone}
                  </div>
                  {selectedInvoiceEntry.invoice.client_email && (
                    <div className="text-xs text-slate-600 dark:text-slate-400 flex items-center gap-1.5">
                      <Mail className="w-3.5 h-3.5 text-slate-400" />
                      {selectedInvoiceEntry.invoice.client_email}
                    </div>
                  )}
                </div>

                <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2.5">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                    Payment Owner & Expiry Policy
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      Payment Owner
                    </label>
                    <select
                      value={selectedInvoiceEntry.invoice.assigned_to || ''}
                      onChange={(e) =>
                        handleUpdateInvoiceSettings(selectedInvoiceEntry.invoice.id, {
                          invoiceId: selectedInvoiceEntry.invoice.id,
                          assigned_to: e.target.value || null,
                        })
                      }
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-medium"
                    >
                      <option value="">-- Unassigned --</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name || u.email.split('@')[0]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={selectedInvoiceEntry.invoice.expire_after_due_date}
                      onChange={(e) =>
                        handleUpdateInvoiceSettings(selectedInvoiceEntry.invoice.id, {
                          invoiceId: selectedInvoiceEntry.invoice.id,
                          expire_after_due_date: e.target.checked,
                        })
                      }
                      className="rounded border-slate-300 text-indigo-600"
                    />
                    Expire invoice after due date
                  </label>
                </div>
              </div>

              {/* Payment Breakdown & Split Schedule */}
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3">
                <div className="grid grid-cols-3 gap-3 text-center">
                  <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/60">
                    <div className="text-[11px] text-slate-500">Total Amount</div>
                    <div className="text-base font-bold text-slate-900 dark:text-white">
                      {formatCurrency(selectedInvoiceEntry.summary.totalAmount)}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30">
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-400">
                      Amount Paid
                    </div>
                    <div className="text-base font-bold text-emerald-700 dark:text-emerald-300">
                      {formatCurrency(selectedInvoiceEntry.summary.amountPaid)}
                    </div>
                  </div>
                  <div className="p-2.5 rounded-lg bg-amber-50 dark:bg-amber-950/30">
                    <div className="text-[11px] text-amber-700 dark:text-amber-400">
                      Remaining Due
                    </div>
                    <div className="text-base font-bold text-amber-700 dark:text-amber-300">
                      {formatCurrency(selectedInvoiceEntry.summary.remainingAmount)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between text-xs text-slate-600 dark:text-slate-400 pt-1">
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5" /> Invoice Date:{' '}
                    <strong>{formatDateShort(selectedInvoiceEntry.invoice.invoice_date)}</strong>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="w-3.5 h-3.5" /> Final Due Date:{' '}
                    <strong>{formatDateShort(selectedInvoiceEntry.invoice.due_date)}</strong>
                  </span>
                </div>

                {selectedInvoiceEntry.invoice.is_split_payment &&
                  selectedInvoiceEntry.summary.splits.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                      {selectedInvoiceEntry.summary.splits.map((sp) => (
                        <div
                          key={sp.installment_number}
                          className={`p-3 rounded-lg border ${
                            sp.isPaid
                              ? 'bg-emerald-50/70 border-emerald-200 dark:bg-emerald-950/20 dark:border-emerald-800'
                              : sp.isPartiallyPaid
                                ? 'bg-amber-50/70 border-amber-200 dark:bg-amber-950/20 dark:border-amber-800'
                                : 'bg-slate-50 border-slate-200 dark:bg-slate-800/40 dark:border-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between font-semibold">
                            <span>{sp.label || `Part ${sp.installment_number}`}</span>
                            <span>
                              {sp.isPaid
                                ? '✓ Cleared'
                                : sp.isPartiallyPaid
                                  ? `Partial (${formatCurrency(sp.paidAmount)} paid)`
                                  : sp.isPastDue
                                    ? 'Overdue'
                                    : 'Pending'}
                            </span>
                          </div>
                          <div className="text-sm font-bold mt-1">
                            {formatCurrency(sp.amount)}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Due: {formatDateShort(sp.due_date)}
                            {!sp.isPaid && sp.isPartiallyPaid
                              ? ` • Left: ${formatCurrency(sp.remainingAmount)}`
                              : ''}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
              </div>

              {/* Payment History & Receipts */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Recorded Payments & Live Receipts (
                    {selectedInvoiceEntry.invoice.invoice_payments?.length || 0})
                  </h3>
                  {selectedInvoiceEntry.summary.effectiveStatus !== 'paid' &&
                    selectedInvoiceEntry.summary.effectiveStatus !== 'cancelled' && (
                      <button
                        onClick={() => openManualPaymentModal(selectedInvoiceEntry.invoice)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Wallet className="w-3.5 h-3.5" /> Record Manual Payment
                      </button>
                    )}
                </div>

                {(selectedInvoiceEntry.invoice.invoice_payments?.length || 0) === 0 ? (
                  <div className="text-xs text-slate-500 bg-slate-50 dark:bg-slate-800/40 rounded-lg p-4 text-center border border-dashed border-slate-200 dark:border-slate-700">
                    No payments recorded yet. Share the live link or record a manual payment above.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    {selectedInvoiceEntry.invoice.invoice_payments!.map((p) => (
                      <div
                        key={p.id}
                        className="p-3 bg-white dark:bg-slate-900 flex items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-white">
                            <span className="font-mono text-emerald-700 dark:text-emerald-400">
                              {p.receipt_number}
                            </span>
                            <span>•</span>
                            <span>{formatCurrency(p.amount)}</span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-medium text-slate-600 dark:text-slate-300">
                              {PAYMENT_METHOD_LABELS[p.payment_method] || p.payment_method}
                            </span>
                          </div>
                          <div className="text-slate-500 mt-0.5">
                            {formatDateTimeIST(p.paid_at)}
                            {p.reference_number ? ` • Ref: ${p.reference_number}` : ''}
                            {p.notes ? ` • ${p.notes}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <a
                            href={`/pay/${selectedInvoiceEntry.invoice.share_token}#receipt-${p.receipt_number}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-indigo-600 hover:underline font-medium"
                          >
                            View Receipt
                          </a>
                          {isAdmin && (
                            <button
                              onClick={() => handleDeletePayment(p.id)}
                              title="Delete payment entry"
                              className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Terms & Conditions */}
              {selectedInvoiceEntry.invoice.terms_and_conditions && (
                <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    Terms & Conditions
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-line">
                    {selectedInvoiceEntry.invoice.terms_and_conditions}
                  </p>
                </div>
              )}

              {/* Company Contact Info (Included on Invoice & Receipt) */}
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300 space-y-1">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">
                  Company Contact Info (Shown on Invoice &amp; Receipt)
                </div>
                <div>
                  <strong>Registered Address:</strong> {COMPANY_CONTACT_INFO.registeredAddress}
                </div>
                <div>
                  <strong>Corporate Address:</strong> {COMPANY_CONTACT_INFO.corporateAddress}
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
                  <span>
                    <strong>Phone:</strong> {COMPANY_CONTACT_INFO.phone}
                  </span>
                  <span>
                    <strong>Email:</strong> {COMPANY_CONTACT_INFO.email}
                  </span>
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => {
                    const inv = selectedInvoiceEntry.invoice
                    setSelectedInvoiceId(null)
                    openEditInvoiceModal(inv)
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 text-indigo-700 hover:bg-indigo-50 text-xs font-semibold cursor-pointer"
                >
                  <Edit2 className="w-3.5 h-3.5" /> Edit Invoice
                </button>
                {selectedInvoiceEntry.summary.effectiveStatus !== 'cancelled' &&
                  selectedInvoiceEntry.summary.effectiveStatus !== 'paid' && (
                    <button
                      onClick={() =>
                        handleUpdateInvoiceSettings(selectedInvoiceEntry.invoice.id, {
                          invoiceId: selectedInvoiceEntry.invoice.id,
                          status: 'cancelled',
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-300 text-amber-700 hover:bg-amber-50 text-xs font-semibold cursor-pointer"
                    >
                      <XCircle className="w-3.5 h-3.5" /> Cancel Invoice
                    </button>
                  )}
                {(isAdmin || selectedInvoiceEntry.invoice.created_by === currentUserId) && (
                  <button
                    onClick={() => handleDeleteInvoice(selectedInvoiceEntry.invoice.id)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-xs font-semibold cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Delete
                  </button>
                )}
              </div>

              <button
                onClick={() => setSelectedInvoiceId(null)}
                className="px-4 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* MODAL 4: CONFIRM BULK DELETE INVOICES                        */}
      {/* ============================================================ */}
      {isBulkDeleteOpen && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-2xl w-full max-w-md border border-slate-200 dark:border-slate-800 p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="p-2.5 rounded-full bg-red-100 text-red-600 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  Delete {selectedIds.size} Selected Invoice{selectedIds.size === 1 ? '' : 's'}?
                </h3>
                <p className="text-xs sm:text-sm text-slate-500 mt-1">
                  This will permanently delete the selected invoice{selectedIds.size === 1 ? '' : 's'}, their live payment links, and all recorded receipts. This action cannot be undone.
                </p>
              </div>
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={isBulkDeleting}
                onClick={() => setIsBulkDeleteOpen(false)}
                className="px-4 py-2 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBulkDeleting}
                onClick={handleBulkDeleteConfirm}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold disabled:opacity-50 cursor-pointer"
              >
                {isBulkDeleting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" /> Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" /> Yes, Delete ({selectedIds.size})
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============================================================ */}
      {/* 3-DOTS ACTION DROPDOWN MENU                                  */}
      {/* ============================================================ */}
      {actionMenu && (() => {
        const menuInvoice = actionMenu.invoice
        const menuSummary = computeInvoiceSummary(menuInvoice, todayDateStr)
        const canRecord =
          menuSummary.effectiveStatus !== 'paid' && menuSummary.effectiveStatus !== 'cancelled'
        return (
          <>
            <div
              className="fixed inset-0 z-50"
              onClick={() => setActionMenu(null)}
            />
            <div
              style={{ top: actionMenu.top, right: actionMenu.right }}
              className="fixed z-[55] w-52 bg-white dark:bg-slate-900 rounded-xl shadow-xl border border-slate-200 dark:border-slate-800 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                onClick={() => {
                  setActionMenu(null)
                  setSelectedInvoiceId(menuInvoice.id)
                }}
                className="w-full px-3.5 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5 text-slate-500" /> View Details &amp; Receipts
              </button>

              <button
                type="button"
                onClick={() => openEditInvoiceModal(menuInvoice)}
                className="w-full px-3.5 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5 cursor-pointer"
              >
                <Edit2 className="w-3.5 h-3.5 text-indigo-600" /> Edit Invoice
              </button>

              {canRecord && (
                <button
                  type="button"
                  onClick={() => {
                    setActionMenu(null)
                    openManualPaymentModal(menuInvoice)
                  }}
                  className="w-full px-3.5 py-2 text-left hover:bg-emerald-50 dark:hover:bg-emerald-950/30 text-emerald-700 dark:text-emerald-400 flex items-center gap-2.5 cursor-pointer"
                >
                  <Wallet className="w-3.5 h-3.5" /> Record Manual Payment
                </button>
              )}

              <a
                href={`/pay/${menuInvoice.share_token}`}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setActionMenu(null)}
                className="w-full px-3.5 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5"
              >
                <ExternalLink className="w-3.5 h-3.5 text-indigo-600" /> Open Live Link
              </a>

              <button
                type="button"
                onClick={() => {
                  setActionMenu(null)
                  shareOnWhatsApp(menuInvoice)
                }}
                className="w-full px-3.5 py-2 text-left hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-2.5 cursor-pointer"
              >
                <Share2 className="w-3.5 h-3.5 text-emerald-600" /> Share on WhatsApp
              </button>

              <div className="my-1 border-t border-slate-100 dark:border-slate-800" />

              <button
                type="button"
                onClick={() => {
                  setActionMenu(null)
                  void handleDeleteInvoice(menuInvoice.id)
                }}
                className="w-full px-3.5 py-2 text-left hover:bg-red-50 dark:hover:bg-red-950/30 text-red-600 flex items-center gap-2.5 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete Invoice
              </button>
            </div>
          </>
        )
      })()}
    </div>
  )
}
