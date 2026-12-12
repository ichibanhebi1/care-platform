#!/usr/bin/env node
/**
 * Verification script to check all locales have all required translation keys.
 * Run with: node verify-locales.js
 */

const fs = require('fs');
const path = require('path');

const localesDir = path.join(__dirname, 'src/i18n/locales');
const localeFiles = ['en-US.ts', 'en-GB.ts', 'es.ts', 'fr.ts', 'ja.ts', 'de.ts', 'pt-BR.ts', 'ko.ts'];

function extractKeys(obj, prefix = '') {
  const keys = [];
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      keys.push(...extractKeys(value, fullKey));
    } else {
      keys.push(fullKey);
    }
  }
  return keys;
}

function parseLocaleFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  
  // Simple extraction: find the exported object
  const exportMatch = content.match(/export const \w+:\s*TranslationDict\s*=\s*({[\s\S]*?});/);
  if (!exportMatch) {
    throw new Error(`Could not parse ${filePath}`);
  }
  
  // Use eval to parse the object (safe since we control the files)
  const obj = eval(`(${exportMatch[1]})`);
  return obj;
}

console.log('🔍 Verifying translation keys across all locales...\n');

const allKeys = new Map();
const localeKeys = new Map();

for (const file of localeFiles) {
  const filePath = path.join(localesDir, file);
  if (!fs.existsSync(filePath)) {
    console.error(`❌ Missing locale file: ${file}`);
    process.exit(1);
  }
  
  const obj = parseLocaleFile(filePath);
  const keys = extractKeys(obj);
  localeKeys.set(file.replace('.ts', ''), keys);
  console.log(`✅ ${file}: ${keys.length} keys`);
  
  for (const key of keys) {
    if (!allKeys.has(key)) {
      allKeys.set(key, new Set());
    }
    allKeys.get(key).add(file.replace('.ts', ''));
  }
}

console.log('\n📊 Summary:');
console.log(`Total unique keys: ${allKeys.size}`);
console.log(`Locales checked: ${localeFiles.length}`);

// Check for missing keys
let hasErrors = false;
for (const [key, locales] of allKeys.entries()) {
  if (locales.size < localeFiles.length) {
    const missing = localeFiles.map(f => f.replace('.ts', '')).filter(l => !locales.has(l));
    console.error(`❌ MISSING KEY: "${key}" missing in: ${missing.join(', ')}`);
    hasErrors = true;
  }
}

if (!hasErrors) {
  console.log('\n✅ All locales have all keys! Zero missing translations.');
  process.exit(0);
} else {
  console.log('\n❌ Verification failed - missing keys found.');
  process.exit(1);
}