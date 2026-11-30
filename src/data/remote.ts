import type { SupabaseClient } from '@supabase/supabase-js'
import type {
  DB, User, Item, ProjectStock, LbsUnit, Job, AllocationTxn,
  AccessoryRequest, PurchaseRequisition, PurchaseOrder, AuditLog, AppNotification,
  Department, ApprovalRequest, ApprovalComment, ApprovalType, ApprovalPayload, BudgetCosts, SiteVisit, UnitInstallation, CloseoutCorrection,
  TeamMember, JobAssignment, StockMovement, JobPayment, PaymentType,
  StdDrawing, StdDrawingFile, StdPrice, StdBom, StdBomLine, LbsUnitFile, JobWarranty, JobCloseoutFile,
  StockReturnRequest, StockReturnKind, JobPaymentFile, JobDueExtension,
  PublicShareLink, PublicStockView,
} from '../types'
import type { CloseoutInput, CloseoutFileInput } from './logic'
import {
  cleanLetterInput, LETTER_FILES_BUCKET,
  type LetterInput, type ServiceLetter, type ServiceLetterFile, type LetterSigner,
} from './letters'
import { auditRangeIso, auditTypesFor, type AuditFilter } from './audit'

// ---------------------------------------------------------------
// Supabase adapter: โหลดข้อมูลทั้งชุดเป็น DB shape เดียวกับ demo mode
// (ข้อมูลระดับร้อย row — โหลดรวมได้สบาย ทำให้ UI ใช้โค้ดชุดเดียว)
// ทุก action เรียก RPC ที่คุม business rule ฝั่ง server
// ---------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any */
type Row = Record<string, any>

function mapUser(r: Row): User {
  return {
    id: r.id, email: r.email, password: '', fullName: r.full_name,
    department: r.department as Department, isActive: r.is_active,
    lineUserId: r.line_user_id ?? undefined,
  }
}
function mapItem(r: Row): Item {
  return {
    id: r.id, code: r.code, epicorCode: r.epicor_code ?? undefined, name: r.name, itemType: r.item_type,
    uom: r.uom, stockableCentrally: r.is_stockable_centrally,
  }
}
function mapStock(r: Row): ProjectStock {
  return {
    id: r.id, stockNo: r.stock_no, itemId: r.item_id, status: r.status,
    poNo: r.po_no ?? undefined, notes: r.notes ?? undefined, createdBy: r.created_by ?? '', createdAt: r.created_at,
  }
}
function mapUnit(r: Row): LbsUnit {
  return {
    id: r.id, serialLvb: r.serial_lvb, serialOm: r.serial_om ?? '', projectStockId: r.project_stock_id,
    status: r.status, jobId: r.job_id, unitCost: r.unit_cost != null ? Number(r.unit_cost) : undefined,
    contractNo: r.contract_no ?? undefined, lastContractNo: r.last_contract_no ?? undefined,              // 0073 — เลขที่สัญญาขาย
    installSiteId: r.install_site_id ?? undefined,                        // 0086 — จุดติดตั้งของเครื่อง (ว่าง = จุดที่ 1)
    // ข้อมูลแผนรายเครื่อง (0043) — Job ชนะเมื่อผูก Job แล้ว
    planCustomerName: r.plan_customer_name ?? undefined,
    planContactPhone: r.plan_contact_phone ?? undefined,
    planInstallLocation: r.plan_install_location ?? undefined,
    // Plan PO receipt (0053) — วันที่คาดว่าจะได้รับ PO จากลูกค้า (คนละตัวกับ ETA to WH)
    planPoDate: r.plan_po_date ?? undefined,
    // FOB date (0049) — ETA to WH derive จากตัวนี้ + ระยะขนส่ง (ไม่มีคอลัมน์ ETA ใน DB)
    fobDate: r.fob_date ?? undefined,
    etaLeadDays: r.eta_lead_days != null ? Number(r.eta_lead_days) : undefined,
    planPoReceiptDate: r.plan_po_receipt_date ?? undefined,
    planDeliveryDate: r.plan_delivery_date ?? undefined,
  }
}
// 0074 — เอกสารแนบรายเครื่อง · file_path เป็น path ใน private bucket ไม่ใช่ URL เปิดตรงได้
function mapUnitFile(r: Row): LbsUnitFile {
  return {
    id: r.id, unitId: r.unit_id, fileName: r.file_name, filePath: r.file_path,
    mimeType: r.mime_type ?? '', sizeBytes: r.size_bytes != null ? Number(r.size_bytes) : 0,
    note: r.note ?? undefined,
    uploadedBy: r.uploaded_by ?? '', uploadedAt: r.uploaded_at,
  }
}
// 0076 — เอกสารแนบรายงวดเงิน · file_path เป็น path ใน private bucket payment-docs ไม่ใช่ URL
function mapPaymentFile(r: Row): JobPaymentFile {
  return {
    id: r.id, paymentId: r.payment_id, fileName: r.file_name, filePath: r.file_path,
    mimeType: r.mime_type ?? '', sizeBytes: r.size_bytes != null ? Number(r.size_bytes) : 0,
    note: r.note ?? undefined,
    uploadedBy: r.uploaded_by ?? '', uploadedAt: r.uploaded_at,
  }
}
// 0079 — Warranty (Installation ระดับ Job · LBS ระดับเครื่อง) + ไฟล์เอกสารรับมอบ/Warranty
function mapWarranty(r: Row): JobWarranty {
  return {
    id: r.id, jobId: r.job_id, kind: r.kind, unitId: r.unit_id ?? undefined,
    startDate: r.start_date, endDate: r.end_date,
    createdBy: r.created_by ?? undefined, createdAt: r.created_at,
  }
}
function mapCloseoutFile(r: Row): JobCloseoutFile {
  return {
    id: r.id, jobId: r.job_id, kind: r.kind, docType: r.doc_type ?? undefined,
    fileName: r.file_name, filePath: r.file_path,
    mimeType: r.mime_type ?? '', sizeBytes: r.size_bytes != null ? Number(r.size_bytes) : 0,
    uploadedBy: r.uploaded_by ?? undefined, uploadedAt: r.uploaded_at,
  }
}
// 0075 — ประวัติการเลื่อนกำหนดส่ง · แถวล่าสุดคือกำหนดที่มีผล (jobs.required_date ไม่เคยถูกแก้)
function mapDueExtension(r: Row): JobDueExtension {
  return {
    id: r.id, jobId: r.job_id,
    prevDueDate: r.prev_due_date ?? undefined, newDueDate: r.new_due_date,
    reason: r.reason ?? '',
    createdBy: r.created_by ?? '', createdAt: r.created_at,
  }
}
function mapStdDrawing(r: Row): StdDrawing {
  return {
    id: r.id, title: r.title, drawingNo: r.drawing_no ?? undefined,
    description: r.description ?? undefined,
    // 0078 — files ว่าง + มี file_url = แถวที่ client รุ่นก่อน 0078 สร้าง → stdDrawingFiles() อ่านเป็นไฟล์เดียว
    files: Array.isArray(r.files) ? r.files : [],
    fileUrl: r.file_url ?? undefined, fileName: r.file_name ?? undefined,
    revNote: r.rev_note ?? undefined,
    createdBy: r.created_by ?? '', createdAt: r.created_at,
    updatedBy: r.updated_by ?? undefined, updatedAt: r.updated_at ?? undefined,
  }
}
function mapStdPrice(r: Row): StdPrice {
  return {
    id: r.id, title: r.title, priceNo: r.price_no ?? undefined,
    description: r.description ?? undefined,
    fileUrl: r.file_url ?? undefined, fileName: r.file_name ?? undefined,
    revNote: r.rev_note ?? undefined,
    createdBy: r.created_by ?? '', createdAt: r.created_at,
    updatedBy: r.updated_by ?? undefined, updatedAt: r.updated_at ?? undefined,
  }
}
function mapStdBom(r: Row): StdBom {
  return {
    id: r.id, title: r.title, bomNo: r.bom_no ?? undefined, description: r.description ?? undefined,
    createdBy: r.created_by ?? '', createdAt: r.created_at,
    updatedBy: r.updated_by ?? undefined, updatedAt: r.updated_at ?? undefined,
  }
}
function mapStdBomLine(r: Row): StdBomLine {
  return {
    id: r.id, bomId: r.bom_id, itemId: r.item_id ?? undefined,
    epicorCode: r.epicor_code ?? undefined, name: r.name,
    qty: Number(r.qty), uom: r.uom ?? undefined,
    estUnitCost: r.est_unit_cost != null ? Number(r.est_unit_cost) : undefined,
    note: r.note ?? undefined,
  }
}
function mapJobPayment(r: Row): JobPayment {
  return {
    id: r.id, jobId: r.job_id, payType: r.pay_type, seq: r.seq,
    orderNum: r.order_num ?? undefined, packId: r.pack_id ?? undefined,     // 0088
    invoiceNo: r.invoice_no ?? undefined, invoiceDate: r.invoice_date ?? undefined,
    percent: r.percent != null ? Number(r.percent) : undefined,
    amount: Number(r.amount),
    baseSalePrice: r.base_sale_price != null ? Number(r.base_sale_price) : undefined,
    paidAt: r.paid_at ?? undefined, note: r.note ?? undefined,
    createdBy: r.created_by ?? '', createdAt: r.created_at,
  }
}
function mapJob(r: Row): Job {
  return {
    id: r.id, jobNo: r.job_no, customerName: r.customer_name, contactPhone: r.contact_phone ?? undefined, scope: r.scope ?? '',
    installLocation: r.install_location ?? '', requiredDate: r.required_date ?? '',
    lbsQtyRequired: r.lbs_qty_required, terminalStatus: r.terminal_status,
    installSites: Array.isArray(r.install_sites) ? r.install_sites : undefined,
    // พิกัดจุดติดตั้งที่ 1 ตามแผน (0060) — คนละตัวกับ install_checkin_* ที่เป็นพิกัดจริง
    planLat: r.plan_lat != null ? Number(r.plan_lat) : undefined,
    planLng: r.plan_lng != null ? Number(r.plan_lng) : undefined,
    budgetSalePrice: r.budget_sale_price != null ? Number(r.budget_sale_price) : undefined,
    budgetCost: r.budget_cost != null ? Number(r.budget_cost) : undefined,
    budgetCosts: r.budget_costs ?? undefined,
    openedBy: r.opened_by ?? '', createdAt: r.created_at,
    issuedAt: r.issued_at ?? undefined, issuedNote: r.issued_note ?? undefined,
    lbsIssuedAt: r.lbs_issued_at ?? undefined,                    // 0059 เบิก LBS ล็อตแรกเมื่อ
    installStartDate: r.install_start_date ?? undefined,
    installEndDate: r.install_end_date ?? undefined,
    issueLocation: r.issue_location ?? undefined,
    installedAt: r.installed_at ?? undefined, installNote: r.install_note ?? undefined,
    closeHasIssues: r.close_has_issues ?? undefined,
    closeIssueDetail: r.close_issue_detail ?? undefined,
    closeIssueFileUrl: r.close_issue_file_url ?? undefined,
    acceptanceType: r.acceptance_type ?? undefined,           // 0079
    acceptanceDocNo: r.acceptance_doc_no ?? undefined,
    acceptanceDate: r.acceptance_date ?? undefined,
    reopenCount: r.reopen_count ?? undefined,
    installConfirmedBy: r.install_confirmed_by ?? undefined,
    installCheckinLat: r.install_checkin_lat != null ? Number(r.install_checkin_lat) : undefined,
    installCheckinLng: r.install_checkin_lng != null ? Number(r.install_checkin_lng) : undefined,
    installPhotoUrl: r.install_photo_url ?? undefined,
    cancelledAt: r.cancelled_at ?? undefined, cancelledBy: r.cancelled_by ?? undefined,
    cancelReason: r.cancel_reason ?? undefined,
  }
}
function mapShareLink(r: Row): PublicShareLink {
  return {
    id: r.id,
    // ⚠️ ไม่มี token — ฝั่ง server เก็บแต่ token_hash · ตัวเต็มคืนครั้งเดียวตอนสร้างเท่านั้น
    tokenHint: r.token_hint ?? '',
    projectStockId: r.project_stock_id ?? undefined,
    label: r.label ?? undefined,
    createdBy: r.created_by ?? '', createdAt: r.created_at,
    revokedAt: r.revoked_at ?? undefined, revokedBy: r.revoked_by ?? undefined,
    viewCount: r.view_count != null ? Number(r.view_count) : 0,
    lastViewedAt: r.last_viewed_at ?? undefined,
  }
}
function mapAlloc(r: Row): AllocationTxn {
  return {
    id: r.id, jobId: r.job_id, projectStockId: r.project_stock_id, txnType: r.txn_type,
    serialNos: r.serial_nos ?? [], performedBy: r.performed_by ?? '',
    performedAt: r.performed_at, note: r.reference_note ?? undefined,
  }
}
function mapAccReq(r: Row): AccessoryRequest {
  return {
    id: r.id, jobId: r.job_id, itemId: r.item_id,
    qtyRequested: Number(r.qty_requested), qtyReceived: Number(r.qty_received),
    // ⚠️ qty_transferred เคยไม่ถูก map (ตกมาตั้งแต่ 0038) → effectiveQty() บนโหมด Supabase
    //    คืนยอดเต็มทั้งที่โอนคืนคลังไปแล้ว ทำให้ต้นทุนที่ตัดเข้า Job และยอด "ของค้างที่ Job" เกินจริง
    qtyTransferred: r.qty_transferred != null ? Number(r.qty_transferred) : undefined,
    issuedToServiceAt: r.issued_to_service_at ?? undefined,       // 0059 (= รอบล่าสุดที่เบิก)
    qtyIssuedToService: r.qty_issued_to_service != null ? Number(r.qty_issued_to_service) : undefined,  // 0067
    qtyWrittenOff: r.qty_written_off != null ? Number(r.qty_written_off) : undefined,                    // 0068
    writeOffReason: r.write_off_reason ?? undefined,
    writtenOffAt: r.written_off_at ?? undefined,
    writtenOffBy: r.written_off_by ?? undefined,
    issuedToServiceBy: r.issued_to_service_by ?? undefined,
    epicorIssuedAt: r.epicor_issued_at ?? undefined,             // 0064 ทำเบิก-Epicor
    epicorIssuedBy: r.epicor_issued_by ?? undefined,
    epicorTxnType: r.epicor_txn_type ?? undefined,   // 0065
    epicorDocNo: r.epicor_doc_no ?? undefined,
    unitPrice: r.unit_price != null ? Number(r.unit_price) : undefined,
    phaseBudget: r.phase_budget ?? undefined,
    source: r.source, status: r.status, prId: r.pr_id, poId: r.po_id ?? null,
    requestedBy: r.requested_by ?? '', createdAt: r.created_at,
  }
}
function mapPr(r: Row, requestIds: string[]): PurchaseRequisition {
  return {
    id: r.id, prNo: r.pr_no, jobId: r.job_id, status: r.status, requestIds,
    rejectReason: r.reject_reason ?? undefined, rejectedAt: r.rejected_at ?? undefined,
    createdBy: r.created_by ?? '', createdAt: r.created_at,
  }
}
function mapPo(r: Row): PurchaseOrder {
  return {
    id: r.id, poNo: r.po_no, prId: r.pr_id, jobId: r.job_id,
    supplierName: r.supplier_name ?? '', expectedDate: r.expected_date ?? '',
    status: r.status, createdBy: r.created_by ?? '', createdAt: r.created_at,
    receivedAt: r.received_at ?? undefined,
  }
}
/** 0094 — correction ของคำขอแก้ข้อมูลหลังปิดงาน: DB เก็บ snake_case
 *  review #7: ประเภทที่ไม่รู้จัก = undefined (หน้า Approvals แสดงเหตุผลแทน) — ห้ามเดาเป็นประเภทอื่น */
export function correctionFromRow(c: Row): CloseoutCorrection | undefined {
  if (c.kind === 'install_date') return { kind: 'install_date', unitId: c.unit_id, installedDate: c.installed_date }
  if (c.kind === 'warranty') return { kind: 'warranty', unitId: c.unit_id ?? undefined, startDate: c.start_date, endDate: c.end_date }
  if (c.kind === 'acceptance') return { kind: 'acceptance', acceptanceType: c.acceptance_type, acceptanceDocNo: c.acceptance_doc_no ?? undefined, acceptanceDate: c.acceptance_date }
  if (c.kind === 'swap_serial') return { kind: 'swap_serial', unitIds: c.unit_ids ?? [] }
  return undefined
}
function correctionToRow(c: CloseoutCorrection): Row {
  if (c.kind === 'install_date') return { kind: c.kind, unit_id: c.unitId, installed_date: c.installedDate }
  if (c.kind === 'warranty') return { kind: c.kind, unit_id: c.unitId ?? null, start_date: c.startDate, end_date: c.endDate }
  if (c.kind === 'acceptance') return { kind: c.kind, acceptance_type: c.acceptanceType, acceptance_doc_no: c.acceptanceDocNo ?? null, acceptance_date: c.acceptanceDate }
  return { kind: c.kind, unit_ids: c.unitIds }
}

/**
 * 0093: สำเนาจำนวน/ราคา ณ ตอนขอ (create_pr) — key ฝั่ง SQL = { id, qty, unit_price }
 * 🔴 รีวิวเฟส 3 ข้อ 1: เดิมไม่ได้แปลง ⇒ LIVE ไม่เคยเตือน "คำขอล้าสมัย" และยอดเงินใช้ค่าปัจจุบันแทนค่าที่ Division ถูกขอ
 * ตีความเหมือน app_exec_approve: qty::NUMERIC · NULLIF(unit_price,'')::NUMERIC (ว่าง/null = ไม่มีราคา)
 * ไม่ใช่ array (คำขอก่อน 0093) = undefined → ไม่ตรวจล้าสมัย (ตรงกับ jsonb_typeof(...) = 'array')
 */
function mapSnapshot(v: unknown): ApprovalPayload['snapshot'] {
  if (!Array.isArray(v)) return undefined
  return (v as Row[]).map(s => ({
    id: String(s.id),
    qty: Number(s.qty),
    unitPrice: s.unit_price === null || s.unit_price === undefined || s.unit_price === '' ? null : Number(s.unit_price),
  }))
}

export function mapApproval(r: Row): ApprovalRequest {
  const pl = (r.payload ?? {}) as Row
  return {
    id: r.id, type: r.req_type as ApprovalType, jobId: r.job_id,
    payload: {
      requestIds: pl.request_ids ?? undefined,
      unitIds: pl.unit_ids ?? undefined,                 // issue_job (0059) · revert_install (0090)
      startDate: pl.start_date ?? undefined, endDate: pl.end_date ?? undefined,
      location: pl.location ?? undefined, note: pl.note ?? undefined,
      reason: pl.reason ?? undefined,
      receivedToCentral: pl.received_to_central ?? undefined,
      swapAllocatedUnitId: pl.swap_allocated_unit_id ?? undefined,
      swapStockUnitId: pl.swap_stock_unit_id ?? undefined,
      correction: pl.correction ? correctionFromRow(pl.correction as Row) : undefined,   // 0094
      snapshot: mapSnapshot(pl.snapshot),                                                 // 0093
    },
    status: r.status, requestedBy: r.requested_by ?? '', requestedAt: r.requested_at,
    decidedBy: r.decided_by ?? undefined, decidedAt: r.decided_at ?? undefined,
    rejectReason: r.reject_reason ?? undefined,
  }
}
function mapApprovalComment(r: Row): ApprovalComment {
  return {
    id: r.id, scope: (r.scope ?? 'approval') as ApprovalComment['scope'],
    requestId: r.request_id ?? undefined, body: r.body,
    authorId: r.author_id ?? '', createdAt: r.created_at,
  }
}
function mapAudit(r: Row): AuditLog {
  return {
    id: r.id, entityType: r.entity_type, entityId: r.entity_id, action: r.action,
    actorId: r.actor_id ?? '', detail: r.detail ?? '', createdAt: r.created_at,
  }
}
function mapNotif(r: Row, readBy: string[]): AppNotification {
  return {
    id: r.id, createdAt: r.created_at, type: r.type, message: r.message,
    dept: r.dept, jobId: r.job_id ?? undefined, readBy, lineStatus: r.line_status,
  }
}
function mapUnitInstall(r: Row): UnitInstallation {
  return {
    id: r.id, unitId: r.unit_id, jobId: r.job_id, outcome: r.outcome,
    installedDate: r.installed_date ?? undefined, reason: r.reason ?? undefined,
    checkinLat: r.checkin_lat != null ? Number(r.checkin_lat) : undefined,
    checkinLng: r.checkin_lng != null ? Number(r.checkin_lng) : undefined,
    photoUrl: r.photo_url ?? undefined,
    installedByMemberId: r.installed_by_member_id ?? undefined,
    note: r.note ?? undefined,
    performedBy: r.performed_by ?? '', performedAt: r.performed_at,
  }
}
function mapStockMovement(r: Row): StockMovement {
  return {
    id: r.id, itemId: r.item_id, qty: Number(r.qty),
    unitCost: r.unit_cost != null ? Number(r.unit_cost) : undefined,
    balanceAfter: Number(r.balance_after), type: r.movement_type,
    refJobId: r.ref_job_id ?? undefined, refRequestId: r.ref_request_id ?? undefined,
    note: r.note ?? undefined, lotNo: r.lot_no ?? undefined, reversalOf: r.reversal_of ?? undefined,
    performedBy: r.performed_by ?? '', performedAt: r.performed_at,
  }
}
// 0080 — คำขอคืนเข้าคลัง (NUMERIC มาเป็น string → Number)
function mapStockReturn(r: Row): StockReturnRequest {
  return {
    id: r.id, requestId: r.request_id, jobId: r.job_id, itemId: r.item_id, kind: r.kind,
    qty: Number(r.qty), unitCost: r.unit_cost != null ? Number(r.unit_cost) : undefined,
    note: r.note ?? undefined, status: r.status,
    receivedQty: r.received_qty != null ? Number(r.received_qty) : undefined,
    decisionNote: r.decision_note ?? undefined,
    requestedBy: r.requested_by ?? undefined, requestedAt: r.requested_at,
    decidedBy: r.decided_by ?? undefined, decidedAt: r.decided_at ?? undefined,
  }
}
function mapTeamMember(r: Row): TeamMember {
  return {
    id: r.id, firstName: r.first_name, lastName: r.last_name, phone: r.phone ?? '',
    position: r.position ?? '', userId: r.user_id ?? undefined,
    isActive: r.is_active !== false, createdAt: r.created_at,
  }
}
function mapJobAssignment(r: Row): JobAssignment {
  return {
    id: r.id, jobId: r.job_id, memberId: r.member_id, isLead: r.is_lead === true,
    assignedBy: r.assigned_by ?? '', assignedAt: r.assigned_at,
  }
}
function mapSiteVisit(r: Row): SiteVisit {
  return {
    id: r.id, jobId: r.job_id, outcome: r.outcome, reason: r.reason ?? '',
    newStartDate: r.new_start_date ?? undefined, newEndDate: r.new_end_date ?? undefined,
    performedBy: r.performed_by ?? '', performedAt: r.performed_at,
  }
}

async function q(sb: SupabaseClient, table: string, order?: { col: string; asc?: boolean; limit?: number }) {
  let query = sb.from(table).select('*')
  if (order) query = query.order(order.col, { ascending: order.asc ?? true }).limit(order.limit ?? 5000)
  const { data, error } = await query
  if (error) throw new Error(`โหลด ${table} ไม่สำเร็จ: ${error.message}`)
  return data as Row[]
}

/**
 * ประวัติเคลื่อนไหวคลังแบบครบทุกแถว (LIVE) — อ่านทีละหน้า (range) จนหมด · เรียงใหม่ → เก่า
 * 🔴 รีวิวเฟส 4 ข้อ 4: ตอนโหลดหน้าแรกดึง stock_movements แค่ 1,000 แถวล่าสุดทั้งระบบ ⇒ วัสดุที่เคลื่อนไหวนานแล้ว
 *    ประวัติหาย/ไม่ครบในกล่องประวัติ และนับจำนวนใน Excel ขาด · ป้าย "ถูกย้อนแล้ว" หาแถวย้อนไม่เจอ
 *    ใช้ฟังก์ชันนี้ตอนเปิดกล่องประวัติ (รายวัสดุ) และตอน Export (ทั้งระบบ) แทน
 */
export async function fetchMovements(sb: SupabaseClient, opts: { itemId?: string; pageSize?: number } = {}): Promise<StockMovement[]> {
  const size = opts.pageSize ?? 1000
  const out: StockMovement[] = []
  for (let from = 0; ; from += size) {
    let query = sb.from('stock_movements').select('*')
    if (opts.itemId) query = query.eq('item_id', opts.itemId)
    const { data, error } = await query.order('performed_at', { ascending: false }).range(from, from + size - 1)
    if (error) throw new Error(`โหลดประวัติเคลื่อนไหวไม่สำเร็จ: ${error.message}`)
    const rows = (data ?? []) as Row[]
    out.push(...rows.map(mapStockMovement))
    if (rows.length < size) return out
  }
}

/**
 * เฟส 6 — ค้น Audit Log ที่ฐานข้อมูล (เดิมหน้า Audit กรองแค่ 500 รายการล่าสุดที่โหลดตอนเปิดแอป)
 *   ช่วงวันที่เป็นเวลาไทย (auditRangeIso) · ข้อความค้นใน detail/action · หน้าละ `limit` แถว (ขอเกิน 1 เพื่อรู้ว่ามีต่อ)
 *   ตัด , ( ) % * \ " ออกจากคำค้น — เป็นอักขระพิเศษของตัวกรอง or ของ PostgREST (ใส่มาแล้วคำค้นพัง/กรองผิด)
 */
export async function fetchAuditLogs(sb: SupabaseClient, f: AuditFilter, page: { limit: number; before?: string }): Promise<{ logs: AuditLog[]; hasMore: boolean }> {
  let query = sb.from('audit_logs').select('*')
  const range = auditRangeIso(f.from, f.to)
  if (range.gte) query = query.gte('created_at', range.gte)
  if (range.lt) query = query.lt('created_at', range.lt)
  // รีวิวเฟส 6 #2: หน้าถัดไปอ้างเวลาของแถวสุดท้าย (≤ — แถวเวลาเดียวกันตัดซ้ำที่ createAuditSearch) ไม่ใช่ offset
  if (page.before) query = query.lte('created_at', page.before)
  if (f.actorId) query = query.eq('actor_id', f.actorId)
  // รีวิวเฟส 6 #5: ชนิดที่ใช้ชื่อเดียวกัน (วัสดุของ Job 2 ชนิด · ผู้ใช้ user/profile) ค้นพร้อมกัน
  if (f.entityType) query = query.in('entity_type', auditTypesFor(f.entityType))
  const q = (f.q ?? '').replace(/[,()%*\\"]/g, ' ').replace(/\s+/g, ' ').trim()
  // รีวิวเฟส 6 #3: คำค้นเป็น UUID = ค้นรหัสข้อมูลด้วย (entity_id เป็น uuid — ilike ใช้ไม่ได้ ต้อง eq)
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q) ? q.toLowerCase() : null
  if (q) query = query.or(`${uuid ? `entity_id.eq.${uuid},` : ''}detail.ilike.%${q}%,action.ilike.%${q}%`)
  const { data, error } = await query.order('created_at', { ascending: false }).order('id', { ascending: false }).range(0, page.limit)
  if (error) throw new Error(`ค้น Audit Log ไม่สำเร็จ: ${error.message}`)
  const rows = (data ?? []) as Row[]
  return { logs: rows.slice(0, page.limit).map(mapAudit), hasMore: rows.length > page.limit }
}

/**
 * ตารางของฟีเจอร์ใหม่ที่อาจยังไม่ได้รัน SQL — ไม่มีตาราง = คืน [] แทนที่จะทำทั้งแอปโหลดไม่ขึ้น
 * (q() ปกติ throw ⇒ ถ้าเผลอ push ก่อนรัน SQL ทุกหน้าจะว่างเปล่า) · error อื่นยัง throw ตามเดิม
 */
async function qOptional(sb: SupabaseClient, table: string, order?: { col: string; asc?: boolean; limit?: number }) {
  try { return await q(sb, table, order) } catch (e) {
    if (/does not exist|schema cache|PGRST205/i.test(String(e))) return [] as Row[]
    throw e
  }
}

// =============================================================================
// เอกสารแนบ — Storage (0074 รายเครื่อง · 0076 รายงวดเงิน)
//
// 🔴 ทั้ง 2 bucket เป็น **private** ต่างจาก `install-photos` (0019) ที่ public
//    สัญญา/ใบแจ้งหนี้เป็นข้อมูลเชิงพาณิชย์ + PDPA — public bucket คือใครมี URL ก็เปิดได้โดยไม่ต้อง login
//    ⇒ DB เก็บ **path** ไม่ใช่ URL · ตอนจะเปิดต้องขอ signed URL ที่หมดอายุเสมอ
//
// 🔴 แยก bucket กัน (ไม่รวมเป็น docs ก้อนเดียว) เพราะเอกสารการเงินกับเอกสารรายเครื่อง
//    มีคนละกลุ่มผู้อ่านในอนาคต — แยกไว้ตั้งแต่ต้นคือแก้ policy ที่เดียวจบ
//    รวมแล้วมาแยกทีหลัง = ต้องย้ายไฟล์จริงทั้งหมด
// =============================================================================
export const UNIT_DOCS_BUCKET = 'unit-docs'
export const PAYMENT_DOCS_BUCKET = 'payment-docs'
const SIGNED_URL_TTL_SEC = 300      // 5 นาที — พอให้กดเปิด/ดาวน์โหลด แต่ส่งต่อลิงก์ไม่ได้นาน

/** อัปโหลดไฟล์เข้า private bucket แล้วคืน path ที่จะเก็บลง DB */
async function uploadDoc(sb: SupabaseClient, bucket: string, prefix: string, file: File): Promise<string> {
  const ext = (file.name.split('.').pop() || 'bin').toLowerCase().replace(/[^a-z0-9]/g, '')
  const path = `${prefix}/${crypto.randomUUID()}.${ext}`
  const { error } = await sb.storage.from(bucket).upload(path, file, { upsert: false })
  if (error) throw new Error(`อัปโหลด ${file.name} ไม่สำเร็จ: ${error.message}`)
  return path
}

/** ขอ URL ชั่วคราวสำหรับเปิดไฟล์ — ต้องเรียกใหม่ทุกครั้ง ไม่เก็บลง DB */
async function signedDocUrl(sb: SupabaseClient, bucket: string, filePath: string): Promise<string> {
  const { data, error } = await sb.storage.from(bucket).createSignedUrl(filePath, SIGNED_URL_TTL_SEC)
  if (error || !data?.signedUrl) throw new Error(`เปิดไฟล์ไม่ได้: ${error?.message ?? 'ไม่พบไฟล์'}`)
  return data.signedUrl
}

/**
 * ลบไฟล์จริงออกจาก bucket — เรียก **หลัง** ลบแถวสำเร็จแล้วเท่านั้น
 * ล้มเหลวไม่ throw: แถวหายไปแล้ว ไฟล์ค้างเป็นขยะที่ไม่มีใครอ้างถึง ดีกว่าให้ผู้ใช้เห็น error
 * ทั้งที่การลบสำเร็จไปแล้วครึ่งทาง
 */
async function removeDoc(sb: SupabaseClient, bucket: string, filePaths: string[]): Promise<void> {
  if (filePaths.length === 0) return
  try { await sb.storage.from(bucket).remove(filePaths) } catch { /* ไฟล์ค้างเป็นขยะ ไม่กระทบผู้ใช้ */ }
}

export const uploadUnitDoc = (sb: SupabaseClient, unitId: string, file: File) =>
  uploadDoc(sb, UNIT_DOCS_BUCKET, `unit/${unitId}`, file)
export const signedUnitDocUrl = (sb: SupabaseClient, filePath: string) =>
  signedDocUrl(sb, UNIT_DOCS_BUCKET, filePath)
export const removeUnitDoc = (sb: SupabaseClient, filePath: string) =>
  removeDoc(sb, UNIT_DOCS_BUCKET, [filePath])

export const uploadPaymentDoc = (sb: SupabaseClient, paymentId: string, file: File) =>
  uploadDoc(sb, PAYMENT_DOCS_BUCKET, `payment/${paymentId}`, file)
export const signedPaymentDocUrl = (sb: SupabaseClient, filePath: string) =>
  signedDocUrl(sb, PAYMENT_DOCS_BUCKET, filePath)
export const removePaymentDocs = (sb: SupabaseClient, filePaths: string[]) =>
  removeDoc(sb, PAYMENT_DOCS_BUCKET, filePaths)

// 0079 — เอกสารรับมอบ / Warranty (เฟส 2–3 S.O./S.R. จะใช้ bucket นี้ต่อ)
export const SERVICE_DOCS_BUCKET = 'service-docs'
export const uploadServiceDoc = (sb: SupabaseClient, jobId: string, file: File) =>
  uploadDoc(sb, SERVICE_DOCS_BUCKET, `job/${jobId}`, file)
export const signedServiceDocUrl = (sb: SupabaseClient, filePath: string) =>
  signedDocUrl(sb, SERVICE_DOCS_BUCKET, filePath)
export const removeServiceDocs = (sb: SupabaseClient, filePaths: string[]) =>
  removeDoc(sb, SERVICE_DOCS_BUCKET, filePaths)

// CloseoutInput (logic.ts) → พารามิเตอร์ของ app_save_job_closeout (0079) — key ต้องตรงกับที่ SQL อ่าน
function closeoutParams(c: CloseoutInput | undefined) {
  return {
    p_acceptance_type: c?.acceptanceType ?? null,
    p_acceptance_doc_no: c?.acceptanceDocNo ?? null,
    p_acceptance_date: c?.acceptanceDate || null,
    p_inst_warranty_start: c?.installationWarranty?.start || null,
    p_inst_warranty_end: c?.installationWarranty?.end || null,
    p_lbs_warranties: (c?.lbsWarranties ?? []).map(w => ({ unit_id: w.unitId, start: w.start, end: w.end })),
    p_files: (c?.files ?? []).map(closeoutFileParam),
  }
}
const closeoutFileParam = (f: CloseoutFileInput) =>
  ({ kind: f.kind, doc_type: f.docType ?? null, name: f.fileName, path: f.filePath, mime: f.mimeType, size: f.sizeBytes })

// =============================================================================
// 0100 — Service Letter (PSP-LBS-YYYY-NNN) · ไฟล์แนบใน private bucket letter-docs (path: letters/<letterId>/…)
// =============================================================================
export const LETTER_DOCS_BUCKET = LETTER_FILES_BUCKET
export const uploadLetterDoc = (sb: SupabaseClient, letterId: string, file: File) =>
  uploadDoc(sb, LETTER_DOCS_BUCKET, `letters/${letterId}`, file)
export const signedLetterDocUrl = (sb: SupabaseClient, filePath: string) =>
  signedDocUrl(sb, LETTER_DOCS_BUCKET, filePath)
export const removeLetterDocs = (sb: SupabaseClient, filePaths: string[]) =>
  removeDoc(sb, LETTER_DOCS_BUCKET, filePaths)

const optStr = (v: unknown) => (v == null || v === '' ? undefined : String(v))
const optDate = (v: unknown) => (v == null || v === '' ? undefined : String(v).slice(0, 10))
export function mapServiceLetter(r: Row): ServiceLetter {
  return {
    id: r.id, letterNo: r.letter_no, letterDate: String(r.letter_date).slice(0, 10),
    category: r.category, letterType: r.letter_type, status: r.status,
    recipient: r.recipient, recipientOrg: optStr(r.recipient_org), subject: r.subject,
    reference: optStr(r.reference), enclosure: optStr(r.enclosure), body: r.body, body2: optStr(r.body2),
    attention: optStr(r.attention), site: optStr(r.site), techList: optStr(r.tech_list),
    jobId: optStr(r.job_id), contractNo: optStr(r.contract_no), cc: optStr(r.cc), closingText: optStr(r.closing_text),
    signerId: optStr(r.signer_id), signerName: optStr(r.signer_name), signerPosition: optStr(r.signer_position),
    sigImage: optStr(r.sig_image),
    warrantyType: optStr(r.warranty_type), warrantyStart: optDate(r.warranty_start), warrantyEnd: optDate(r.warranty_end),
    warrantyDetail: optStr(r.warranty_detail),
    createdBy: r.created_by, createdAt: r.created_at,
    updatedBy: optStr(r.updated_by), updatedAt: optStr(r.updated_at),
  }
}
export function mapLetterSigner(r: Row): LetterSigner {
  return { id: r.id, fullName: r.full_name, position: r.position ?? '', sortOrder: Number(r.sort_order ?? 0), isActive: r.is_active !== false }
}
export function mapLetterFile(r: Row): ServiceLetterFile {
  return {
    id: r.id, letterId: r.letter_id, filePath: r.file_path, fileName: r.file_name,
    mimeType: r.mime_type, sizeBytes: Number(r.size_bytes), uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at,
  }
}

/**
 * ฟอร์ม (camelCase) → p JSONB ของ rpc_create_service_letter (snake_case)
 *   ผ่าน cleanLetterInput ก่อน = ข้อความ error ไทยเดียวกับโหมดเดโม · ไม่ส่งชื่อ/ตำแหน่งผู้ลงนาม (server ดึงจากตาราง)
 */
export function letterRpcPayload(input: LetterInput): Record<string, string> {
  const r = cleanLetterInput(input)
  if (!r.ok) throw new Error(r.error)
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(r.value)) {
    if (v == null || v === '' || k === 'signerName' || k === 'signerPosition') continue
    out[k.replace(/[A-Z]/g, c => `_${c.toLowerCase()}`)] = String(v)   // recipientOrg → recipient_org · body2 คงเดิม
  }
  return out
}

/** ออกจดหมาย (LIVE) — เลขที่ออกที่ server · คืน id + เลขที่ */
export async function createServiceLetterRemote(sb: SupabaseClient, input: LetterInput): Promise<{ id: string; letterNo: string }> {
  const { data, error } = await sb.rpc('rpc_create_service_letter', { p: letterRpcPayload(input) })
  if (error) throw new Error(error.message)
  const d = data as { id?: string; letter_no?: string } | null
  if (!d?.id || !d.letter_no) throw new Error('ออกจดหมายแล้วแต่ไม่ได้เลขที่กลับมา — ยังไม่ได้รัน migration 0100 หรือเปล่า?')
  return { id: d.id, letterNo: d.letter_no }
}

/** [Word 2026-11-26] เลขถัดไปที่จะออกให้ Job (ช่อง nnn ของฟอร์ม) — นับฉบับที่ลบแล้วจากตัวนับฝั่ง server (0103) */
export async function fetchNextLetterNo(sb: SupabaseClient, jobId: string): Promise<string> {
  const { data, error } = await sb.rpc('rpc_next_letter_no', { p_job_id: jobId })
  if (error) throw new Error(error.message)
  return String(data ?? '')
}

/** [Word 2026-11-26] รูปในเนื้อจดหมาย — bucket letter-docs (private) path letter-img/<uuid>.<ext> */
export async function uploadLetterImage(sb: SupabaseClient, blob: Blob, ext: 'jpg' | 'png' | 'webp'): Promise<string> {
  const path = `letter-img/${crypto.randomUUID()}.${ext}`
  const { error } = await sb.storage.from(LETTER_DOCS_BUCKET).upload(path, blob, { upsert: false, contentType: blob.type || undefined })
  if (error) throw new Error(`อัปโหลดรูปไม่สำเร็จ: ${error.message}`)
  return `lbsimg:${path}`
}
/** token รูป → signed URL (ใช้ตอนแสดงในตัวแก้ไข / แท็บพิมพ์) · รูปที่เปิดไม่ได้ไม่อยู่ในผลลัพธ์ */
export async function signedLetterImageUrls(sb: SupabaseClient, tokens: string[]): Promise<Record<string, string>> {
  if (tokens.length === 0) return {}
  const paths = tokens.map(t => t.replace(/^lbsimg:/, ''))
  const { data, error } = await sb.storage.from(LETTER_DOCS_BUCKET).createSignedUrls(paths, 600)
  if (error) throw new Error(`เปิดรูปในจดหมายไม่ได้: ${error.message}`)
  const out: Record<string, string> = {}
  for (const d of data ?? []) if (d.signedUrl && d.path) out[`lbsimg:${d.path}`] = d.signedUrl
  return out
}

/**
 * ลายเซ็นอิเล็กทรอนิกส์ของจดหมาย 1 ฉบับ — ไม่โหลดมากับรายการ (รูปฉบับละหลายสิบ KB × ทุกฉบับ ทุกครั้งที่ realtime reload)
 * เรียกตอนกดพิมพ์เท่านั้น · ไม่มี = เว้นที่ให้เซ็นมือ
 */
export async function fetchLetterSigImage(sb: SupabaseClient, letterId: string): Promise<string | undefined> {
  const { data, error } = await sb.from('service_letters').select('sig_image').eq('id', letterId).maybeSingle()
  if (error) throw new Error(`โหลดลายเซ็นไม่สำเร็จ: ${error.message}`)
  return optStr(data?.sig_image)
}

const LETTER_LIST_COLS = [
  'id', 'letter_no', 'letter_date', 'category', 'letter_type', 'status', 'recipient', 'recipient_org', 'subject',
  'reference', 'enclosure', 'body', 'body2', 'attention', 'site', 'tech_list', 'job_id', 'cc',
  'signer_id', 'signer_name', 'signer_position', 'warranty_type', 'warranty_start', 'warranty_end', 'warranty_detail',
  'created_by', 'created_at',
].join(',')   // ไม่มี sig_image (ดู fetchLetterSigImage) · contract_no (0101) / updated_* (0103) ต่อท้ายใน qLetters
async function qLetters(sb: SupabaseClient): Promise<Row[]> {
  const sel = (cols: string) => sb.from('service_letters').select(cols).order('created_at', { ascending: false }).limit(2000)
  // [0101] contract_no — ถ้ายังไม่รัน 0101 คอลัมน์ไม่มี ⇒ โหลดแบบเดิม (ไม่งั้นรายการจดหมายหายทั้งหน้า)
  let { data, error } = await sel(`${LETTER_LIST_COLS},contract_no,updated_by,updated_at,closing_text`)
  // [0104] closing_text — ยังไม่รัน 0104 ⇒ ถอยไปโหลดแบบ 0103 (คำลงท้ายแสดงค่ามาตรฐาน)
  if (error && /closing_text/.test(error.message)) ({ data, error } = await sel(`${LETTER_LIST_COLS},contract_no,updated_by,updated_at`))
  // [0103] updated_* — ยังไม่รัน 0103 ⇒ ถอยไปโหลดแบบเดิม
  if (error && /updated_/.test(error.message)) ({ data, error } = await sel(`${LETTER_LIST_COLS},contract_no`))
  if (error && /contract_no/.test(error.message)) ({ data, error } = await sel(LETTER_LIST_COLS))
  if (error) {
    if (/does not exist|schema cache|PGRST205/i.test(error.message)) return []   // ยังไม่รัน 0100
    throw new Error(`โหลด service_letters ไม่สำเร็จ: ${error.message}`)
  }
  return (data ?? []) as unknown as Row[]
}

export async function loadAll(sb: SupabaseClient): Promise<DB> {
  const [profiles, items, stocks, units, jobs, allocs, accStock, accReqs, prs, pos, approvals, approvalComments, audits, notifs, reads, visits, unitInstalls, members, assigns, movements, payments, drawings, prices, boms, bomLines, shareLinks, unitFiles, paymentFiles, dueExts, warranties, closeoutFiles, stockReturns, letters, letterFiles, signers] =
    await Promise.all([
      q(sb, 'profiles'),
      q(sb, 'items', { col: 'code', limit: 10000 }),
      q(sb, 'project_stocks', { col: 'created_at' }),
      q(sb, 'lbs_units', { col: 'serial_lvb' }),
      q(sb, 'jobs', { col: 'created_at' }),
      q(sb, 'stock_allocations', { col: 'performed_at' }),
      q(sb, 'accessory_stock'),
      q(sb, 'job_accessory_requests', { col: 'created_at' }),
      q(sb, 'purchase_requisitions', { col: 'created_at' }),
      q(sb, 'purchase_orders', { col: 'created_at' }),
      q(sb, 'approval_requests', { col: 'requested_at' }),
      q(sb, 'approval_comments', { col: 'created_at' }),
      q(sb, 'audit_logs', { col: 'created_at', asc: false, limit: 500 }),
      // ⚠️ ต้อง asc:false — ดึง "ใหม่สุด 300" แล้วกลับด้านตอน map ด้านล่าง
      //    เดิม asc:true ได้ "เก่าสุด 300" → เกิน 300 แถวแล้วแจ้งเตือนใหม่ไม่เคยโหลดมาเลย
      //    และ dispatchLine ที่เช็ค lineStatus='pending' จาก slice นี้ก็หยุดส่ง LINE ทั้งระบบเงียบ ๆ
      q(sb, 'notifications', { col: 'created_at', asc: false, limit: 300 }),
      q(sb, 'notification_reads'),
      q(sb, 'job_site_visits', { col: 'performed_at' }),
      q(sb, 'unit_installations', { col: 'performed_at' }),
      q(sb, 'team_members', { col: 'created_at' }),
      q(sb, 'job_assignments', { col: 'assigned_at' }),
      q(sb, 'stock_movements', { col: 'performed_at', asc: false, limit: 1000 }),
      q(sb, 'job_payments', { col: 'created_at' }),
      q(sb, 'std_drawings', { col: 'title' }),
      q(sb, 'std_prices', { col: 'title' }),
      q(sb, 'std_boms', { col: 'title' }),
      q(sb, 'std_bom_lines', { col: 'created_at' }),
      q(sb, 'public_share_links', { col: 'created_at', asc: false }),   // 0069 (ตารางเล็ก)
      q(sb, 'lbs_unit_files', { col: 'uploaded_at', asc: false }),      // 0074 — เอกสารแนบรายเครื่อง
      q(sb, 'job_payment_files', { col: 'uploaded_at', asc: false }),   // 0076 — เอกสารแนบรายงวดเงิน
      q(sb, 'job_due_extensions', { col: 'created_at' }),               // 0075 — ประวัติเลื่อนกำหนดส่ง
      qOptional(sb, 'job_warranties', { col: 'start_date' }),              // 0079 — Warranty
      qOptional(sb, 'job_closeout_files', { col: 'uploaded_at', asc: false }), // 0079 — เอกสารรับมอบ
      qOptional(sb, 'stock_return_requests', { col: 'requested_at', asc: false, limit: 2000 }), // 0080
      qLetters(sb),                                                         // 0100 — จดหมาย (ไม่มีลายเซ็น)
      qOptional(sb, 'service_letter_files', { col: 'uploaded_at', asc: false }),
      qOptional(sb, 'letter_signers', { col: 'sort_order' }),
    ])

  const readsByNotif = new Map<string, string[]>()
  reads.forEach(r => {
    const arr = readsByNotif.get(r.notification_id) ?? []
    arr.push(r.user_id)
    readsByNotif.set(r.notification_id, arr)
  })
  const reqIdsByPr = new Map<string, string[]>()
  accReqs.forEach(r => {
    if (!r.pr_id) return
    const arr = reqIdsByPr.get(r.pr_id) ?? []
    arr.push(r.id)
    reqIdsByPr.set(r.pr_id, arr)
  })

  return {
    users: profiles.map(mapUser),
    // 0069 — ไม่มี token จริงในนี้ ฝั่ง server เก็บแต่ hash (ตัวเต็มโชว์ครั้งเดียวตอนสร้าง)
    publicShareLinks: shareLinks.map(mapShareLink),
    items: items.map(mapItem),
    projectStocks: stocks.map(mapStock),
    lbsUnits: units.map(mapUnit),
    lbsUnitFiles: unitFiles.map(mapUnitFile),
    jobs: jobs.map(mapJob),
    allocations: allocs.map(mapAlloc),
    accessoryStock: accStock.map(r => ({
      itemId: r.item_id, qtyOnHand: Number(r.qty_on_hand),
      avgUnitCost: r.avg_unit_cost != null ? Number(r.avg_unit_cost) : undefined,
      lotNo: r.lot_no ?? undefined,
    })),
    accessoryRequests: accReqs.map(mapAccReq),
    prs: prs.map(r => mapPr(r, reqIdsByPr.get(r.id) ?? [])),
    pos: pos.map(mapPo),
    approvalRequests: approvals.map(mapApproval),
    approvalComments: approvalComments.map(mapApprovalComment),
    auditLogs: audits.map(mapAudit),
    // กลับด้านให้เป็น เก่า→ใหม่ เหมือน demo mode (logic.ts ต่อท้าย array) — TopBar/NotificationsPage
    // reverse() เองอีกชั้นเพื่อโชว์ใหม่สุดก่อน ถ้าไม่กลับด้านที่นี่ทั้ง 2 หน้าจะเรียงกลับหัว
    notifications: [...notifs].reverse().map(r => mapNotif(r, readsByNotif.get(r.id) ?? [])),
    siteVisits: visits.map(mapSiteVisit),
    unitInstallations: unitInstalls.map(mapUnitInstall),
    teamMembers: members.map(mapTeamMember),
    jobAssignments: assigns.map(mapJobAssignment),
    stockMovements: movements.map(mapStockMovement),
    jobPayments: payments.map(mapJobPayment),
    jobPaymentFiles: paymentFiles.map(mapPaymentFile),
    jobWarranties: warranties.map(mapWarranty),
    jobCloseoutFiles: closeoutFiles.map(mapCloseoutFile),
    stockReturns: stockReturns.map(mapStockReturn),
    // เรียง เก่า→ใหม่ ให้ตรงกับ demo (logic.ts ต่อท้าย array) — jobDueExtension ใช้ลำดับ append
    // เป็นตัวตัดสินที่ 2 เมื่อ createdAt เท่ากัน กลับด้านที่นี่แล้ว "ล่าสุด" จะชี้ผิดตัว
    jobDueExtensions: dueExts.map(mapDueExtension),
    stdDrawings: drawings.map(mapStdDrawing),
    stdPrices: prices.map(mapStdPrice),
    stdBoms: boms.map(mapStdBom),
    stdBomLines: bomLines.map(mapStdBomLine),
    serviceLetters: letters.map(mapServiceLetter),
    serviceLetterFiles: letterFiles.map(mapLetterFile),
    letterSigners: signers.map(mapLetterSigner),
  }
}

// payload รายเครื่องที่ส่งเข้า rpc_import_units_to_stock (0048) — key ต้องตรงกับที่ SQL อ่าน
interface UnitPayload {
  lvb: string; om: string; cost?: number
  contractNo?: string                   // เลขที่สัญญาขาย (0073)
  customer?: string; phone?: string; location?: string
  planPo?: string                       // Plan PO receipt (0053)
  fob?: string; leadDays?: number       // FOB date + ระยะขนส่ง (0049)
  planPoReceipt?: string; planDelivery?: string
}
const toUnitJson = (u: UnitPayload) => ({
  lvb: u.lvb, om: u.om, cost: u.cost ?? null, contract_no: u.contractNo ?? null,
  customer: u.customer ?? null, phone: u.phone ?? null, location: u.location ?? null,
  plan_po: u.planPo ?? null,
  fob: u.fob ?? null, lead_days: u.leadDays ?? null,
  plan_po_receipt: u.planPoReceipt ?? null, plan_delivery: u.planDelivery ?? null,
})

async function rpc(sb: SupabaseClient, fn: string, params: Record<string, unknown>): Promise<void> {
  const { error } = await sb.rpc(fn, params)
  if (error) throw new Error(error.message)
}

/**
 * บันทึกงวดเงินแล้วคืน **id ของงวดที่เพิ่งสร้าง** (0076)
 * rpc() ตัวกลางคืน void — แต่โมดัล "เพิ่มงวด" ต้องได้ id ทันทีเพื่อแนบไฟล์ที่ผู้ใช้เลือกไว้ต่อ
 * (ไม่งั้นต้องบันทึก → ปิด → เปิดใหม่เพื่อแนบ) · ต่อ reload เองที่ StoreContext เหมือน createShareLink
 */
export async function addJobPaymentRemote(
  sb: SupabaseClient,
  p: { jobId: string; payType: PaymentType; orderNum?: string; packId?: string; invoiceNo?: string; invoiceDate?: string; percent?: number; amount?: number; paidAt?: string; note?: string },
): Promise<string> {
  const { data, error } = await sb.rpc('rpc_add_job_payment', {
    p_job_id: p.jobId, p_type: p.payType, p_invoice_no: p.invoiceNo ?? null,
    p_invoice_date: p.invoiceDate || null, p_percent: p.percent ?? null, p_amount: p.amount ?? null,
    p_paid_at: p.paidAt || null, p_note: p.note ?? null,
    p_order_num: p.orderNum || null, p_pack_id: p.packId || null,   // 0088
  })
  if (error) throw new Error(error.message)
  if (!data) throw new Error('บันทึกงวดเงินแล้วแต่ไม่ได้ id กลับมา — ยังไม่ได้รัน migration 0076 หรือเปล่า?')
  return String(data)
}

/**
 * สร้างลิงก์สาธารณะ — **server เป็นคนสุ่ม token** แล้วคืนตัวเต็มกลับมาครั้งเดียว (0069)
 * ⚠️ ไม่ให้ client สุ่มเองแล้วส่งไปเก็บ: client ที่เขียนพลาด/ถูกแก้ อาจตั้ง token ที่เดาง่าย
 *    แล้วข้อมูลหลุดถึงคนนอกโดยไม่มีใครรู้ · ฝั่ง DB เก็บแต่ sha256 ของ token
 */
export async function createShareLinkRemote(
  sb: SupabaseClient, p: { projectStockId?: string; label?: string },
): Promise<string> {
  const { data, error } = await sb.rpc('rpc_create_share_link', {
    p_project_stock_id: p.projectStockId ?? null, p_label: p.label ?? null,
  })
  if (error) throw new Error(error.message)
  if (!data) throw new Error('สร้างลิงก์ไม่สำเร็จ — server ไม่ได้คืน token')
  return String(data)
}

/**
 * อ่านข้อมูลคลังผ่าน token — **เรียกได้โดยไม่ต้อง login** (RPC เปิดให้ role anon)
 * ⚠️ ใช้ anon key ที่อยู่ใน bundle อยู่แล้ว · การกรองฟิลด์ทำฝั่ง SQL ไม่ใช่ที่นี่
 */
export async function fetchPublicStockView(
  sb: SupabaseClient, token: string,
): Promise<PublicStockView> {
  const { data, error } = await sb.rpc('rpc_public_lbs_stock', { p_token: token })
  if (error) throw new Error(error.message)
  if (!data) throw new Error('ลิงก์ไม่ถูกต้อง หรือถูกเพิกถอนไปแล้ว')
  return data as PublicStockView
}

// map action ชื่อเดียวกับ demo mode → RPC ฝั่ง server
export function remoteActions(sb: SupabaseClient) {
  return {
    createProjectStock: (p: { stockNo: string; itemId: string; units: { lvb: string; om: string; cost?: number }[]; notes?: string; poNo?: string }) =>
      rpc(sb, 'rpc_create_project_stock', { p_stock_no: p.stockNo, p_item_id: p.itemId, p_units: p.units, p_notes: p.notes ?? null, p_po_no: p.poNo ?? null }),
    addUnitsToStock: (p: { stockId: string; units: { lvb: string; om: string; cost?: number }[] }) =>
      rpc(sb, 'rpc_add_units_to_stock', { p_stock_id: p.stockId, p_units: p.units }),
    // 0048: payload เดิม (lvb/om/cost) + ข้อมูลแผน · key ต้องตรงกับที่ RPC อ่าน (u->>'...')
    importUnitsToStock: (p: { stockId: string; newUnits: UnitPayload[]; updateUnits: UnitPayload[] }) =>
      rpc(sb, 'rpc_import_units_to_stock', {
        p_stock_id: p.stockId,
        p_new_units: p.newUnits.map(toUnitJson),
        p_update_units: p.updateUnits.map(toUnitJson),
      }),
    updateProjectStock: (p: { stockId: string; notes: string; status: 'open' | 'closed'; poNo?: string }) =>
      rpc(sb, 'rpc_update_project_stock', { p_stock_id: p.stockId, p_notes: p.notes, p_status: p.status, p_po_no: p.poNo ?? null }),
    deleteProjectStock: (p: { stockId: string }) =>
      rpc(sb, 'rpc_delete_project_stock', { p_stock_id: p.stockId }),
    updateUnitInfo: (p: { unitId: string; serialLvb: string; serialOm: string }) =>
      rpc(sb, 'rpc_update_unit_info', { p_unit_id: p.unitId, p_serial_lvb: p.serialLvb, p_serial_om: p.serialOm }),
    // 0043/0049 — ฟอร์มส่งครบทุกช่องทุกครั้ง: null = ล้างค่า ไม่ใช่ "ไม่เปลี่ยน"
    // 0087 — ส่ง p_contract_no กลับมา (ยกเลิกทะเบียนสัญญา) · เลขซ้ำกับเครื่องอื่นได้
    updateUnitPlan: (p: { unitId: string; unitCost?: number; contractNo?: string; planCustomerName?: string; planContactPhone?: string; planInstallLocation?: string; planPoDate?: string; fobDate?: string; etaLeadDays?: number; planPoReceiptDate?: string; planDeliveryDate?: string }) =>
      rpc(sb, 'rpc_update_unit_plan', {
        p_unit_id: p.unitId, p_unit_cost: p.unitCost ?? null, p_contract_no: p.contractNo || null,
        p_customer_name: p.planCustomerName ?? null, p_contact_phone: p.planContactPhone ?? null,
        p_install_location: p.planInstallLocation ?? null,
        p_plan_po_date: p.planPoDate || null,
        p_fob_date: p.fobDate || null, p_lead_days: p.etaLeadDays ?? null,
        p_plan_po_receipt: p.planPoReceiptDate || null, p_plan_delivery: p.planDeliveryDate || null,
      }),
    // 0074 — เอกสารแนบรายเครื่อง · ไฟล์จริงถูกอัปโหลดเข้า private bucket จาก UI ก่อน แล้วค่อยลงแถว
    addUnitFile: (p: { unitId: string; fileName: string; filePath: string; mimeType: string; sizeBytes: number; note?: string }) =>
      rpc(sb, 'rpc_add_unit_file', {
        p_unit_id: p.unitId, p_file_name: p.fileName, p_file_path: p.filePath,
        p_mime_type: p.mimeType, p_size_bytes: p.sizeBytes, p_note: p.note || null,
      }),
    deleteUnitFile: (p: { fileId: string }) => rpc(sb, 'rpc_delete_unit_file', { p_file_id: p.fileId }),
    // 0086 — ย้ายเครื่องไปจุดติดตั้งอื่นของ Job · siteId ว่าง = จุดที่ 1
    assignUnitSite: (p: { jobId: string; unitIds: string[]; siteId?: string }) =>
      rpc(sb, 'rpc_assign_unit_site', { p_job_id: p.jobId, p_unit_ids: p.unitIds, p_site_id: p.siteId || null }),
    // ตั้ง FOB date + ระยะขนส่ง ทั้งคลังในครั้งเดียว (0049)
    setStockFob: (p: { stockId: string; fobDate: string; leadDays?: number; overwrite: boolean }) =>
      rpc(sb, 'rpc_set_stock_fob', {
        p_stock_id: p.stockId, p_fob_date: p.fobDate,
        p_lead_days: p.leadDays ?? null, p_overwrite: p.overwrite,
      }),
    createJob: (p: { jobNo: string; customerName: string; contactPhone?: string; scope: string; installLocation: string; requiredDate: string; lbsQtyRequired: number; budgetSalePrice?: number; budgetCosts?: BudgetCosts; installSites?: { id?: string; location: string; requiredDate: string; lat?: number; lng?: number }[]; planLat?: number; planLng?: number }) =>
      rpc(sb, 'rpc_create_job', { p_job_no: p.jobNo, p_customer: p.customerName, p_phone: p.contactPhone ?? null, p_scope: p.scope, p_location: p.installLocation, p_required_date: p.requiredDate || null, p_qty: p.lbsQtyRequired, p_sale_price: p.budgetSalePrice ?? null, p_costs: p.budgetCosts ?? null, p_install_sites: p.installSites ?? null, p_plan_lat: p.planLat ?? null, p_plan_lng: p.planLng ?? null }),
    updateJob: (p: { jobId: string; jobNo: string; customerName: string; contactPhone?: string; scope: string; installLocation: string; requiredDate: string; lbsQtyRequired: number; budgetSalePrice?: number; budgetCosts?: BudgetCosts; installSites?: { id?: string; location: string; requiredDate: string; lat?: number; lng?: number }[]; planLat?: number; planLng?: number }) =>
      rpc(sb, 'rpc_update_job', { p_job_id: p.jobId, p_job_no: p.jobNo, p_customer: p.customerName, p_phone: p.contactPhone ?? null, p_scope: p.scope, p_location: p.installLocation, p_required_date: p.requiredDate || null, p_qty: p.lbsQtyRequired, p_sale_price: p.budgetSalePrice ?? null, p_costs: p.budgetCosts ?? null, p_install_sites: p.installSites ?? null, p_plan_lat: p.planLat ?? null, p_plan_lng: p.planLng ?? null }),
    updateJobBudget: (p: { jobId: string; budgetSalePrice?: number; budgetCosts?: BudgetCosts }) =>
      rpc(sb, 'rpc_update_job_budget', { p_job_id: p.jobId, p_sale_price: p.budgetSalePrice ?? null, p_costs: p.budgetCosts ?? null }),
    deleteDraftJob: (p: { jobId: string }) => rpc(sb, 'rpc_delete_draft_job', { p_job_id: p.jobId }),
    drawLbs: (p: { jobId: string; stockId: string; unitIds: string[] }) =>
      rpc(sb, 'rpc_draw_lbs', { p_job_id: p.jobId, p_stock_id: p.stockId, p_unit_ids: p.unitIds }),
    returnLbs: (p: { jobId: string; unitIds: string[]; targetStockId: string; note?: string }) =>
      rpc(sb, 'rpc_return_lbs', { p_job_id: p.jobId, p_unit_ids: p.unitIds, p_target_stock_id: p.targetStockId, p_note: p.note ?? null }),
    swapLbs: (p: { jobId: string; allocatedUnitId: string; stockUnitId: string; reason: string }) =>
      rpc(sb, 'rpc_swap_lbs', { p_job_id: p.jobId, p_allocated_unit_id: p.allocatedUnitId, p_stock_unit_id: p.stockUnitId, p_reason: p.reason }),
    addAccessoryRequest: (p: { jobId: string; itemId: string; qty: number; source: 'central_stock' | 'purchasing'; unitPrice?: number; phaseBudget?: string }) =>
      rpc(sb, 'rpc_add_accessory_request', { p_job_id: p.jobId, p_item_id: p.itemId, p_qty: p.qty, p_source: p.source, p_unit_price: p.unitPrice ?? null, p_phase_budget: p.phaseBudget ?? null }),
    updateAccessoryRequestQty: (p: { requestId: string; qty: number }) =>
      rpc(sb, 'rpc_update_accessory_request_qty', { p_request_id: p.requestId, p_qty: p.qty }),
    updateAccessoryRequestPrice: (p: { requestId: string; unitPrice?: number }) =>
      rpc(sb, 'rpc_update_accessory_request_price', { p_request_id: p.requestId, p_unit_price: p.unitPrice ?? null }),
    updatePoLinePrice: (p: { requestId: string; unitPrice?: number }) =>
      rpc(sb, 'rpc_update_po_line_price', { p_request_id: p.requestId, p_unit_price: p.unitPrice ?? null }),
    // ลิงก์สาธารณะดูคลัง LBS (0069) — createShareLink ถูก override ใน StoreContext
    // เพราะต้อง **คืนค่า token** ที่ server สุ่มให้ (rpc() ตัวกลางทิ้ง data ทุกครั้ง)
    revokeShareLink: (p: { linkId: string }) =>
      rpc(sb, 'rpc_revoke_share_link', { p_link_id: p.linkId }),
    // ตัดจำหน่ายของเหลือที่ Job (0068) — ไม่เข้าคลัง ไม่แตะยอด accessory_stock
    writeOffJobMaterial: (p: { requestId: string; qty: number; reason: string }) =>
      rpc(sb, 'rpc_write_off_job_material', {
        p_request_id: p.requestId, p_qty: p.qty, p_reason: p.reason,
      }),
    // 0080 — คืน/โอนเข้าคลังผ่าน Purchasing ตรวจรับ · ย้อนการโอน · ตรวจนับคลัง
    requestStockReturn: (p: { requestId: string; kind: StockReturnKind; qty: number; note?: string }) =>
      rpc(sb, 'rpc_request_stock_return', { p_request_id: p.requestId, p_kind: p.kind, p_qty: p.qty, p_note: p.note ?? null }),
    cancelStockReturn: (p: { id: string }) => rpc(sb, 'rpc_cancel_stock_return', { p_id: p.id }),
    receiveStockReturn: (p: { id: string; receivedQty: number; note?: string }) =>
      rpc(sb, 'rpc_receive_stock_return', { p_id: p.id, p_received_qty: p.receivedQty, p_note: p.note ?? null }),
    rejectStockReturn: (p: { id: string; reason: string }) =>
      rpc(sb, 'rpc_reject_stock_return', { p_id: p.id, p_reason: p.reason }),
    reverseStockMovement: (p: { movementId: string; destination: 'field' | 'job'; reason: string }) =>
      rpc(sb, 'rpc_reverse_stock_movement', { p_movement_id: p.movementId, p_destination: p.destination, p_reason: p.reason }),
    importStockCount: (p: { rows: { itemId: string; qty?: number; unitCost?: number }[]; reason: string }) =>
      rpc(sb, 'rpc_import_stock_count', {
        p_rows: p.rows.map(r => ({ item_id: r.itemId, qty: r.qty ?? null, unit_cost: r.unitCost ?? null })),
        p_reason: p.reason,
      }),
    // Payment ต่อ Job (0044) — Project เจ้าของงาน + Manage
    // ⚠️ ตัวจริงถูกแทนที่ที่ StoreContext ด้วย addJobPaymentRemote (ต้องคืน id ให้โมดัลผูกไฟล์ต่อ)
    //    คงไว้ที่นี่เพื่อให้ act มีคีย์ครบตอน Object.fromEntries — อย่าลบ
    addJobPayment: (p: { jobId: string; payType: PaymentType; orderNum?: string; packId?: string; invoiceNo?: string; invoiceDate?: string; percent?: number; amount?: number; paidAt?: string; note?: string }) =>
      rpc(sb, 'rpc_add_job_payment', {
        p_job_id: p.jobId, p_type: p.payType, p_invoice_no: p.invoiceNo ?? null,
        p_invoice_date: p.invoiceDate || null, p_percent: p.percent ?? null, p_amount: p.amount ?? null,
        p_paid_at: p.paidAt || null, p_note: p.note ?? null,
        p_order_num: p.orderNum || null, p_pack_id: p.packId || null,   // 0088
      }),
    updateJobPayment: (p: { paymentId: string; orderNum?: string; packId?: string; invoiceNo?: string; invoiceDate?: string; percent?: number; amount?: number; paidAt?: string; note?: string; editReason?: string; recalc?: boolean }) =>
      rpc(sb, 'rpc_update_job_payment', {
        p_payment_id: p.paymentId, p_invoice_no: p.invoiceNo ?? null,
        p_invoice_date: p.invoiceDate || null, p_percent: p.percent ?? null, p_amount: p.amount ?? null,
        p_paid_at: p.paidAt || null, p_note: p.note ?? null,
        p_order_num: p.orderNum || null, p_pack_id: p.packId || null,   // 0088
        p_edit_reason: p.editReason?.trim() || null, p_recalc: !!p.recalc,   // 0092
      }),
    deleteJobPayment: (p: { paymentId: string }) => rpc(sb, 'rpc_delete_job_payment', { p_payment_id: p.paymentId }),
    // 0076 — เอกสารแนบรายงวด · ไฟล์จริงถูกอัปโหลดเข้า private bucket จาก UI ก่อน แล้วค่อยลงแถว
    addPaymentFile: (p: { paymentId: string; fileName: string; filePath: string; mimeType: string; sizeBytes: number; note?: string }) =>
      rpc(sb, 'rpc_add_payment_file', {
        p_payment_id: p.paymentId, p_file_name: p.fileName, p_file_path: p.filePath,
        p_mime_type: p.mimeType, p_size_bytes: p.sizeBytes, p_note: p.note || null,
      }),
    deletePaymentFile: (p: { fileId: string }) => rpc(sb, 'rpc_delete_payment_file', { p_file_id: p.fileId }),
    // 0075 — ขยาย/แก้กำหนดส่ง · required_date ไม่ถูกแตะ (เก็บเป็นกำหนดตามสัญญา)
    extendJobDue: (p: { jobId: string; newDueDate: string; reason: string }) =>
      rpc(sb, 'rpc_extend_job_due', { p_job_id: p.jobId, p_new_due: p.newDueDate, p_reason: p.reason }),
    deleteJobDueExtension: (p: { extensionId: string }) =>
      rpc(sb, 'rpc_delete_job_due_extension', { p_ext_id: p.extensionId }),
    cancelAccessoryRequest: (p: { requestId: string }) => rpc(sb, 'rpc_cancel_accessory_request', { p_request_id: p.requestId }),
    deleteAccessoryRequest: (p: { requestId: string }) => rpc(sb, 'rpc_delete_accessory_request', { p_request_id: p.requestId }),
    createPR: (p: { jobId: string; requestIds: string[] }) =>
      rpc(sb, 'rpc_create_pr', { p_job_id: p.jobId, p_request_ids: p.requestIds }),
    // แก้เลข PR ให้ตรงเอกสารจริง (0047) — เฉพาะใบที่ยังไม่ออก PO
    updatePrNo: (p: { prId: string; prNo: string }) => rpc(sb, 'rpc_update_pr_no', { p_pr_id: p.prId, p_pr_no: p.prNo }),
    rejectPR: (p: { prId: string; reason: string }) => rpc(sb, 'rpc_reject_pr', { p_pr_id: p.prId, p_reason: p.reason }),
    createPO: (p: { prId: string; poNo: string; supplierName: string; expectedDate: string; requestIds?: string[] }) =>
      rpc(sb, 'rpc_create_po', { p_pr_id: p.prId, p_po_no: p.poNo, p_supplier: p.supplierName, p_expected_date: p.expectedDate || null, p_request_ids: p.requestIds && p.requestIds.length ? p.requestIds : null }),
    cancelPO: (p: { poId: string; reason: string }) =>
      rpc(sb, 'rpc_cancel_po', { p_po_id: p.poId, p_reason: p.reason }),
    receivePOItems: (p: { poId: string; receipts: { requestId: string; qty: number }[] }) =>
      rpc(sb, 'rpc_receive_po_items', { p_po_id: p.poId, p_receipts: p.receipts.map(r => ({ request_id: r.requestId, qty: r.qty })) }),
    // 0070 — แก้จำนวนสั่งใน PO / ตัดรายการที่สั่งเกินออก (qty 0 = ตัดทิ้งทั้งบรรทัด)
    adjustPoLine: (p: { requestId: string; qtyRequested: number; reason: string }) =>
      rpc(sb, 'rpc_adjust_po_line', { p_request_id: p.requestId, p_qty: p.qtyRequested, p_reason: p.reason }),
    issueJob: (p: { jobId: string; startDate: string; endDate: string; location: string; note?: string }) =>
      rpc(sb, 'rpc_issue_job', { p_job_id: p.jobId, p_start_date: p.startDate || null, p_end_date: p.endDate || null, p_location: p.location, p_note: p.note ?? null }),
    // 0059 — เบิกแยกส่วน · p_unit_ids/p_request_ids = null หมายถึง "ทุกอย่างที่ Ready"
    issueJobLbs: (p: { jobId: string; unitIds?: string[]; startDate?: string; endDate?: string; location?: string; note?: string }) =>
      rpc(sb, 'rpc_issue_job_lbs', {
        p_job_id: p.jobId, p_unit_ids: p.unitIds?.length ? p.unitIds : null,
        p_start_date: p.startDate || null, p_end_date: p.endDate || null,
        p_location: p.location ?? null, p_note: p.note ?? null,
      }),
    // 0067 — เบิกทีละจำนวน: ส่ง p_qtys เรียงตำแหน่งให้ตรงกับ p_request_ids (null = เบิกที่ค้างทั้งหมด)
    //   ⚠️ RPC เปลี่ยน signature (เพิ่ม p_qtys) ⇒ ต้องรัน migration 0067 ก่อน deploy frontend
    //      ไม่งั้นได้ PGRST202 (หา signature ใหม่ไม่เจอ)
    issueJobAccessory: (p: {
      jobId: string; requestIds?: string[]; qtys?: Record<string, number>
      startDate?: string; endDate?: string; location?: string; note?: string
    }) => {
      const ids = p.requestIds?.length ? p.requestIds : null
      return rpc(sb, 'rpc_issue_job_accessory', {
        p_job_id: p.jobId, p_request_ids: ids,
        p_qtys: ids && p.qtys ? ids.map(id => p.qtys?.[id] ?? null) : null,
        p_start_date: p.startDate || null, p_end_date: p.endDate || null,
        p_location: p.location ?? null, p_note: p.note ?? null,
      })
    },
    confirmInstall: (p: { jobId: string; installedDate: string; note?: string; checkinLat?: number; checkinLng?: number; photoUrl?: string }) =>
      rpc(sb, 'rpc_confirm_install', { p_job_id: p.jobId, p_installed_date: p.installedDate, p_note: p.note ?? null, p_lat: p.checkinLat ?? null, p_lng: p.checkinLng ?? null, p_photo_url: p.photoUrl ?? null }),
    logSiteVisit: (p: { jobId: string; outcome: 'rescheduled' | 'failed'; reason: string; newStartDate?: string; newEndDate?: string }) =>
      rpc(sb, 'rpc_log_site_visit', { p_job_id: p.jobId, p_outcome: p.outcome, p_reason: p.reason, p_new_start_date: p.newStartDate ?? null, p_new_end_date: p.newEndDate ?? null }),
    // ยืนยันติดตั้งรายเครื่อง (0035)
    confirmUnitInstall: (p: { unitId: string; installedDate: string; checkinLat?: number; checkinLng?: number; photoUrl?: string; installedByMemberId?: string; note?: string }) =>
      rpc(sb, 'rpc_confirm_unit_install', { p_unit_id: p.unitId, p_installed_date: p.installedDate, p_lat: p.checkinLat ?? null, p_lng: p.checkinLng ?? null, p_photo_url: p.photoUrl ?? null, p_member_id: p.installedByMemberId ?? null, p_note: p.note ?? null }),
    blockUnitInstall: (p: { unitId: string; reason: string }) =>
      rpc(sb, 'rpc_block_unit_install', { p_unit_id: p.unitId, p_reason: p.reason }),
    closeJobInstall: (p: { jobId: string; note?: string; hasIssues?: boolean; issueDetail?: string; issueFileUrl?: string; closeout?: CloseoutInput }) =>
      rpc(sb, 'rpc_close_job_install', {
        p_job_id: p.jobId, p_note: p.note ?? null,
        p_has_issues: p.hasIssues ?? null,
        p_issue_detail: p.issueDetail ?? null,
        p_issue_file_url: p.issueFileUrl ?? null,
        ...closeoutParams(p.closeout),                       // 0079 — เอกสารรับมอบ + Warranty
      }),
    // 0079 — บันทึกย้อนหลัง/แก้ไข · แนบเพิ่ม · ลบไฟล์ (ใบที่ปิดแล้ว)
    setJobCloseout: (p: { jobId: string } & CloseoutInput) =>
      rpc(sb, 'rpc_set_job_closeout', { p_job_id: p.jobId, ...closeoutParams(p) }),
    addCloseoutFile: (p: { jobId: string } & CloseoutFileInput) =>
      rpc(sb, 'rpc_add_closeout_file', { p_job_id: p.jobId, p_file: closeoutFileParam(p) }),
    deleteCloseoutFile: (p: { fileId: string }) =>
      rpc(sb, 'rpc_delete_closeout_file', { p_file_id: p.fileId }),
    // 0100 — Service Letter (createServiceLetter ต่อใน StoreContext เพราะต้องคืนเลขที่)
    //   ลบจดหมาย/ไฟล์: RPC คืน path → ลบไฟล์ใน bucket ต่อ (หลังแถวหายแล้ว · storage policy ให้ลบเฉพาะไฟล์ที่ไม่มีแถวอ้างถึง)
    // [Word 2026-11-26] แก้จดหมายที่ออกแล้ว — เลขที่/Job ฝั่ง server ไม่รับเปลี่ยน (0103)
    updateServiceLetter: (p: { letterId: string } & LetterInput) => {
      const { letterId, ...input } = p
      return rpc(sb, 'rpc_update_service_letter', { p_id: letterId, p: letterRpcPayload({ ...input, seqNo: undefined }) })
    },
    deleteServiceLetter: async (p: { letterId: string }) => {
      const { data, error } = await sb.rpc('rpc_delete_service_letter', { p_id: p.letterId })
      if (error) throw new Error(error.message)
      await removeLetterDocs(sb, (data as string[] | null) ?? [])
    },
    upsertLetterSigner: (p: { id?: string; fullName: string; position: string; sortOrder?: number; isActive?: boolean }) =>
      rpc(sb, 'rpc_upsert_letter_signer', {
        p_id: p.id ?? null, p_full_name: p.fullName, p_position: p.position,
        p_sort_order: p.sortOrder ?? null, p_is_active: p.isActive ?? true,
      }),
    addLetterFile: (p: { letterId: string; fileName: string; filePath: string; mimeType: string; sizeBytes: number }) =>
      rpc(sb, 'rpc_add_service_letter_file', {
        p_letter_id: p.letterId, p_file_path: p.filePath, p_file_name: p.fileName,
        p_mime_type: p.mimeType, p_size_bytes: p.sizeBytes,
      }),
    deleteLetterFile: async (p: { fileId: string }) => {
      const { data, error } = await sb.rpc('rpc_delete_service_letter_file', { p_id: p.fileId })
      if (error) throw new Error(error.message)
      if (data) await removeLetterDocs(sb, [String(data)])
    },
    // ทีมช่าง + มอบหมายงาน (0036)
    createTeamMember: (p: { firstName: string; lastName: string; phone: string; position: string; userId?: string }) =>
      rpc(sb, 'rpc_create_team_member', { p_first_name: p.firstName, p_last_name: p.lastName, p_phone: p.phone, p_position: p.position, p_user_id: p.userId ?? null }),
    updateTeamMember: (p: { memberId: string; firstName: string; lastName: string; phone: string; position: string; userId?: string; isActive: boolean }) =>
      rpc(sb, 'rpc_update_team_member', { p_member_id: p.memberId, p_first_name: p.firstName, p_last_name: p.lastName, p_phone: p.phone, p_position: p.position, p_user_id: p.userId ?? null, p_is_active: p.isActive }),
    deleteTeamMember: (p: { memberId: string }) =>
      rpc(sb, 'rpc_delete_team_member', { p_member_id: p.memberId }),
    assignJobTeam: (p: { jobId: string; memberIds: string[]; leadMemberId?: string }) =>
      rpc(sb, 'rpc_assign_job_team', { p_job_id: p.jobId, p_member_ids: p.memberIds, p_lead_member_id: p.leadMemberId ?? null }),
    cancelJob: (p: { jobId: string; reason: string; receivedAccessoryToCentral: boolean }) =>
      rpc(sb, 'rpc_cancel_job', { p_job_id: p.jobId, p_reason: p.reason, p_received_to_central: p.receivedAccessoryToCentral }),
    reopenJob: (p: { jobId: string; reason: string }) =>
      rpc(sb, 'rpc_reopen_job', { p_job_id: p.jobId, p_reason: p.reason }),
    // Division approval flow (0016) — payload camelCase → snake_case ให้ตรง SQL
    requestApproval: (p: { type: ApprovalType; jobId: string; payload: ApprovalPayload }) =>
      rpc(sb, 'rpc_request_approval', {
        p_type: p.type, p_job_id: p.jobId,
        p_payload: {
          ...(p.payload.requestIds !== undefined ? { request_ids: p.payload.requestIds } : {}),
          ...(p.payload.unitIds !== undefined ? { unit_ids: p.payload.unitIds } : {}),
          ...(p.payload.startDate !== undefined ? { start_date: p.payload.startDate } : {}),
          ...(p.payload.endDate !== undefined ? { end_date: p.payload.endDate } : {}),
          ...(p.payload.location !== undefined ? { location: p.payload.location } : {}),
          ...(p.payload.note !== undefined ? { note: p.payload.note } : {}),
          ...(p.payload.reason !== undefined ? { reason: p.payload.reason } : {}),
          ...(p.payload.receivedToCentral !== undefined ? { received_to_central: p.payload.receivedToCentral } : {}),
          ...(p.payload.swapAllocatedUnitId !== undefined ? { swap_allocated_unit_id: p.payload.swapAllocatedUnitId } : {}),
          ...(p.payload.swapStockUnitId !== undefined ? { swap_stock_unit_id: p.payload.swapStockUnitId } : {}),
        },
      }),
    // 0090 — ขอยกเลิกผลติดตั้ง (Service/Project) · เข้าคิว approval_requests เดียวกัน type revert_install
    requestRevertInstall: (p: { jobId: string; unitIds: string[]; reason: string }) =>
      rpc(sb, 'rpc_request_revert_install', { p_job_id: p.jobId, p_unit_ids: p.unitIds, p_reason: p.reason }),
    // 0094 — คืน LBS ที่เบิกแล้ว (ติดตั้งไม่ได้) เข้าคลัง · ขอแก้ข้อมูลหลังปิดงาน → รอ Division พิจารณา
    requestReturnLbs: (p: { jobId: string; unitIds: string[]; reason: string }) =>
      rpc(sb, 'rpc_request_return_lbs', { p_job_id: p.jobId, p_unit_ids: p.unitIds, p_reason: p.reason }),
    requestCloseoutCorrection: (p: { jobId: string; reason: string; correction: CloseoutCorrection }) =>
      rpc(sb, 'rpc_request_closeout_correction', { p_job_id: p.jobId, p_correction: correctionToRow(p.correction), p_reason: p.reason }),
    approveRequest: (p: { requestId: string }) =>
      rpc(sb, 'rpc_approve_request', { p_request_id: p.requestId }),
    rejectApprovalRequest: (p: { requestId: string; reason: string }) =>
      rpc(sb, 'rpc_reject_request', { p_request_id: p.requestId, p_reason: p.reason }),
    // ความเห็นผู้บริหาร (0050/0051) — VIP ↔ Division
    addApprovalComment: (p: { requestId: string; body: string }) =>
      rpc(sb, 'rpc_add_approval_comment', { p_request_id: p.requestId, p_body: p.body }),
    addStockComment: (p: { body: string }) =>
      rpc(sb, 'rpc_add_stock_comment', { p_body: p.body }),
    createItem: (p: { code: string; epicorCode?: string; name: string; uom: string; stockableCentrally: boolean; initialQty?: number; initialUnitCost?: number; initialLot?: string }) =>
      rpc(sb, 'rpc_create_item', { p_code: p.code, p_epicor_code: p.epicorCode ?? null, p_name: p.name, p_uom: p.uom, p_stockable: p.stockableCentrally, p_initial_qty: p.initialQty ?? 0, p_initial_unit_cost: p.initialUnitCost ?? null, p_initial_lot: p.initialLot ?? null }),
    updateItem: (p: { itemId: string; code: string; epicorCode?: string; name: string; uom: string; stockableCentrally: boolean }) =>
      rpc(sb, 'rpc_update_item', { p_item_id: p.itemId, p_code: p.code, p_epicor_code: p.epicorCode ?? null, p_name: p.name, p_uom: p.uom, p_stockable: p.stockableCentrally }),
    deleteItem: (p: { itemId: string }) => rpc(sb, 'rpc_delete_item', { p_item_id: p.itemId }),
    adjustAccessoryStock: (p: { itemId: string; newQty: number; note: string; unitCost?: number; lotNo?: string }) =>
      rpc(sb, 'rpc_adjust_accessory_stock', { p_item_id: p.itemId, p_new_qty: p.newQty, p_note: p.note, p_unit_cost: p.unitCost ?? null, p_lot_no: p.lotNo ?? null }),
    // แก้ Lot No. อย่างเดียว ไม่แตะยอด (0055) — เว้นว่าง = ล้าง Lot No.
    setStockLot: (p: { itemId: string; lotNo?: string }) =>
      rpc(sb, 'rpc_set_stock_lot', { p_item_id: p.itemId, p_lot_no: p.lotNo ?? null }),
    // ทำเบิก-Epicor (0064) — Purchasing + Manage
    markEpicorIssued: (p: { requestId: string; txnType: 'cust_ship' | 'issue_mis'; docNo?: string }) =>
      rpc(sb, 'rpc_mark_epicor_issued', { p_request_id: p.requestId, p_txn_type: p.txnType, p_doc_no: p.docNo ?? null }),
    undoEpicorIssued: (p: { requestId: string; reason: string }) =>
      rpc(sb, 'rpc_undo_epicor_issued', { p_request_id: p.requestId, p_reason: p.reason }),
    // Standard Drawing / BOM (0045) — แก้ได้ Project/Division/Manage
    // 0078 — เพิ่ม/แก้ผ่าน rpc_save_std_drawing ตัวเดียว · p_files = รายการไฟล์ทั้งชุดที่ต้องเหลือ
    createStdDrawing: (p: { title: string; drawingNo?: string; description?: string; files?: StdDrawingFile[] }) =>
      rpc(sb, 'rpc_save_std_drawing', {
        p_id: null, p_title: p.title, p_drawing_no: p.drawingNo ?? null, p_description: p.description ?? null,
        p_files: p.files ?? [], p_rev_note: null,
      }),
    updateStdDrawing: (p: { id: string; title: string; drawingNo?: string; description?: string; files?: StdDrawingFile[]; revNote?: string }) =>
      rpc(sb, 'rpc_save_std_drawing', {
        p_id: p.id, p_title: p.title, p_drawing_no: p.drawingNo ?? null, p_description: p.description ?? null,
        p_files: p.files ?? [], p_rev_note: p.revNote ?? null,
      }),
    deleteStdDrawing: (p: { id: string }) => rpc(sb, 'rpc_delete_std_drawing', { p_id: p.id }),
    // Standard Price list (0054) — กติกาเดียวกับ Drawing · p_file_url ว่าง = คงไฟล์เดิม
    createStdPrice: (p: { title: string; priceNo?: string; description?: string; fileUrl?: string; fileName?: string }) =>
      rpc(sb, 'rpc_create_std_price', {
        p_title: p.title, p_price_no: p.priceNo ?? null, p_description: p.description ?? null,
        p_file_url: p.fileUrl ?? null, p_file_name: p.fileName ?? null,
      }),
    updateStdPrice: (p: { id: string; title: string; priceNo?: string; description?: string; fileUrl?: string; fileName?: string; revNote?: string }) =>
      rpc(sb, 'rpc_update_std_price', {
        p_id: p.id, p_title: p.title, p_price_no: p.priceNo ?? null, p_description: p.description ?? null,
        p_file_url: p.fileUrl ?? null, p_file_name: p.fileName ?? null, p_rev_note: p.revNote ?? null,
      }),
    deleteStdPrice: (p: { id: string }) => rpc(sb, 'rpc_delete_std_price', { p_id: p.id }),
    createStdBom: (p: { title: string; bomNo?: string; description?: string }) =>
      rpc(sb, 'rpc_create_std_bom', { p_title: p.title, p_bom_no: p.bomNo ?? null, p_description: p.description ?? null }),
    updateStdBom: (p: { id: string; title: string; bomNo?: string; description?: string }) =>
      rpc(sb, 'rpc_update_std_bom', { p_id: p.id, p_title: p.title, p_bom_no: p.bomNo ?? null, p_description: p.description ?? null }),
    deleteStdBom: (p: { id: string }) => rpc(sb, 'rpc_delete_std_bom', { p_id: p.id }),
    addStdBomLine: (p: { bomId: string; itemId?: string; epicorCode?: string; name?: string; qty?: number; uom?: string; estUnitCost?: number; note?: string }) =>
      rpc(sb, 'rpc_add_std_bom_line', {
        p_bom_id: p.bomId, p_item_id: p.itemId ?? null, p_epicor_code: p.epicorCode ?? null,
        p_name: p.name ?? null, p_qty: p.qty ?? null, p_uom: p.uom ?? null,
        p_est_unit_cost: p.estUnitCost ?? null, p_note: p.note ?? null,
      }),
    updateStdBomLine: (p: { lineId: string; itemId?: string; epicorCode?: string; name?: string; qty?: number; uom?: string; estUnitCost?: number; note?: string }) =>
      rpc(sb, 'rpc_update_std_bom_line', {
        p_line_id: p.lineId, p_item_id: p.itemId ?? null, p_epicor_code: p.epicorCode ?? null,
        p_name: p.name ?? null, p_qty: p.qty ?? null, p_uom: p.uom ?? null,
        p_est_unit_cost: p.estUnitCost ?? null, p_note: p.note ?? null,
      }),
    deleteStdBomLine: (p: { lineId: string }) => rpc(sb, 'rpc_delete_std_bom_line', { p_line_id: p.lineId }),
    // Import Excel เข้า BOM (0046) — atomic ทั้งชุดใน RPC เดียว · replace = ลบรายการเดิมก่อน
    importStdBomLines: (p: { bomId: string; replace?: boolean; lines: { itemId?: string; epicorCode?: string; name?: string; qty?: number; uom?: string; estUnitCost?: number; note?: string }[] }) =>
      rpc(sb, 'rpc_import_std_bom_lines', {
        p_bom_id: p.bomId, p_replace: p.replace ?? false,
        p_lines: p.lines.map(l => ({
          item_id: l.itemId ?? null, epicor_code: l.epicorCode ?? null, name: l.name ?? null,
          qty: l.qty ?? null, uom: l.uom ?? null,
          est_unit_cost: l.estUnitCost ?? null, note: l.note ?? null,
        })),
      }),
    // สร้าง user + เปลี่ยนรหัสผ่านต้องใช้ service role → ผ่าน netlify function
    createUser: async (p: { email: string; fullName: string; department: Department; password: string }) => {
      await callAdminFn(sb, { action: 'create', ...p })
    },
    updateUser: async (p: { userId: string; email?: string; fullName: string; department: Department; password?: string; isActive: boolean }) => {
      // rpc_update_profile ก่อนเสมอ — มี guard "ปิดบัญชีตัวเองไม่ได้" ถ้าโดนปฏิเสธจะไม่ไป ban ต่อ
      await rpc(sb, 'rpc_update_profile', { p_user_id: p.userId, p_full_name: p.fullName, p_department: p.department, p_is_active: p.isActive })
      // เปลี่ยนอีเมล (login) ต้องใช้ service role → ผ่าน admin function (UI ส่ง email มาเฉพาะตอนเปลี่ยนจริง)
      if (p.email) await callAdminFn(sb, { action: 'set_email', userId: p.userId, email: p.email })
      if (p.password) await callAdminFn(sb, { action: 'set_password', userId: p.userId, password: p.password })
      // ปิด/เปิดบัญชีต้องตัดที่ระดับ auth ด้วย (F3) — profiles.is_active กันได้แค่ฝั่งเขียน (app_assert_dept)
      // และหน้า login เท่านั้น · policy อ่านเป็น USING (true) ⇒ ถ้าไม่ ban คนที่ถูกปิดบัญชียังขอ token
      // จาก /auth/v1/token ตรงได้ แล้วอ่านข้อมูลทั้งบริษัทผ่าน PostgREST
      // ส่งทุกครั้งแม้สถานะไม่เปลี่ยน — idempotent และช่วย re-sync บัญชีที่ ban/profiles หลุดจากกันไปแล้ว
      await callAdminFn(sb, { action: 'set_active', userId: p.userId, isActive: p.isActive })
    },
  }
}

async function callAdminFn(sb: SupabaseClient, body: Record<string, unknown>): Promise<void> {
  const { data: { session } } = await sb.auth.getSession()
  if (!session) throw new Error('กรุณาเข้าสู่ระบบก่อน')
  let res: Response
  try {
    res = await fetch('/admin-users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('เรียก admin function ไม่ได้ — ฟีเจอร์นี้ใช้ได้เมื่อ deploy บน Cloudflare Pages (หรือรัน wrangler pages dev)')
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
    throw new Error(err.error ?? `HTTP ${res.status}`)
  }
}

export async function markNotificationsRead(sb: SupabaseClient): Promise<void> {
  await rpc(sb, 'rpc_mark_notifications_read', {})
}

export async function setNotificationLineStatus(sb: SupabaseClient, ids: string[], status: 'off' | 'sent' | 'failed'): Promise<void> {
  await rpc(sb, 'rpc_set_notification_line_status', { p_ids: ids, p_status: status })
}
