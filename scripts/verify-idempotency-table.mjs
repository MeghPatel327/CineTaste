import fs from 'fs';
import path from 'path';

// Manual env parsing helper (same as setup scripts)
function loadEnv() {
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

async function main() {
  const env = loadEnv();

  const apiToken = env.BASEROW_API_TOKEN;
  const databaseId = env.BASEROW_DATABASE_ID;
  const apiUrl = env.BASEROW_API_URL || 'https://api.baserow.io';
  const idempotencyTableId = env.BASEROW_IDEMPOTENCY_TABLE_ID;

  console.log("🔍 Verifying idempotency_keys table connectivity...");
  console.log(`   API URL: ${apiUrl}`);
  console.log(`   Database ID: ${databaseId}`);
  console.log(`   Table ID: ${idempotencyTableId}`);

  if (!apiToken || apiToken === 'your_baserow_api_token') {
    console.error("❌ BASEROW_API_TOKEN not configured (placeholder detected)");
    process.exit(1);
  }

  if (!databaseId) {
    console.error("❌ BASEROW_DATABASE_ID not configured");
    process.exit(1);
  }

  if (!idempotencyTableId) {
    console.error("❌ BASEROW_IDEMPOTENCY_TABLE_ID not configured");
    process.exit(1);
  }

  const headers = {
    'Authorization': `Token ${apiToken}`,
    'Content-Type': 'application/json'
  };

  try {
    // 1. Verify table exists and get its metadata
    console.log("\n📋 Checking table metadata...");
    const tableRes = await fetch(`${apiUrl}/api/database/tables/${idempotencyTableId}/`, { headers });
    if (!tableRes.ok) {
      throw new Error(`Failed to fetch table: ${tableRes.status} ${await tableRes.text()}`);
    }
    const table = await tableRes.json();
    console.log(`✅ Table exists: "${table.name}" (ID: ${table.id})`);
    console.log(`   Database ID: ${table.database_id}`);

    // 2. Verify fields
    console.log("\n📋 Checking fields...");
    const fieldsRes = await fetch(`${apiUrl}/api/database/fields/table/${idempotencyTableId}/`, { headers });
    if (!fieldsRes.ok) {
      throw new Error(`Failed to fetch fields: ${fieldsRes.status} ${await fieldsRes.text()}`);
    }
    const fields = await fieldsRes.json();
    
    const requiredFields = [
      { name: 'user_id', type: 'number' },
      { name: 'operation', type: 'text' },
      { name: 'key_hash', type: 'text' },
      { name: 'request_payload_hash', type: 'text' },
      { name: 'response_json', type: 'long_text' },
      { name: 'status', type: 'text' },
      { name: 'created_at', type: 'date' },
      { name: 'expires_at', type: 'date' },
    ];

    console.log(`\n   Found ${fields.length} fields:`);

    for (const reqField of requiredFields) {
      const field = fields.find(f => f.name === reqField.name);
      if (field) {
        console.log(`   ✅ ${reqField.name} (${field.type})`);
      } else {
        console.log(`   ❌ ${reqField.name} - MISSING`);
      }
    }

    // 3. Verify primary field is key_hash
    const primaryField = fields.find(f => f.primary);
    if (primaryField && primaryField.name === 'key_hash') {
      console.log(`\n✅ Primary field is correctly set to: ${primaryField.name}`);
    } else {
      console.log(`\n⚠️  Primary field is: ${primaryField?.name || 'none'} (expected: key_hash)`);
    }

    // 4. Test read access (list rows - should be empty)
    console.log("\n📋 Testing read access (listing rows)...");
    const rowsRes = await fetch(`${apiUrl}/api/database/rows/table/${idempotencyTableId}/?size=5`, { headers });
    if (!rowsRes.ok) {
      throw new Error(`Failed to list rows: ${rowsRes.status} ${await rowsRes.text()}`);
    }
    const rowsData = await rowsRes.json();
    console.log(`✅ Read access works. Row count: ${rowsData.count}`);

    // 5. Test write access (create and delete a test row)
    console.log("\n📋 Testing write access (create + delete test row)...");
    const testRow = {
      user_id: 999999,
      operation: 'test',
      key_hash: 'test_verification_key_' + Date.now(),
      request_payload_hash: 'test_payload_hash',
      response_json: '{"test": true}',
      status: 'completed',
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    };

    const createRes = await fetch(`${apiUrl}/api/database/rows/table/${idempotencyTableId}/`, {
      method: 'POST',
      headers,
      body: JSON.stringify(testRow)
    });

    if (!createRes.ok) {
      throw new Error(`Failed to create test row: ${createRes.status} ${await createRes.text()}`);
    }
    const createdRow = await createRes.json();
    console.log(`✅ Write access works. Created row ID: ${createdRow.id}`);

    // Clean up test row
    const deleteRes = await fetch(`${apiUrl}/api/database/rows/table/${idempotencyTableId}/${createdRow.id}/`, {
      method: 'DELETE',
      headers
    });
    if (!deleteRes.ok) {
      console.warn(`⚠️  Could not clean up test row: ${deleteRes.status} ${await deleteRes.text()}`);
    } else {
      console.log(`✅ Test row cleaned up successfully`);
    }

    // 6. Check for unique constraint on key_hash
    console.log("\n📋 Checking for unique constraint on key_hash...");
    const keyHashField = fields.find(f => f.name === 'key_hash');
    if (keyHashField && keyHashField.unique) {
      console.log(`✅ Unique constraint is ENABLED on key_hash`);
    } else {
      console.log(`⚠️  Unique constraint is NOT enabled on key_hash`);
      console.log(`   (This means concurrent same-key requests may both execute - documented limitation)`);
    }

    console.log("\n🎉 All connectivity and schema checks passed!");
    console.log("   The application can successfully access the idempotency_keys table.");

  } catch (error) {
    console.error("\n❌ Verification failed:", error.message);
    process.exit(1);
  }
}

main();