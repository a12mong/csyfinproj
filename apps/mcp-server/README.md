# CSY Fin DB Reader MCP Server

MCP server สำหรับเชื่อมต่อฐานข้อมูล MySQL ของโปรเจกต์ csyfinproj โดยอนุญาตเฉพาะคำสั่งอ่านข้อมูลแบบ Read-only (`SELECT`, `SHOW`, `DESCRIBE`, `EXPLAIN`, `WITH`) เพื่อความปลอดภัย โดยจะโหลดการตั้งค่าเชื่อมต่อฐานข้อมูลจากไฟล์ `apps/api/.env` ให้โดยอัตโนมัติ (ใช้ `MCP_DATABASE_URL` ก่อน ถ้าไม่มีจึงใช้ `DATABASE_URL`)

## การทำงาน
- ใช้ `@modelcontextprotocol/sdk` ของ Anthropic
- เชื่อมต่อผ่าน Standard Input/Output (stdio)
- มีเครื่องมือ (tool) ชื่อ `query_select` สำหรับใช้สืบค้นข้อมูล
- มีระบบตรวจสอบ Query เพื่อป้องกันการแก้ไขข้อมูล (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER` ฯลฯ จะถูกบล็อกทั้งหมด)

---

## ⚠️ ใช้ MySQL user แบบ SELECT-only (สำคัญ)

ตัวกรอง query เป็นเพียงด่านแรก — ทุก query จะถูกรันใน `START TRANSACTION READ ONLY` แล้ว `ROLLBACK` เสมอ และจำกัดเวลาด้วย `max_execution_time` (ค่าเริ่มต้น 10 วินาที ปรับได้ด้วย `MCP_MAX_EXECUTION_TIME_MS`) แต่การป้องกันที่แท้จริงคือ **สิทธิ์ของ user ฐานข้อมูล**

ให้ตั้งค่า `MCP_DATABASE_URL` (ใน `apps/api/.env` หรือ environment ของ MCP server) ให้ชี้ไปที่ MySQL user ที่มีสิทธิ์ `SELECT` เท่านั้น
ถ้าไม่ตั้ง `MCP_DATABASE_URL` ระบบจะ fallback ไปใช้ `DATABASE_URL` ของแอป (สิทธิ์เต็ม) และแสดงคำเตือน — **ไม่แนะนำ**

ตัวอย่าง (ปรับชื่อฐานข้อมูล/รหัสผ่านตามจริง):

```sql
CREATE USER 'mcp_reader'@'%' IDENTIFIED BY '<strong-password>';
GRANT SELECT ON csyfinproj.* TO 'mcp_reader'@'%';
-- แนะนำ: ไม่ให้เห็นคอลัมน์ลับ โดยให้สิทธิ์ระดับคอลัมน์แทนสำหรับตาราง users / customers
-- (REVOKE ระดับคอลัมน์จาก grant ระดับฐานข้อมูลไม่ได้ ต้องให้ SELECT รายตาราง/รายคอลัมน์แทน)
```

```env
MCP_DATABASE_URL="mysql://mcp_reader:<strong-password>@localhost:3306/csyfinproj"
```

นอกจากนี้ตัวกรองจะปฏิเสธ:
- executable comment ของ MySQL (`/*! ... */`) และ optimizer hint (`/*+ ... */`)
- query ที่อ้างถึงคอลัมน์ลับ (`password_hash`, `id_card_number`, `line_link_code`) — และคอลัมน์เหล่านี้จะถูกตัดออกจากผลลัพธ์ด้วย (เช่นกรณี `SELECT *`)
- ฟังก์ชัน `SLEEP()`, `BENCHMARK()`, `LOAD_FILE()`, `GET_LOCK()`
- ผลลัพธ์ถูกจำกัดไม่เกิน 1000 แถวต่อ query

---

## วิธีตั้งค่าใน Cursor / Claude Desktop

สามารถเรียกใช้งานได้ 2 แบบ (แนะนำการใช้ `tsx` โดยไม่ต้องคอมไพล์)

### 1. การตั้งค่าใน Cursor

1. เปิด **Cursor Settings** (สัญลักษณ์ฟันเฟืองมุมบนขวา หรือกด `Cmd + ,` บน macOS)
2. ไปที่เมนู **Features** -> **MCP**
3. คลิกปุ่ม **+ Add New MCP Server**
4. กรอกข้อมูลดังนี้:
   - **Name**: `csyfin-db-reader`
   - **Type**: `command`
   - **Command**:
     ```bash
     npx tsx /Users/a12mong/Documents/_site/SourceDev/paperclipproj/csyfinproj/apps/mcp-server/src/index.ts
     ```
5. คลิก **Save**

---

### 2. การตั้งค่าใน Claude Desktop

1. เปิดไฟล์ตั้งค่าของ Claude Desktop (บน macOS อยู่ที่ `~/Library/Application Support/Claude/claude_desktop_config.json`)
2. เพิ่มการตั้งค่านี้ในส่วนของ `mcpServers`:

```json
{
  "mcpServers": {
    "csyfin-db-reader": {
      "command": "npx",
      "args": [
        "tsx",
        "/Users/a12mong/Documents/_site/SourceDev/paperclipproj/csyfinproj/apps/mcp-server/src/index.ts"
      ]
    }
  }
}
```

3. รีสตาร์ทโปรแกรม Claude Desktop

---

## คำสั่งพัฒนา/ทดสอบระบบ

### การคอมไพล์โปรเจกต์ (Build)
```bash
pnpm --filter @csyfinproj/mcp-server build
```

### การรันตัวทดสอบความปลอดภัยและการเชื่อมต่อ (Test Connection)
```bash
pnpm --filter @csyfinproj/mcp-server exec tsx src/test-query.ts
```
