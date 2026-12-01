'use server'

import { createClient } from '@/utils/supabase/server'
import { revalidatePath } from 'next/cache'
import {
  computeInvoiceSummary,
  roundMoney,
  type InvoiceRecord,
  type InvoiceSplitItem,
} from '@/lib/invoices'
import {
  applyInvoicePayment,
  generateInvoiceNumber,
  generateShareToken,
  getAdminSupabase,
} from '@/lib/invoice-server'

export type LeadSearchResult = {
  id: string
  name: string
  phone: string | null
  email: string | null
  assigned_to: string | null
  pipeline_id: string
  stage_id: string
}

async function getCurrentUserContext() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    throw new Error('Unauthorized. Please log in.')
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('role, full_name')
    .eq('id', user.id)
    .single()

  const isAdmin = profile?.role?.toLowerCase()?.trim() === 'admin'
  if (!isAdmin) {
    throw new Error('Forbidden: Admin access required for Invoices.')
  }

  return {
    supabase,
    user,
    isAdmin,
  }
}

/**
 * Searches all CRM leads by phone number (including last-10-digit normalization) or name
 * so creating an invoice can match existing CRM leads and inherit their payment owner.
 */
export async function searchLeadsForInvoice(query: string): Promise<{
  leads: LeadSearchResult[]
  error?: string
}> {
  try {
    await getCurrentUserContext()
    const raw = query.trim()
    if (raw.length < 2) {
      return { leads: [] }
    }

    const digitsOnly = raw.replace(/\D/g, '')
    const last10 = digitsOnly.length > 10 ? digitsOnly.slice(-10) : digitsOnly
    const sanitizedRaw = raw.replace(/[,()]/g, '')

    const orFilters: string[] = [
      `phone.ilike.%${sanitizedRaw}%`,
      `name.ilike.%${sanitizedRaw}%`,
    ]
    if (digitsOnly.length >= 3 && digitsOnly !== sanitizedRaw) {
      orFilters.push(`phone.ilike.%${digitsOnly}%`)
    }
    if (last10.length >= 6 && last10 !== digitsOnly && last10 !== sanitizedRaw) {
      orFilters.push(`phone.ilike.%${last10}%`)
    }

    const supabaseAdmin = getAdminSupabase()
    const { data, error } = await supabaseAdmin
      .from('leads')
      .select('id, name, phone, email, assigned_to, pipeline_id, stage_id')
      .or(orFilters.join(','))
      .order('created_at', { ascending: false })
      .limit(12)

    if (error) {
      return { leads: [], error: error.message }
    }

    return { leads: (data || []) as LeadSearchResult[] }
  } catch (err: unknown) {
    return {
      leads: [],
      error: err instanceof Error ? err.message : 'Failed to search CRM leads',
    }
  }
}

type InvoiceCoreInput = {
  title: string
  description?: string
  client_name: string
  client_phone: string
  client_email?: string
  total_amount: number
  invoice_date: string
  due_date: string
  is_split_payment: boolean
  split_part1_amount?: number
  split_due_date?: string
  splits?: Array<{ label?: string; amount: number; due_date: string }>
  expire_after_due_date: boolean
  terms_and_conditions?: string
  lead_id?: string | null
  assigned_to?: string | null
  create_new_lead?: boolean
  new_lead_pipeline_id?: string
  new_lead_stage_id?: string
  sync_lead_owner?: boolean
}

function validateAndNormalizeInvoiceCore(input: InvoiceCoreInput):
  | { error: string }
  | {
      data: {
        title: string
        description: string | null
        clientName: string
        clientPhone: string
        clientEmail: string | null
        totalAmount: number
        invoiceDate: string
        dueDate: string
        isSplitPayment: boolean
        splitPart1Amount: number | null
        splitPart2Amount: number | null
        splitDueDate: string | null
        splitSchedule: InvoiceSplitItem[] | null
        expireAfterDueDate: boolean
        termsAndConditions: string | null
      }
    } {
  const title = input.title.trim()
  const clientName = input.client_name.trim()
  const clientPhone = input.client_phone.trim()
  const clientEmail = input.client_email?.trim() || null
  const totalAmount = roundMoney(Number(input.total_amount))

  if (!title) return { error: 'Invoice name / title is required.' }
  if (!clientName) return { error: 'Client name is required.' }
  if (!clientPhone) return { error: 'Client phone number is required.' }
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    return { error: 'Total amount must be greater than 0.' }
  }
  if (!input.invoice_date || !input.due_date) {
    return { error: 'Invoice date and due date are required.' }
  }
  if (input.due_date < input.invoice_date) {
    return { error: 'Due date cannot be earlier than the invoice date.' }
  }

  let splitPart1Amount: number | null = null
  let splitPart2Amount: number | null = null
  let splitDueDate: string | null = null
  let splitSchedule: InvoiceSplitItem[] | null = null

  if (input.is_split_payment) {
    const rawSplits =
      input.splits && input.splits.length > 0
        ? input.splits
        : [
            {
              label: 'Part 1',
              amount: Number(input.split_part1_amount || 0),
              due_date: input.split_due_date || '',
            },
            {
              label: 'Part 2',
              amount: roundMoney(totalAmount - Number(input.split_part1_amount || 0)),
              due_date: input.due_date,
            },
          ]

    if (rawSplits.length < 2) {
      return { error: 'Split payment requires at least 2 installments.' }
    }

    const normalized: InvoiceSplitItem[] = []
    let sum = 0

    for (let i = 0; i < rawSplits.length; i++) {
      const s = rawSplits[i]
      const amt = roundMoney(Number(s.amount))
      const dt = (s.due_date || '').trim()

      if (!Number.isFinite(amt) || amt <= 0) {
        return { error: `Split ${i + 1} amount must be greater than ₹0.` }
      }
      if (!dt) {
        return { error: `Split ${i + 1} due date is required.` }
      }
      if (dt < input.invoice_date) {
        return {
          error: `Split ${i + 1} due date cannot be earlier than the invoice date.`,
        }
      }
      if (i < rawSplits.length - 1 && dt >= input.due_date) {
        return {
          error: `Split ${i + 1} due date must be strictly before the final invoice due date.`,
        }
      }
      if (dt > input.due_date) {
        return {
          error: `Split ${i + 1} due date cannot be after the final invoice due date.`,
        }
      }

      sum = roundMoney(sum + amt)
      normalized.push({
        installment_number: i + 1,
        label: s.label?.trim() || `Part ${i + 1}`,
        amount: amt,
        due_date: dt,
      })
    }

    if (Math.abs(sum - totalAmount) > 0.01) {
      return {
        error: `Total of all split amounts (₹${sum}) must equal the invoice Total Amount (₹${totalAmount}).`,
      }
    }

    splitSchedule = normalized
    splitPart1Amount = normalized[0].amount
    splitDueDate = normalized[0].due_date
    splitPart2Amount = roundMoney(totalAmount - normalized[0].amount)
  }

  return {
    data: {
      title,
      description: input.description?.trim() || null,
      clientName,
      clientPhone,
      clientEmail,
      totalAmount,
      invoiceDate: input.invoice_date,
      dueDate: input.due_date,
      isSplitPayment: input.is_split_payment,
      splitPart1Amount,
      splitPart2Amount,
      splitDueDate,
      splitSchedule,
      expireAfterDueDate: input.expire_after_due_date,
      termsAndConditions: input.terms_and_conditions?.trim() || null,
    },
  }
}

export async function createInvoice(input: InvoiceCoreInput) {
  try {
    const { supabase, user } = await getCurrentUserContext()
    const supabaseAdmin = getAdminSupabase()

    const validated = validateAndNormalizeInvoiceCore(input)
    if ('error' in validated) return { error: validated.error }
    const v = validated.data

    let resolvedLeadId: string | null = input.lead_id || null
    const assignedTo: string | null = input.assigned_to || user.id

    // Create a new Lead in CRM if requested and no existing lead was selected
    if (!resolvedLeadId && input.create_new_lead) {
      if (!input.new_lead_pipeline_id || !input.new_lead_stage_id) {
        return {
          error: 'Please select a pipeline and stage when saving a new lead to CRM.',
        }
      }

      const { data: newLead, error: leadErr } = await supabaseAdmin
        .from('leads')
        .insert({
          name: v.clientName,
          phone: v.clientPhone,
          email: v.clientEmail,
          source: 'Invoice',
          pipeline_id: input.new_lead_pipeline_id,
          stage_id: input.new_lead_stage_id,
          assigned_to: assignedTo,
        })
        .select('id')
        .single()

      if (leadErr) {
        return { error: `Failed to add new lead to CRM: ${leadErr.message}` }
      }
      resolvedLeadId = newLead.id
    } else if (resolvedLeadId && input.sync_lead_owner && assignedTo) {
      await supabaseAdmin
        .from('leads')
        .update({ assigned_to: assignedTo })
        .eq('id', resolvedLeadId)
    }

    const invoiceNumber = generateInvoiceNumber()
    const shareToken = generateShareToken()

    const initialSummary = computeInvoiceSummary({
      total_amount: v.totalAmount,
      amount_paid: 0,
      due_date: v.dueDate,
      expire_after_due_date: v.expireAfterDueDate,
      is_split_payment: v.isSplitPayment,
      split_part1_amount: v.splitPart1Amount,
      split_due_date: v.splitDueDate,
      split_part2_amount: v.splitPart2Amount,
      split_schedule: v.splitSchedule,
      status: 'unpaid',
    })

    const { data: created, error: insertError } = await supabaseAdmin
      .from('invoices')
      .insert({
        invoice_number: invoiceNumber,
        share_token: shareToken,
        title: v.title,
        description: v.description,
        lead_id: resolvedLeadId,
        assigned_to: assignedTo,
        created_by: user.id,
        client_name: v.clientName,
        client_phone: v.clientPhone,
        client_email: v.clientEmail,
        currency: 'INR',
        total_amount: v.totalAmount,
        amount_paid: 0,
        invoice_date: v.invoiceDate,
        due_date: v.dueDate,
        is_split_payment: v.isSplitPayment,
        split_part1_amount: v.splitPart1Amount,
        split_due_date: v.splitDueDate,
        split_part2_amount: v.splitPart2Amount,
        split_schedule: v.splitSchedule,
        expire_after_due_date: v.expireAfterDueDate,
        terms_and_conditions: v.termsAndConditions,
        status: initialSummary.effectiveStatus,
      })
      .select('*, invoice_payments(*)')
      .single()

    if (insertError) {
      return { error: insertError.message }
    }

    await supabase.from('activity_logs').insert({
      action_type: 'CREATE_INVOICE',
      description: `Created invoice ${invoiceNumber} (${v.title}) for ${v.clientName} (${v.clientPhone}) — ₹${v.totalAmount}`,
      user_id: user.id,
    })

    revalidatePath('/invoices')
    if (input.create_new_lead) revalidatePath('/leads')

    return { invoice: created as InvoiceRecord }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to create invoice' }
  }
}

export async function updateInvoice(
  input: InvoiceCoreInput & { invoiceId: string }
) {
  try {
    const { supabase, user } = await getCurrentUserContext()
    const supabaseAdmin = getAdminSupabase()

    const { data: existing, error: fetchError } = await supabaseAdmin
      .from('invoices')
      .select('*')
      .eq('id', input.invoiceId)
      .single()

    if (fetchError || !existing) {
      return { error: 'Invoice not found.' }
    }

    const validated = validateAndNormalizeInvoiceCore(input)
    if ('error' in validated) return { error: validated.error }
    const v = validated.data

    const amountPaid = roundMoney(Number(existing.amount_paid) || 0)
    if (v.totalAmount < amountPaid - 0.01) {
      return {
        error: `Total amount (₹${v.totalAmount}) cannot be less than already paid amount (₹${amountPaid}).`,
      }
    }

    let resolvedLeadId: string | null = input.lead_id !== undefined ? input.lead_id : existing.lead_id
    const assignedTo: string | null =
      input.assigned_to !== undefined ? input.assigned_to || null : existing.assigned_to

    if (!resolvedLeadId && input.create_new_lead) {
      if (!input.new_lead_pipeline_id || !input.new_lead_stage_id) {
        return {
          error: 'Please select a pipeline and stage when saving a new lead to CRM.',
        }
      }

      const { data: newLead, error: leadErr } = await supabaseAdmin
        .from('leads')
        .insert({
          name: v.clientName,
          phone: v.clientPhone,
          email: v.clientEmail,
          source: 'Invoice',
          pipeline_id: input.new_lead_pipeline_id,
          stage_id: input.new_lead_stage_id,
          assigned_to: assignedTo,
        })
        .select('id')
        .single()

      if (leadErr) {
        return { error: `Failed to add new lead to CRM: ${leadErr.message}` }
      }
      resolvedLeadId = newLead.id
    } else if (resolvedLeadId && input.sync_lead_owner && assignedTo) {
      await supabaseAdmin
        .from('leads')
        .update({ assigned_to: assignedTo })
        .eq('id', resolvedLeadId)
    }

    const baseStatus = existing.status === 'cancelled' ? 'cancelled' : 'unpaid'
    const recomputed = computeInvoiceSummary({
      total_amount: v.totalAmount,
      amount_paid: amountPaid,
      due_date: v.dueDate,
      expire_after_due_date: v.expireAfterDueDate,
      is_split_payment: v.isSplitPayment,
      split_part1_amount: v.splitPart1Amount,
      split_due_date: v.splitDueDate,
      split_part2_amount: v.splitPart2Amount,
      split_schedule: v.splitSchedule,
      status: baseStatus,
    })

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('invoices')
      .update({
        title: v.title,
        description: v.description,
        lead_id: resolvedLeadId,
        assigned_to: assignedTo,
        client_name: v.clientName,
        client_phone: v.clientPhone,
        client_email: v.clientEmail,
        total_amount: v.totalAmount,
        invoice_date: v.invoiceDate,
        due_date: v.dueDate,
        is_split_payment: v.isSplitPayment,
        split_part1_amount: v.splitPart1Amount,
        split_due_date: v.splitDueDate,
        split_part2_amount: v.splitPart2Amount,
        split_schedule: v.splitSchedule,
        expire_after_due_date: v.expireAfterDueDate,
        terms_and_conditions: v.termsAndConditions,
        status: recomputed.effectiveStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', input.invoiceId)
      .select('*, invoice_payments(*)')
      .single()

    if (updateError) {
      return { error: updateError.message }
    }

    await supabase.from('activity_logs').insert({
      action_type: 'UPDATE_INVOICE',
      description: `Edited invoice ${existing.invoice_number} (${v.title}) — ₹${v.totalAmount}`,
      user_id: user.id,
    })

    revalidatePath('/invoices')
    revalidatePath(`/pay/${existing.share_token}`)
    if (input.create_new_lead) revalidatePath('/leads')

    return { invoice: updated as InvoiceRecord }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to update invoice' }
  }
}

export async function recordManualPayment(input: {
  invoiceId: string
  amount: number
  paymentMethod: string
  referenceNumber?: string
  notes?: string
  paidAt?: string
}) {
  try {
    const { supabase, user, isAdmin } = await getCurrentUserContext()
    const supabaseAdmin = getAdminSupabase()

    const { data: invoice, error: fetchError } = await supabaseAdmin
      .from('invoices')
      .select('*')
      .eq('id', input.invoiceId)
      .single()

    if (fetchError || !invoice) {
      return { error: 'Invoice not found.' }
    }

    if (!isAdmin && invoice.assigned_to !== user.id && invoice.created_by !== user.id) {
      return { error: 'Forbidden: you do not have permission to update this invoice.' }
    }

    const summary = computeInvoiceSummary(invoice as InvoiceRecord)
    if (summary.effectiveStatus === 'cancelled') {
      return { error: 'Cannot record payment on a cancelled invoice.' }
    }
    if (summary.effectiveStatus === 'paid') {
      return { error: 'This invoice is already fully paid.' }
    }

    const cleanAmount = roundMoney(Number(input.amount))
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      return { error: 'Payment amount must be greater than 0.' }
    }
    if (cleanAmount > summary.remainingAmount + 0.01) {
      return {
        error: `Amount exceeds remaining balance (₹${summary.remainingAmount}).`,
      }
    }

    const paidAtIso = input.paidAt
      ? new Date(`${input.paidAt}T12:00:00+05:30`).toISOString()
      : new Date().toISOString()

    const result = await applyInvoicePayment({
      invoiceId: invoice.id,
      amount: cleanAmount,
      paymentMethod: input.paymentMethod || 'upi',
      referenceNumber: input.referenceNumber?.trim() || null,
      notes: input.notes?.trim() || 'Manual payment recorded in CRM',
      recordedBy: user.id,
      paidAt: paidAtIso,
    })

    await supabase.from('activity_logs').insert({
      action_type: 'RECORD_PAYMENT',
      description: `Recorded manual payment of ₹${cleanAmount} (${input.paymentMethod}) on ${invoice.invoice_number} — Receipt ${result.payment.receipt_number}`,
      user_id: user.id,
    })

    revalidatePath('/invoices')
    revalidatePath(`/pay/${invoice.share_token}`)

    return {
      invoice: result.invoice,
      payment: result.payment,
    }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to record payment' }
  }
}

export async function updateInvoiceSettings(input: {
  invoiceId: string
  assigned_to?: string | null
  lead_id?: string | null
  expire_after_due_date?: boolean
  terms_and_conditions?: string | null
  status?: string
}) {
  try {
    const { supabase, user, isAdmin } = await getCurrentUserContext()
    const supabaseAdmin = getAdminSupabase()

    const { data: existing, error: fetchError } = await supabaseAdmin
      .from('invoices')
      .select('*')
      .eq('id', input.invoiceId)
      .single()

    if (fetchError || !existing) {
      return { error: 'Invoice not found.' }
    }

    if (!isAdmin && existing.assigned_to !== user.id && existing.created_by !== user.id) {
      return { error: 'Forbidden.' }
    }

    const updates: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    }

    if (input.assigned_to !== undefined) updates.assigned_to = input.assigned_to || null
    if (input.lead_id !== undefined) updates.lead_id = input.lead_id || null
    if (input.expire_after_due_date !== undefined) {
      updates.expire_after_due_date = input.expire_after_due_date
    }
    if (input.terms_and_conditions !== undefined) {
      updates.terms_and_conditions = input.terms_and_conditions?.trim() || null
    }

    const nextExpire =
      input.expire_after_due_date !== undefined
        ? input.expire_after_due_date
        : existing.expire_after_due_date
    const nextStatusBase = input.status !== undefined ? input.status : existing.status

    const recomputed = computeInvoiceSummary({
      ...(existing as InvoiceRecord),
      expire_after_due_date: nextExpire,
      status: nextStatusBase,
    })
    updates.status = recomputed.effectiveStatus

    const { data: updated, error: updateError } = await supabaseAdmin
      .from('invoices')
      .update(updates)
      .eq('id', input.invoiceId)
      .select('*, invoice_payments(*)')
      .single()

    if (updateError) {
      return { error: updateError.message }
    }

    await supabase.from('activity_logs').insert({
      action_type: 'UPDATE_INVOICE',
      description: `Updated settings on invoice ${existing.invoice_number}`,
      user_id: user.id,
    })

    revalidatePath('/invoices')
    revalidatePath(`/pay/${existing.share_token}`)

    return { invoice: updated as InvoiceRecord }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to update invoice' }
  }
}

export async function deleteInvoicePayment(paymentId: string) {
  try {
    const { supabase, user, isAdmin } = await getCurrentUserContext()
    if (!isAdmin) {
      return { error: 'Only admins can delete recorded payment entries.' }
    }

    const supabaseAdmin = getAdminSupabase()
    const { data: payment } = await supabaseAdmin
      .from('invoice_payments')
      .select('*')
      .eq('id', paymentId)
      .single()

    if (!payment) return { error: 'Payment record not found.' }

    const { error: delError } = await supabaseAdmin
      .from('invoice_payments')
      .delete()
      .eq('id', paymentId)

    if (delError) return { error: delError.message }

    const { data: remainingPayments } = await supabaseAdmin
      .from('invoice_payments')
      .select('amount')
      .eq('invoice_id', payment.invoice_id)

    const totalPaid = roundMoney(
      (remainingPayments || []).reduce((acc, r) => acc + (Number(r.amount) || 0), 0)
    )

    const { data: existingInv } = await supabaseAdmin
      .from('invoices')
      .select('*')
      .eq('id', payment.invoice_id)
      .single()

    if (!existingInv) return { error: 'Invoice not found.' }

    const recomputed = computeInvoiceSummary({
      ...(existingInv as InvoiceRecord),
      amount_paid: totalPaid,
    })

    const { data: updatedInvoice, error: updError } = await supabaseAdmin
      .from('invoices')
      .update({
        amount_paid: totalPaid,
        status: recomputed.effectiveStatus,
        updated_at: new Date().toISOString(),
      })
      .eq('id', payment.invoice_id)
      .select('*, invoice_payments(*)')
      .single()

    if (updError) return { error: updError.message }

    await supabase.from('activity_logs').insert({
      action_type: 'DELETE_PAYMENT',
      description: `Removed payment ${payment.receipt_number} (₹${payment.amount}) from ${existingInv.invoice_number}`,
      user_id: user.id,
    })

    revalidatePath('/invoices')
    revalidatePath(`/pay/${existingInv.share_token}`)

    return { invoice: updatedInvoice as InvoiceRecord }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to delete payment' }
  }
}

export async function deleteInvoice(invoiceId: string) {
  try {
    const { supabase, user, isAdmin } = await getCurrentUserContext()
    const supabaseAdmin = getAdminSupabase()

    const { data: existing } = await supabaseAdmin
      .from('invoices')
      .select('*')
      .eq('id', invoiceId)
      .single()

    if (!existing) return { error: 'Invoice not found.' }

    if (!isAdmin && existing.created_by !== user.id) {
      return { error: 'Only admins or invoice creators can delete this invoice.' }
    }

    const { error } = await supabaseAdmin.from('invoices').delete().eq('id', invoiceId)
    if (error) return { error: error.message }

    await supabase.from('activity_logs').insert({
      action_type: 'DELETE_INVOICE',
      description: `Deleted invoice ${existing.invoice_number} (${existing.client_name})`,
      user_id: user.id,
    })

    revalidatePath('/invoices')
    return { success: true }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to delete invoice' }
  }
}

export async function deleteInvoicesBulk(invoiceIds: string[]) {
  try {
    const { supabase, user } = await getCurrentUserContext()
    if (!invoiceIds || invoiceIds.length === 0) {
      return { error: 'No invoices selected for deletion.' }
    }

    const supabaseAdmin = getAdminSupabase()
    const { error } = await supabaseAdmin.from('invoices').delete().in('id', invoiceIds)

    if (error) return { error: error.message }

    await supabase.from('activity_logs').insert({
      action_type: 'BULK_DELETE_INVOICES',
      description: `Bulk deleted ${invoiceIds.length} invoice(s).`,
      user_id: user.id,
    })

    revalidatePath('/invoices')
    return { success: true, deletedCount: invoiceIds.length }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to bulk delete invoices' }
  }
}

export async function getInvoices(): Promise<{
  invoices?: InvoiceRecord[]
  error?: string
}> {
  try {
    const { supabase, user, isAdmin } = await getCurrentUserContext()

    let query = supabase
      .from('invoices')
      .select('*, invoice_payments(*)')
      .order('created_at', { ascending: false })

    if (!isAdmin) {
      query = query.or(`assigned_to.eq.${user.id},created_by.eq.${user.id}`)
    }

    const { data, error } = await query
    if (error) {
      return { error: error.message }
    }

    const normalized: InvoiceRecord[] = (data || []).map((inv) => ({
      ...(inv as InvoiceRecord),
      invoice_payments: [...(inv.invoice_payments || [])].sort(
        (a, b) => new Date(a.paid_at).getTime() - new Date(b.paid_at).getTime()
      ),
    }))

    return { invoices: normalized }
  } catch (err: unknown) {
    return { error: err instanceof Error ? err.message : 'Failed to load invoices' }
  }
}
