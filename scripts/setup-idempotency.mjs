import fs from 'fs';
import path from 'path';

// Manual env parsing helper
function loadEnv() {
  // Check .env.local first (Next.js precedence), then fall back to .env
  const envLocalPath = path.resolve(process.cwd(), '.env.local');
  const envPath = path.resolve(process.cwd(), '.env');
  
  let content = '';
  if (fs.existsSync(envLocalPath)) {
    content = fs.readFileSync(envLocalPath, 'utf-8');
  } else if (fs.existsSync(envPath)) {
    content = fs.readFileSync(envPath, 'utf-8');
  } else {
    console.error("❌ No .env or .env.local file found in root directory.");
    process.exit(1);
  }
  
  const env = {};
  content.split('\n').forEach(line => {
    const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
    if (match) {
      let val = match[2] || '';
      if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
      if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
      env[match[1]] = val.trim();
    }
  });
  return env;
}

function updateEnv(newVars) {
  const envPath = path.resolve(process.cwd(), '.env');
  let content = fs.readFileSync(envPath, 'utf-8');

  Object.entries(newVars).forEach(([key, val]) => {
    const regex = new RegExp(`^${key}=.*$`, 'm');
    if (regex.test(content)) {
      content = content.replace(regex, `${key}=${val}`);
    } else {
      content += `\n${key}=${val}`;
    }
  });

  fs.writeFileSync(envPath, content, 'utf-8');
  console.log("📝 Updated .env file with table ID.");
}

async function main() {
  const env = loadEnv();

  const apiToken = env.BASEROW_API_TOKEN;
  const databaseId = env.BASEROW_DATABASE_ID;
  const apiUrl = env.BASEROW_API_URL || 'https://api.baserow.io';

  if (!apiToken || !databaseId) {
    console.error("❌ Please make sure BASEROW_API_TOKEN and BASEROW_DATABASE_ID are filled in your .env file before running setup.");
    process.exit(1);
  }

  console.log("🚀 Starting Idempotency Table Setup...");

  const headers = {
    'Authorization': `Token ${apiToken}`,
    'Content-Type': 'application/json'
  };

  // Helper to list all tables in the database
  async function listTables() {
    const res = await fetch(`${apiUrl}/api/database/tables/database/${databaseId}/`, { headers });
    if (!res.ok) {
      throw new Error(`Failed to list tables: ${await res.text()}`);
    }
    return res.json();
  }

  // Helper to create table
  async function createTable(name) {
    console.log(`\nCreating table: ${name}...`);
    const res = await fetch(`${apiUrl}/api/database/tables/database/${databaseId}/`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to create table ${name}: ${errText}`);
    }
    const data = await res.json();
    console.log(`✅ Table "${name}" created with ID: ${data.id}`);
    return data.id;
  }

  // Helper to create field
  async function createField(tableId, name, type, options = {}) {
    const res = await fetch(`${apiUrl}/api/database/fields/table/${tableId}/`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name, type, ...options })
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Failed to create field "${name}" (${type}) on table ${tableId}: ${errText}`);
    }
    const data = await res.json();
    console.log(`  + Created field: ${name} (${type}) [${data.id}]`);
    return data.id;
  }

  // Helper to check if field exists
  async function fieldExists(tableId, fieldName) {
    const res = await fetch(`${apiUrl}/api/database/fields/table/${tableId}/`, { headers });
    if (!res.ok) {
      throw new Error(`Failed to list fields on table ${tableId}: ${await res.text()}`);
    }
    const fields = await res.json();
    return fields.some((f) => f.name === fieldName);
  }

  try {
    // 1. Check if idempotency table already exists
    const tables = await listTables();
    const existingIdempotencyTable = tables.find((t) => t.name === 'idempotency_keys');

    let idempotencyTableId;

    if (existingIdempotencyTable) {
      console.log("\n✅ Idempotency table already exists, verifying fields...");
      idempotencyTableId = existingIdempotencyTable.id;
    } else {
      // 2. Create Idempotency Keys Table
      console.log("\nCreating idempotency_keys table...");
      idempotencyTableId = await createTable('idempotency_keys');
    }

    // 3. Verify/create required fields
    const requiredFields = [
      { name: 'user_id', type: 'number', options: { number_decimal_places: 0 } },
      { name: 'operation', type: 'text' },
      { name: 'key_hash', type: 'text', options: { text_type: 'long_text' } },
      { name: 'request_payload_hash', type: 'text', options: { text_type: 'long_text' } },
      { name: 'response_json', type: 'long_text' },
      { name: 'status', type: 'text' },
      { name: 'created_at', type: 'date', options: { date_format: 'ISO', date_include_time: true } },
      { name: 'expires_at', type: 'date', options: { date_format: 'ISO', date_include_time: true } },
    ];

    for (const field of requiredFields) {
      const exists = await fieldExists(idempotencyTableId, field.name);
      if (!exists) {
        await createField(idempotencyTableId, field.name, field.type, field.options);
      } else {
        console.log(`  ✓ Field already exists: ${field.name}`);
      }
    }

    // 4. Update .env
    updateEnv({
      BASEROW_IDEMPOTENCY_TABLE_ID: idempotencyTableId,
    });

    console.log("\n🎉 Idempotency table setup complete!");
    console.log(`\n📋 Add this to your .env file if not already present:`);
    console.log(`BASEROW_IDEMPOTENCY_TABLE_ID=${idempotencyTableId}`);

    // 5. Check for unique constraint support
    console.log("\n⚠️  UNIQUE CONSTRAINT NOTE:");
    console.log("Baserow supports unique constraints on fields when creating tables programmatically.");
    console.log("However, existing tables cannot have new unique constraints added via the API.");
    console.log("If exactly-once execution is required, consider:");
    console.log("  - Creating a fresh idempotency_keys table with unique constraint on (user_id, key_hash)");
    console.log("  - Or using Baserow's table settings UI to add the constraint manually");

  } catch (error) {
    console.error("\n❌ Setup failed:", error.message);
    process.exit(1);
  }
}

main();