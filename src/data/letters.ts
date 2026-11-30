// =============================================================================
// Service Letter — ยกจาก ServiceMS (Instance 1) · เตรียมรวมเข้า LBS (2026-11-25)
//   ผูกระบบแล้ว 2026-11-25: DB (types.ts) · action demo (logic.ts) · LIVE (remote.ts + migration 0100) · หน้า /letters
//   ต้นฉบับ: D:\Claude Code.md\15. ...\docs\templates\service-letter (frontend/backend/database)
//
//   ต่างจาก ServiceMS โดยตั้งใจ:
//   • เลขที่ออกใน RPC ฝั่ง DB (advisory lock + UNIQUE) — demo ใช้ nextLetterNo ตัวเดียวกัน
//   • รับเฉพาะคอลัมน์ที่อนุญาต (ServiceMS เดิม spread ทั้งก้อน ⇒ created_by ปลอมได้ + stored XSS ผ่านลายเซ็น)
//   • created_by = ผู้ใช้ที่ล็อกอินจริง · ไฟล์แนบเป็นตารางแยก (ไม่ใช่สตริง "name::url||…")
//
//   คำตอบผู้ใช้ 2026-11-25 (ดู docs/service-letter-integration.md):
//   1) ออกจดหมาย = Service + Project + Manage · ลบ = Manage
//   2) เลข PSP-LBS-YYYY-NNN แยกจาก ServiceMS
//   3) หัวกระดาษตามแม่แบบ + โลโก้ LBS เดิม (letterPdf.ts lbsLetterOrg)
//   4) ผู้ลงนามเลือกจาก dropdown รายชื่อที่ Manage ตั้ง · เซ็นอิเล็กทรอนิกส์ หรือเว้นที่เซ็นมือ (ไม่มีลายเซ็นเก็บไว้)
//   5) แจ้งกระดิ่งในเว็บ (ไม่ส่ง LINE) — อ้าง Job = แจ้ง Project ของงานนั้น
//   6) ปุ่ม "ออก Warranty Letter" ในหน้า Warranty เติมข้อมูลประกันให้ (warrantyLetterPrefill)
//   เทสต์: letters.test.ts
// =============================================================================
import type { User, Job, JobWarranty } from '../types'
import { can } from './permissions'
import { isRichBody, sanitizeLetterHtml, richToPlainText } from './letterRich'

export type LetterCategory = 'GENERAL' | 'SM' | 'WARRANTY'
export type LetterType = 'EXTERNAL' | 'INTERNAL'
export type LetterStatus = 'ISSUED' | 'DRAFT'

export interface ServiceLetter {
  id: string
  letterNo: string
  letterDate: string             // YYYY-MM-DD
  category: LetterCategory       // GENERAL = Official Letter · SM = Service Official Letter · WARRANTY
  letterType: LetterType         // หนังสือภายนอก / ภายใน (GENERAL)
  status: LetterStatus
  recipient: string              // GENERAL = "เรียน" · SM/WARRANTY = ผู้รับ + ที่อยู่หลายบรรทัด
  recipientOrg?: string
  subject: string
  reference?: string             // อ้างถึง
  enclosure?: string             // สิ่งที่ส่งมาด้วย
  body: string
  body2?: string                 // ย่อหน้า 2 (SM/WARRANTY)
  attention?: string             // บรรทัด "เรียน" (SM/WARRANTY)
  site?: string                  // สถานที่ ใต้เรื่อง (SM/WARRANTY)
  techList?: string              // "ชื่อ | เบอร์" บรรทัดละคน (SM)
  jobId?: string                 // อ้างอิง Job ของ LBS (ServiceMS: ref_job เป็นข้อความ)
  contractNo?: string            // [0101] อ้างอิง Contract No. — ภายนอก / SM / Warranty (snapshot ณ วันออก)
  cc?: string
  closingText?: string           // [ปรับ 2026-11-30] คำลงท้ายก่อน "ขอแสดงความนับถือ" · ว่าง = "จึงเรียนมาเพื่อโปรดทราบ" (letterClosing)
  signerId?: string             // ผู้ลงนามจากรายชื่อที่ Manage ตั้ง
  signerName?: string            // snapshot ณ วันออก (แก้รายชื่อทีหลังไม่กระทบจดหมายเก่า)
  signerPosition?: string
  sigImage?: string              // ลายเซ็นอิเล็กทรอนิกส์ (data URL) · ว่าง = เว้นที่เซ็นมือ
  warrantyType?: string
  warrantyStart?: string
  warrantyEnd?: string
  warrantyDetail?: string
  createdBy: string              // user id
  createdAt: string              // ISO timestamp
  updatedBy?: string             // [0103] ผู้แก้ไขล่าสุด (แก้จดหมายที่ออกแล้ว)
  updatedAt?: string
}

/** ผู้ลงนาม — Manage ตั้งรายชื่อ · ปิดใช้งานแทนการลบ (จดหมายเก่ายังอ้างถึง) */
export interface LetterSigner {
  id: string
  fullName: string
  position: string
  sortOrder: number
  isActive: boolean
}

/** ไฟล์แนบ — ตารางแยก (กติกาเดียวกับ job_closeout_files: private bucket เก็บ path ขอ signed URL ตอนเปิด) */
export interface ServiceLetterFile {
  id: string
  letterId: string
  filePath: string
  fileName: string
  mimeType: string
  sizeBytes: number
  uploadedBy: string
  uploadedAt: string
}

// คำตอบผู้ใช้ข้อ 2 (2026-11-25): เลขชุดของ LBS แยกจาก ServiceMS ("PSP Service-…")
export const LETTER_PREFIX = 'PSP-LBS'
export const LETTER_FILES_BUCKET = 'letter-docs'
export const LETTER_FILE_MAX_BYTES = 10 * 1024 * 1024

/**
 * [Flow 2026-11-25] รหัส Job ในเลขจดหมาย — ตัวเลขหลัง J ตัวสุดท้ายของ Job No. (102LB10J3076 → 3076)
 *   ไม่มี J ตามด้วยตัวเลข = ตัวเลขท้าย Job No. (JOB-2026-0004 → 0004) · ไม่มีตัวเลข = ตัวอักษร/ตัวเลขทั้งหมด
 *   เติม 0 ให้ครบ 4 หลัก (ไม่ตัด) · sync app_letter_job_code (0102)
 */
export function jobLetterCode(jobNo: string): string {
  const s = String(jobNo ?? '').trim().toUpperCase()
  const m = /J(\d+)$/.exec(s) ?? /(\d+)$/.exec(s)
  const code = m ? m[1] : s.replace(/[^A-Z0-9]/g, '')
  return code.padStart(4, '0')
}
/** หัวเลขจดหมายของ Job ในปีนั้น: PSP-LBSJ3076-2026 */
export function letterPrefixFor(jobNo: string, todayIso: string): string {
  return `${LETTER_PREFIX}J${jobLetterCode(jobNo)}-${todayIso.slice(0, 4)}`
}
/**
 * [Flow 2026-11-25] เลขถัดไป PSP-LBSJXXXX-YYYY-nnn — รันตาม Job No. เท่านั้น (แต่ละ Job มีลำดับของตัวเอง · ปีใหม่เริ่ม 001)
 *   existing = เลขที่เคยออกทั้งหมด (รวมฉบับที่ลบ — เลขไม่ถูกนำกลับมาใช้) · เลขแบบเก่า PSP-LBS-YYYY-nnn ไม่นับ
 */
export function nextLetterNo(existing: string[], jobNo: string, todayIso: string): string {
  const prefix = letterPrefixFor(jobNo, todayIso)
  let max = 0
  for (const no of existing) {
    if (!no.startsWith(`${prefix}-`)) continue
    const m = no.slice(prefix.length + 1).match(/^(\d+)$/)
    if (m) max = Math.max(max, parseInt(m[1], 10))
  }
  return `${prefix}-${String(max + 1).padStart(3, '0')}`
}

/** [Word 2026-11-26] เลขที่จาก nnn ที่ผู้ใช้กำหนด (เติม 0 ครบ 3 หลัก) */
export function letterNoWithSeq(jobNo: string, todayIso: string, seq: number): string {
  return `${letterPrefixFor(jobNo, todayIso)}-${String(seq).padStart(3, '0')}`
}

const TH_MONTHS = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน',
  'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']
/** [Flow 2026-11-25] วันที่ในจดหมาย = เดือนชื่อเต็ม พ.ศ. (2026-11-25 → 25 พฤศจิกายน 2569) · อ่านไม่ออก = "-" */
export function thaiDateFull(iso?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''))
  if (!m || +m[2] < 1 || +m[2] > 12) return '-'
  return `${+m[3]} ${TH_MONTHS[+m[2] - 1]} ${+m[1] + 543}`
}

// ลายเซ็นถูกวางใน <img src="..."> ของเอกสารพิมพ์ — แท็บพิมพ์เป็น origin เดียวกับแอป
// ⇒ รับเฉพาะ data URL รูป PNG/JPEG base64 ล้วน (ไม่มีช่องให้ " onerror=... หลุด)
const SIG_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/
const SIG_MAX = 400_000
export function safeSigImage(s: unknown): string {
  const v = typeof s === 'string' ? s : ''
  return v.length <= SIG_MAX && SIG_RE.test(v) ? v : ''
}

/** ข้อมูลที่ฟอร์มส่งมา — ไม่มี id / letterNo / createdBy / createdAt / ชื่อผู้ลงนาม (ระบบกำหนดเองจาก signerId)
 *  seqNo = [Word 2026-11-26] nnn ที่ผู้ใช้กำหนดเองตอนออก (ไม่ส่ง = รันอัตโนมัติ) */
export type LetterInput = Partial<Omit<ServiceLetter, 'id' | 'letterNo' | 'createdBy' | 'createdAt' | 'signerName' | 'signerPosition' | 'updatedBy' | 'updatedAt'>> & { seqNo?: number }

const TEXT_FIELDS = [
  'letterDate', 'recipient', 'recipientOrg', 'subject', 'reference', 'enclosure', 'body', 'body2', 'attention',
  'site', 'techList', 'jobId', 'contractNo', 'cc', 'closingText', 'signerId',
  'warrantyType', 'warrantyStart', 'warrantyEnd', 'warrantyDetail',
] as const
const ONE_OF = {
  category: ['GENERAL', 'SM', 'WARRANTY'],
  letterType: ['EXTERNAL', 'INTERNAL'],
  status: ['ISSUED', 'DRAFT'],
} as const
const TEXT_MAX = 20_000
// [Word 2026-11-26] เนื้อความเป็น HTML (ตาราง/รูปเป็น path สั้น ๆ) — sync 0103
export const BODY_MAX = 1_000_000
export const SEQ_MAX = 99_999
// [ปรับ 2026-11-30] คำลงท้ายแก้ไขได้ — sync 0104 (closing_text ≤ 2,000)
export const LETTER_CLOSING_DEFAULT = 'จึงเรียนมาเพื่อโปรดทราบ'
export const CLOSING_MAX = 2_000
/** คำลงท้ายที่จะพิมพ์ — ไม่กำหนด/ว่าง = ข้อความมาตรฐาน (จดหมายเก่าก่อน 0104 ไม่เปลี่ยน) */
export function letterClosing(lt: Pick<ServiceLetter, 'closingText'>): string {
  return String(lt.closingText ?? '').trim() || LETTER_CLOSING_DEFAULT
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** YYYY-MM-DD ที่เป็นวันจริงในปฏิทิน (กัน 2026-02-30 / 2026-13-45) */
function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(`${s}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
}

export type CleanLetter = Omit<ServiceLetter, 'id' | 'letterNo' | 'createdBy' | 'createdAt' | 'letterDate'> & { letterDate?: string; seqNo?: number }

/** รับเฉพาะคอลัมน์ที่อนุญาต + ตรวจค่า — คืน error ภาษาไทยแทนการ throw (ให้ฟอร์มแสดงได้) */
export function cleanLetterInput(input: LetterInput): { ok: true; value: CleanLetter } | { ok: false; error: string } {
  const src = input as Record<string, unknown>
  const out: Record<string, unknown> = {}
  // เนื้อความยาวเกิน = แจ้ง (ไม่ตัดเงียบ ๆ — ตัด HTML กลางแท็กแล้วเนื้อหาท้ายหาย)
  if (String(src.closingText ?? '').trim().length > CLOSING_MAX)
    return { ok: false, error: `คำลงท้ายยาวเกินไป (ไม่เกิน ${CLOSING_MAX.toLocaleString()} ตัวอักษร)` }
  if (String(src.body ?? '').length > BODY_MAX) return { ok: false, error: 'เนื้อความยาวเกินไป — แบ่งเป็นหลายฉบับ หรือลดขนาดตาราง/ข้อความ' }
  for (const k of TEXT_FIELDS) {
    const v = src[k]
    if (v == null) continue
    const t = String(v).slice(0, k === 'body' ? BODY_MAX : TEXT_MAX).trim()   // ข้อความหลายบรรทัดคงรูป · ตัดช่องว่างหัวท้ายเท่านั้น
    if (t) out[k] = t
  }
  // [Word 2026-11-26] เนื้อความ HTML: สร้างใหม่จากรายการที่อนุญาต · ไม่มีข้อความ/รูปจริง = ว่าง
  if (out.body && isRichBody(String(out.body))) {
    const html = sanitizeLetterHtml(String(out.body))
    if (!richToPlainText(html).trim() && !/<img\b/.test(html)) delete out.body
    else out.body = html
  }
  // [Flow 2026-11-25] ออกจดหมายต้องเลือก Job No. ก่อนเป็นอันดับแรก — เลขจดหมายรันตาม Job (sync 0102)
  if (!out.jobId) return { ok: false, error: 'กรุณาเลือก Job No. ก่อน — เลขจดหมายรันตาม Job' }
  for (const [k, allowed] of Object.entries(ONE_OF) as [keyof typeof ONE_OF, readonly string[]][]) {
    const v = src[k] == null || src[k] === '' ? allowed[0] : String(src[k])
    if (!allowed.includes(v)) return { ok: false, error: `ค่า ${k} ไม่ถูกต้อง` }
    out[k] = v
  }
  if (src.sigImage) {
    const sig = safeSigImage(src.sigImage)
    if (!sig) return { ok: false, error: 'ลายเซ็นไม่ถูกต้อง (ต้องเป็นรูป PNG/JPEG ไม่เกิน 300 KB) — กรุณาวาดใหม่' }
    out.sigImage = sig
  }
  // [debug 2026-11-25] วันที่ต้องเป็น YYYY-MM-DD ที่มีจริง — เดิมรับอะไรก็ได้ ⇒ RPC ::date error อังกฤษ
  //   หรือ "01/02/2026" ถูกอ่านแบบ MDY เป็น 2 ม.ค. เงียบ ๆ (ข้อมูลผิดโดยไม่มีใครรู้)
  for (const k of ['letterDate', 'warrantyStart', 'warrantyEnd'] as const) {
    if (out[k] && !isIsoDate(String(out[k])))
      return { ok: false, error: `รูปแบบวันที่ไม่ถูกต้อง (${k}: ${String(out[k]).slice(0, 20)}) — ต้องเป็นวันที่จริงแบบ YYYY-MM-DD` }
  }
  if (out.jobId && !UUID_RE.test(String(out.jobId))) return { ok: false, error: 'ไม่พบ Job ที่อ้างถึง (รหัสไม่ถูกต้อง)' }
  if (!out.recipient || !out.subject || !out.body) return { ok: false, error: 'กรุณากรอก ผู้รับ / เรื่อง / เนื้อความ ให้ครบ' }
  if (!out.signerId) return { ok: false, error: 'กรุณาเลือกผู้ลงนาม' }
  if (out.warrantyStart && out.warrantyEnd && String(out.warrantyStart) > String(out.warrantyEnd))
    return { ok: false, error: 'วันเริ่มรับประกันต้องไม่หลังวันสิ้นสุด' }
  if (src.seqNo != null && src.seqNo !== '') {
    const n = Number(src.seqNo)
    if (!Number.isInteger(n) || n < 1 || n > SEQ_MAX) return { ok: false, error: `เลขลำดับ (nnn) ต้องเป็นจำนวนเต็ม 1–${SEQ_MAX}` }
    out.seqNo = n
  }
  return { ok: true, value: out as unknown as CleanLetter }
}

/** "ชื่อ | เบอร์" บรรทัดละคน · มี | = ตัดที่ | ตัวแรกเท่านั้น · ไม่มี | ค่อยใช้ tab หรือ comma (รูปแบบเก่าของ ServiceMS)
 *  [debug 2026-11-25] เดิมตัดที่ | , tab พร้อมกัน ⇒ "บจก. ก, สาขา 2 | 081" ได้เบอร์ "สาขา 2" และ 081 หาย */
export function parseTechList(text?: string): { name: string; phone: string }[] {
  return String(text ?? '').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
    const sep = l.includes('|') ? /\s*\|\s*/ : /\s*[\t,]\s*/
    const i = l.search(sep)
    if (i < 0) return { name: l, phone: '' }
    const m = l.slice(i).match(sep)!
    return { name: l.slice(0, i), phone: l.slice(i + m[0].length) }
  })
}

// สิทธิ์ — อยู่ใน permissions.ts ('letter.manage' / 'letter.delete' / 'letter.signers') ที่เดียว · ที่นี่เป็นทางลัด
//   คำตอบผู้ใช้ข้อ 1: ออก = Service + Project + Manage · ข้อ 4: รายชื่อผู้ลงนาม = Manage
export function canLetter(user: User | null, perm: 'manage' | 'delete' | 'signers'): boolean {
  return can(user, `letter.${perm}`)
}

/** ชนิดไฟล์แนบที่รับ — ตรงกับ CHECK service_letter_files_type_ck (0100): PDF / Word / Excel / รูป (ไม่รับ SVG) */
const LETTER_FILE_MIMES = [
  'application/pdf', 'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
]
export function isAllowedLetterFile(mime: string): boolean {
  return LETTER_FILE_MIMES.includes(mime) || (/^image\//.test(mime) && mime !== 'image/svg+xml')
}

/** ตัวเลือกใน dropdown ผู้ลงนาม — เฉพาะที่ใช้งาน เรียงตาม sortOrder */
export function activeSigners(signers: LetterSigner[]): LetterSigner[] {
  return signers.filter(s => s.isActive).sort((a, b) => a.sortOrder - b.sortOrder || a.fullName.localeCompare(b.fullName))
}

/** โหมดเดโม — เพิ่ม/แก้ผู้ลงนาม (sync กับ rpc_upsert_letter_signer) · ปิดใช้งานแทนการลบ */
export function upsertSignerDemo(signers: LetterSigner[], actor: User,
  p: { id?: string; fullName: string; position: string; sortOrder?: number; isActive?: boolean }): LetterSigner[] {
  if (!canLetter(actor, 'signers')) throw new Error('แผนกของคุณไม่มีสิทธิ์ตั้งรายชื่อผู้ลงนาม (เฉพาะ Manage)')
  const fullName = p.fullName.trim()
  if (!fullName) throw new Error('กรุณาระบุชื่อผู้ลงนาม')
  const row = { fullName, position: p.position.trim(), isActive: p.isActive ?? true }
  if (p.id) {
    if (!signers.some(s => s.id === p.id)) throw new Error('ไม่พบผู้ลงนามนี้')
    return signers.map(s => s.id === p.id ? { ...s, ...row, sortOrder: p.sortOrder ?? s.sortOrder } : s)
  }
  const sortOrder = p.sortOrder ?? (signers.reduce((m, s) => Math.max(m, s.sortOrder), 0) + 1)
  return [...signers, { id: crypto.randomUUID(), sortOrder, ...row }]
}

/** วันที่ตามเวลาไทยของ timestamp (ปีของเลขที่ต้องเป็นปีไทย ไม่ใช่ UTC) */
const bkkDate = (iso: string) => new Date(Date.parse(iso) + 7 * 3600_000).toISOString().slice(0, 10)

/** การแจ้งเตือนที่ชั้นผูกระบบต้องเพิ่มลง notifications (กระดิ่ง · ไม่ส่ง LINE — คำตอบผู้ใช้ข้อ 5) */
export interface LetterNotify { type: 'letter_issued'; dept: 'project'; jobId: string; message: string }

/** โหมดเดโม — ออกจดหมาย (sync กับ rpc_create_service_letter ใน drafts/0100) */
export function createLetterDemo(letters: ServiceLetter[], actor: User, input: LetterInput, nowIso: string, signers: LetterSigner[],
  /** เลขที่เคยออกแล้ว (รวมฉบับที่ถูกลบ) — เลขไม่ถูกนำกลับมาใช้ · sync letter_no_seq (0102) */
  issuedNos: string[] = [],
  /** Job ในระบบ — [Flow 2026-11-25] เลขจดหมายรันตาม Job No. */
  jobs: { id: string; jobNo: string }[] = [])
  : { letters: ServiceLetter[]; letter: ServiceLetter; notify: LetterNotify } {
  if (!canLetter(actor, 'manage')) throw new Error('แผนกของคุณไม่มีสิทธิ์ออกจดหมาย')
  const r = cleanLetterInput(input)
  if (!r.ok) throw new Error(r.error)
  const job = jobs.find(j => j.id === r.value.jobId)
  if (!job) throw new Error('ไม่พบ Job ที่อ้างถึง')
  const signer = signers.find(s => s.id === r.value.signerId && s.isActive)
  if (!signer) throw new Error('ไม่พบผู้ลงนามในรายชื่อที่ใช้งาน — กรุณาเลือกใหม่')
  const today = bkkDate(nowIso)
  const { seqNo, ...fields } = r.value
  // [Word 2026-11-26] nnn กำหนดเองได้ตอนออก — ห้ามซ้ำกับฉบับที่มีอยู่ · ไม่ระบุ = รันอัตโนมัติ (sync 0103)
  const letterNo = seqNo != null ? letterNoWithSeq(job.jobNo, today, seqNo)
    : nextLetterNo([...letters.map(l => l.letterNo), ...issuedNos], job.jobNo, today)
  if (letters.some(l => l.letterNo === letterNo)) throw new Error(`เลขที่ ${letterNo} มีอยู่แล้ว — กรุณาใช้เลขอื่น`)
  const letter: ServiceLetter = {
    ...fields,
    letterDate: fields.letterDate || today,
    signerName: signer.fullName,
    signerPosition: signer.position,
    id: crypto.randomUUID(),
    letterNo,
    createdBy: actor.id,
    createdAt: nowIso,
  }
  // ทุกฉบับมี Job แล้ว ⇒ แจ้ง Project ของงานทุกครั้ง (กระดิ่ง · ไม่ส่ง LINE)
  const notify: LetterNotify = { type: 'letter_issued', dept: 'project', jobId: job.id, message: `✉️ ออกจดหมาย ${letter.letterNo} — ${letter.subject}` }
  return { letters: [letter, ...letters], letter, notify }
}

/**
 * [Word 2026-11-26] โหมดเดโม — แก้ไขจดหมายที่ออกแล้ว (Service + Project + Manage · sync rpc_update_service_letter 0103)
 *   แก้ได้ทุกช่องยกเว้น Job (เลขที่ผูกกับ Job) และเลขที่ (คำตอบผู้ใช้: แก้ nnn ได้ตอนออกเท่านั้น)
 *   ผู้ลงนามเปลี่ยนได้ = snapshot ชื่อ/ตำแหน่งใหม่ · ผู้ออก/วันที่ออกคงเดิม · บันทึกผู้แก้ล่าสุด
 */
export function updateLetterDemo(letters: ServiceLetter[], actor: User, id: string, input: LetterInput, nowIso: string, signers: LetterSigner[])
  : { letters: ServiceLetter[]; letter: ServiceLetter; before: ServiceLetter } {
  if (!canLetter(actor, 'manage')) throw new Error('แผนกของคุณไม่มีสิทธิ์แก้ไขจดหมาย')
  const before = letters.find(l => l.id === id)
  if (!before) throw new Error('ไม่พบจดหมายนี้')
  if (input.jobId && input.jobId !== before.jobId) throw new Error('เปลี่ยน Job ของจดหมายที่ออกแล้วไม่ได้ (เลขที่ผูกกับ Job)')
  const r = cleanLetterInput({ ...input, jobId: before.jobId, seqNo: undefined })
  if (!r.ok) throw new Error(r.error)
  const signer = signers.find(s => s.id === r.value.signerId && (s.isActive || s.id === before.signerId))
  if (!signer) throw new Error('ไม่พบผู้ลงนามในรายชื่อที่ใช้งาน — กรุณาเลือกใหม่')
  const fields = { ...r.value }
  delete fields.seqNo
  const letter: ServiceLetter = {
    ...fields,
    letterDate: fields.letterDate || before.letterDate,
    // เปลี่ยนผู้ลงนาม = ชื่อ/ตำแหน่งตามรายชื่อปัจจุบัน · คนเดิม = คง snapshot เดิม
    signerName: signer.id === before.signerId ? before.signerName : signer.fullName,
    signerPosition: signer.id === before.signerId ? before.signerPosition : signer.position,
    id: before.id, letterNo: before.letterNo, jobId: before.jobId,
    createdBy: before.createdBy, createdAt: before.createdAt,
    updatedBy: actor.id, updatedAt: nowIso,
  }
  return { letters: letters.map(l => l.id === id ? letter : l), letter, before }
}

/** โหมดเดโม — ลบจดหมาย (Manage) · ไฟล์แนบต้องลบตามที่ชั้นผูกระบบ */
export function deleteLetterDemo(letters: ServiceLetter[], actor: User, id: string): ServiceLetter[] {
  if (!canLetter(actor, 'delete')) throw new Error('แผนกของคุณไม่มีสิทธิ์ลบจดหมาย (เฉพาะ Manage)')
  if (!letters.some(l => l.id === id)) throw new Error('ไม่พบจดหมายนี้')
  return letters.filter(l => l.id !== id)
}


/**
 * ปุ่ม "ออก Warranty Letter" ในหน้า Warranty (คำตอบผู้ใช้ข้อ 6) — เติมฟอร์มจากข้อมูลที่ระบบมีอยู่แล้ว
 *   ช่วงประกันหลัก = ประกันงานติดตั้ง · ไม่มี = ช่วงกว้างสุดของประกันตัวเครื่อง
 *   ประกันตัวเครื่องจัดกลุ่มตามช่วงวันที่ (เครื่องที่ช่วงเดียวกันรวมบรรทัดเดียว)
 *   ผู้ใช้แก้ทุกช่องได้ก่อนบันทึก (ผู้ลงนาม/เรียน ยังต้องเลือก/กรอกเอง)
 */
/** [0101] Contract No. ของเครื่อง LBS ใน Job (ไม่ซ้ำ · เรียง · คั่นด้วย ", ") — เติมช่อง Contract No. ให้อัตโนมัติ */
type UnitRef = { jobId?: string | null; contractNo?: string | null }
export function contractNosOfJob(units: UnitRef[], jobId?: string): string {
  if (!jobId) return ''
  return [...new Set(units.filter(u => u.jobId === jobId && u.contractNo?.trim()).map(u => u.contractNo!.trim()))]
    .sort().join(', ')
}

/**
 * [ปรับ 2026-11-30] Contract No. ของจดหมาย = จากการเลือก Job เลย (ไม่พิมพ์เอง) — เครื่อง LBS ใน Job ที่มีเลขสัญญา
 *   Official ภายใน = ไม่อ้าง Contract (อ้าง Job No. แทน) · ไม่มี Job / ไม่มีเลขสัญญา = ว่าง
 */
export function letterContractNo(units: UnitRef[], jobId: string | undefined,
  category: LetterCategory, letterType: LetterType): string | undefined {
  if (category === 'GENERAL' && letterType === 'INTERNAL') return undefined
  return contractNosOfJob(units, jobId) || undefined
}

export function warrantyLetterPrefill(job: Job, warranties: JobWarranty[],
  units: UnitRef[] = []): LetterInput {
  const ws = warranties.filter(w => w.jobId === job.id)
  const inst = ws.find(w => w.kind === 'installation')
  const lbs = ws.filter(w => w.kind === 'lbs')
  const groups = new Map<string, number>()
  for (const w of lbs) { const k = `${w.startDate}|${w.endDate}`; groups.set(k, (groups.get(k) ?? 0) + 1) }
  const lines: string[] = []
  if (inst) lines.push(`ประกันงานติดตั้ง: ${thaiDateFull(inst.startDate)} ถึง ${thaiDateFull(inst.endDate)}`)
  for (const [k, n] of groups) { const [s, e] = k.split('|'); lines.push(`ประกันตัวเครื่อง LBS ${n} เครื่อง: ${thaiDateFull(s)} ถึง ${thaiDateFull(e)}`) }
  const start = inst?.startDate ?? lbs.map(w => w.startDate).sort()[0]
  const end = inst?.endDate ?? lbs.map(w => w.endDate).sort().slice(-1)[0]
  const site = job.issueLocation || job.installLocation
  return {
    category: 'WARRANTY',
    jobId: job.id,
    contractNo: contractNosOfJob(units, job.id) || undefined,
    recipient: job.customerName,
    site: site || undefined,
    subject: `แจ้งระยะเวลารับประกัน ${job.jobNo}`,
    reference: job.acceptanceType
      ? `${job.acceptanceType}${job.acceptanceDocNo ? ` เลขที่ ${job.acceptanceDocNo}` : ''}${job.acceptanceDate ? ` ลงวันที่ ${thaiDateFull(job.acceptanceDate)}` : ''}`
      : undefined,
    body: `ตามที่บริษัทฯ ได้ดำเนินการติดตั้ง Load Break Switch ตามงาน ${job.jobNo} แล้วเสร็จ บริษัทฯ ขอแจ้งระยะเวลาการรับประกันตามรายละเอียดด้านล่าง`,
    warrantyType: [inst && 'งานติดตั้ง', lbs.length > 0 && 'ตัวเครื่อง LBS'].filter(Boolean).join(' + ') || undefined,
    warrantyStart: start,
    warrantyEnd: end,
    warrantyDetail: lines.join('\n') || undefined,
  }
}
