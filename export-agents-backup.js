import mongoose from 'mongoose';
import dns from 'dns';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

import dotenv from 'dotenv';
dotenv.config();

dns.setServers(['8.8.8.8', '8.8.4.4']);

const uri = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_ATLAS_URI (or MONGODB_URI) is required in environment variables.');
  process.exit(1);
}

async function exportAgents() {
  console.log('Connecting to MongoDB...');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000, family: 4 });
  console.log('Connected!');
  
  const all = await mongoose.connection.collection('agents').find({}).toArray();
  console.log(`Total agents: ${all.length}`);
  
  const outputPath = path.join(__dirname, 'agents_backup.json');
  fs.writeFileSync(outputPath, JSON.stringify(all, null, 2), 'utf8');
  console.log(`✅ Exported ${all.length} agents to agents_backup.json`);
  
  await mongoose.disconnect();
  process.exit(0);
}

exportAgents().catch(err => {
  console.error('Failed:', err.message);
  process.exit(1);
});
