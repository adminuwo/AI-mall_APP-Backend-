import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();

const uri1 = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
if (!uri1) {
  console.error('MONGODB_ATLAS_URI (or MONGODB_URI) is required in environment variables.');
  process.exit(1);
}

async function testConnection(uri, label) {
  try {
    console.log(`Testing ${label}...`);
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
    console.log(`✅ ${label} successful!`);
    await mongoose.disconnect();
  } catch (err) {
    console.error(`❌ ${label} failed: ${err.message}`);
  }
}

async function run() {
  await testConnection(uri1, 'Configured MongoDB URI');
  
  // Test family: 4
  try {
    console.log(`Testing SRV with family: 4...`);
    await mongoose.connect(uri1, { serverSelectionTimeoutMS: 5000, family: 4 });
    console.log(`✅ SRV with family 4 successful!`);
    await mongoose.disconnect();
  } catch (err) {
    console.error(`❌ SRV with family 4 failed: ${err.message}`);
  }
}

run();
