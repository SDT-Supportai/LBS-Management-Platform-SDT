// [0104] คำลงท้ายจดหมายแก้ไขได้ — node test_0104_pglite.mjs <lbs-platform>/supabase/migrations
//   รัน 0100 → 0104 (2 รอบ) · ตรวจ: closing_text ออก/แก้/ล้าง/ยาวเกิน · พฤติกรรม 0103 ยังอยู่ (nnn · กันโค้ด · Job ล็อก)
//   ส่วนตั้งค่าคัดลอกจาก test_0103_pglite.mjs
//   node test_0102_pglite.mjs <lbs-platform>/supabase/migrations
//   รัน 0100 → 0101 → 0102 (2 รอบ = idempotent) แล้วตรวจ Flow ใหม่: ต้องเลือก Job ก่อน · เลข PSP-LBSJXXXX-YYYY-nnn ตาม Job
//   ส่วนตั้งค่า (stub Supabase + ฟังก์ชัน LBS จริงจาก migrations) คัดลอกจาก test_0100_pglite.mjs
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const MIG = process.argv[2]           // .../lbs-platform/supabase/migrations
const DRAFT = process.argv[3]         // .../lbs-platform/supabase/migrations/0100_service_letters.sql
const readMig = (f) => readFileSync(join(MIG, f), 'utf8')
function extractFn(file, name) {
  const src = readMig(file)
  const i = src.search(new RegExp(`CREATE OR REPLACE FUNCTION (public\\.)?${name}\\(`))
  if (i < 0) throw new Error(`ไม่พบ ${name} ใน ${file}`)
  const j = src.indexOf('$$;', src.indexOf('$$', i) + 2)
  return src.slice(i, j + 3)
}

const db = new PGlite()
const notices = []
db.onNotification?.(() => {})
const exec = (s) => db.exec(s)
const one = async (s, p) => (await db.query(s, p)).rows

// ---------- base: Supabase stubs + ตาราง/ฟังก์ชัน LBS ที่ร่างใช้ ----------
await exec(`
CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
GRANT USAGE ON SCHEMA public TO anon, authenticated;
-- Supabase ให้สิทธิ์ตารางใหม่ครบเป็น default · 0057 ถอนเขียน · 0091 ถอน EXECUTE ฟังก์ชันใหม่
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE INSERT, UPDATE, DELETE ON TABLES FROM authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE INSERT, UPDATE, DELETE ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE SCHEMA auth;
CREATE TABLE auth.users (id UUID PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS
  $f$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $f$;
GRANT USAGE ON SCHEMA auth TO anon, authenticated;
GRANT EXECUTE ON FUNCTION auth.uid() TO anon, authenticated;

CREATE SCHEMA storage;
CREATE TABLE storage.buckets (id TEXT PRIMARY KEY, name TEXT, public BOOLEAN DEFAULT false);
CREATE TABLE storage.objects (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id TEXT, name TEXT);
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA storage TO authenticated;
GRANT SELECT, INSERT, DELETE ON storage.objects TO authenticated;

CREATE PUBLICATION supabase_realtime;

CREATE TABLE profiles (
  id UUID PRIMARY KEY, email TEXT UNIQUE NOT NULL, full_name TEXT NOT NULL,
  department TEXT NOT NULL CHECK (department IN ('sales','project','purchasing','service','admin','vip')),
  is_active BOOLEAN DEFAULT true);
CREATE TABLE jobs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), job_no TEXT);
CREATE TABLE audit_logs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), entity_type VARCHAR(50) NOT NULL,
  entity_id UUID NOT NULL, action VARCHAR(100) NOT NULL, actor_id UUID REFERENCES profiles(id), detail TEXT,
  old_value JSONB, new_value JSONB, created_at TIMESTAMPTZ DEFAULT NOW());
CREATE TABLE notifications (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), type VARCHAR(50) NOT NULL,
  message TEXT NOT NULL, dept VARCHAR(30) NOT NULL, job_id UUID REFERENCES jobs(id),
  line_status VARCHAR(10) NOT NULL DEFAULT 'off' CHECK (line_status IN ('off','pending','sent','failed')),
  created_at TIMESTAMPTZ DEFAULT NOW());
CREATE FUNCTION my_department() RETURNS TEXT LANGUAGE sql SECURITY DEFINER STABLE SET search_path = public AS
  $f$ SELECT department FROM profiles WHERE id = auth.uid() $f$;
`)
for (const [file, fn] of [['0058_read_requires_active.sql', 'my_is_active'], ['0002_rpc.sql', 'app_assert_dept'],
  ['0002_rpc.sql', 'app_audit'], ['0083_approval_requested_off_group.sql', 'app_notify']]) await exec(extractFn(file, fn))
await exec(`GRANT EXECUTE ON FUNCTION my_department(), my_is_active() TO authenticated;`)

// ผู้ใช้ทดสอบ (1 คนต่อแผนก + Service ที่ถูกปิดบัญชี)
const U = {}
for (const d of ['admin', 'service', 'project', 'sales', 'purchasing', 'vip', 'off']) {
  const [{ id }] = await one(`SELECT gen_random_uuid() AS id`)
  U[d] = id
  await one(`INSERT INTO profiles (id, email, full_name, department, is_active) VALUES ($1,$2,$3,$4,$5)`,
    [id, `${d}@t`, `ผู้ใช้ ${d}`, d === 'off' ? 'service' : d, d !== 'off'])
}

// ---------- Job ทดสอบ: รูปแบบจริง (102LB..J....) + แบบเดโม + รหัสซ้ำคนละ Job ----------
const J = {}
for (const [k, no] of [['a', '102LB10J3076'], ['b', '102LB20J3189'], ['demo', 'JOB-2026-0004'], ['dup', '102LB20J3076']]) {
  J[k] = (await one(`INSERT INTO jobs (job_no) VALUES ($1) RETURNING id`, [no]))[0].id
}

// ---------- รัน 0100 → 0103 (2 รอบ) ----------
const files = ['0100_service_letters.sql', '0101_service_letter_contract_no.sql', '0102_service_letter_no_by_job.sql', '0103_service_letter_word.sql', '0104_service_letter_closing.sql']
const sql = files.map(readMig).join('\n;\n')
const results = []
const ok = (name, cond, extra = '') => { results.push({ name, pass: !!cond }); console.log(cond ? 'PASS' : 'FAIL', name, extra) }
for (const round of [1, 2]) {
  try { await exec(sql); ok(`รัน 0100→0104 รอบ ${round} ไม่มี error`, true) }
  catch (e) { ok(`รัน 0100→0104 รอบ ${round} ไม่มี error`, false, e.message); process.exitCode = 1; break }
}
async function as(user, q, params) {
  await exec(`RESET ROLE`)
  await one(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [user && user !== 'anon' ? U[user] : ''])
  await exec(`SET ROLE ${user === 'anon' ? 'anon' : 'authenticated'}`)
  try { return { rows: (await db.query(q, params)).rows } }
  catch (e) { return { error: e.message } }
  finally { await exec(`RESET ROLE`) }
}
const thai = (s) => /[฀-๿]/.test(s ?? '')
const create = (user, p) => as(user, `SELECT rpc_create_service_letter($1::jsonb) AS r`, [JSON.stringify(p)])
const update = (user, id, p) => as(user, `SELECT rpc_update_service_letter($1, $2::jsonb)`, [id, JSON.stringify(p)])
const yr = (await one(`SELECT to_char((now() AT TIME ZONE 'Asia/Bangkok')::date, 'YYYY') AS y`))[0].y
let r = await as('admin', `SELECT rpc_upsert_letter_signer(NULL, 'นาย ก', 'ผู้จัดการ') AS id`)
const S1 = r.rows?.[0]?.id
r = await as('admin', `SELECT rpc_upsert_letter_signer(NULL, 'นาย ข', 'รองผู้จัดการ') AS id`)
const S2 = r.rows?.[0]?.id
const P = `PSP-LBSJ3076-${yr}`
const base = { recipient: 'กฟภ.', subject: 'เรื่องทดสอบ', body: '<p>เนื้อความ</p>', signer_id: S1, job_id: J.a }
const no = (res) => res.rows?.[0]?.r?.letter_no

// ---------- 1) คำลงท้าย ----------
const closing = async (id) => (await one(`SELECT closing_text FROM service_letters WHERE id = $1`, [id]))[0]?.closing_text
r = await create('service', base); const A = r.rows?.[0]?.r
ok('ไม่ส่งคำลงท้าย = NULL (พิมพ์ค่ามาตรฐาน)', A?.id && (await closing(A.id)) === null, r.error)
r = await create('service', { ...base, closing_text: '  จึงเรียนมาเพื่อโปรดพิจารณาอนุมัติ  ' }); const B = r.rows?.[0]?.r
ok('ส่งคำลงท้าย = บันทึก (ตัดช่องว่างหัวท้าย)', B?.id && (await closing(B.id)) === 'จึงเรียนมาเพื่อโปรดพิจารณาอนุมัติ', r.error)
r = await create('service', { ...base, closing_text: 'ก'.repeat(2001) })
ok('คำลงท้าย > 2,000 = error ไทย', /คำลงท้ายยาวเกินไป/.test(r.error ?? ''), r.error)
r = await update('service', A.id, { ...base, closing_text: 'บรรทัด 1\nบรรทัด 2' })
ok('แก้จดหมาย: ใส่คำลงท้ายหลายบรรทัดได้', !r.error && (await closing(A.id)) === 'บรรทัด 1\nบรรทัด 2', r.error)
r = await update('service', B.id, base)
ok('แก้จดหมาย: ไม่ส่ง/ล้างคำลงท้าย = NULL (กลับค่ามาตรฐาน)', !r.error && (await closing(B.id)) === null, r.error)
r = await update('service', A.id, { ...base, closing_text: 'ก'.repeat(2001) })
ok('แก้จดหมาย: คำลงท้าย > 2,000 = error ไทย', /คำลงท้ายยาวเกินไป/.test(r.error ?? ''), r.error)

// ---------- 2) พฤติกรรม 0103 ยังอยู่ ----------
r = await create('service', { ...base, seq_no: '50' })
ok('nnn กำหนดเองยังได้ (050)', no(r) === `${P}-050`, no(r) ?? r.error)
r = await create('service', { ...base, seq_no: '50' })
ok('nnn ซ้ำยัง error', /มีอยู่แล้ว/.test(r.error ?? ''), r.error)
r = await create('service', { ...base, body: '<p>ก</p><script>x</script>' })
ok('🔴 กันโค้ดในเนื้อความยังทำงาน', /โค้ดที่ไม่อนุญาต/.test(r.error ?? ''), r.error)
r = await update('service', A.id, { ...base, job_id: J.b })
ok('เปลี่ยน Job ยัง error', /เปลี่ยน Job/.test(r.error ?? ''), r.error)
r = await create('sales', base)
ok('Division ออกไม่ได้', r.error && thai(r.error), r.error)
r = await as('anon', `SELECT rpc_create_service_letter('{}'::jsonb)`)
ok('anon ออกไม่ได้', /permission denied/i.test(r.error ?? ''), r.error)
r = await as('admin', `SELECT app_letter_validate('{}'::jsonb)`)
ok('app_letter_validate ยังเป็นฟังก์ชันภายใน', /permission denied/i.test(r.error ?? ''), r.error)

const fail = results.filter(x => !x.pass)
console.log(`\nสรุป: ผ่าน ${results.length - fail.length}/${results.length}`)
if (fail.length) { console.log('ไม่ผ่าน:\n- ' + fail.map(f => f.name).join('\n- ')); process.exitCode = 1 }
