import mongoose from 'mongoose';
import dns from 'dns';
import dotenv from 'dotenv';
dotenv.config();

dns.setServers(['8.8.8.8']);

const uri = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
if (!uri) {
  console.error('MONGODB_ATLAS_URI (or MONGODB_URI) is required in environment variables.');
  process.exit(1);
}

async function check() {
  await mongoose.connect(uri);
  const db = mongoose.connection.collection('agents');
  
  const valid = await db.find({ 
    isDeleted: { $ne: true }, 
    status: { $in: ['Live', 'active'] }, 
    reviewStatus: 'Approved' 
  }).toArray();
  
  console.log('Valid agents:', valid.length);
  
  const all = await db.find({}).toArray();
  console.log('Total agents in DB:', all.length);
  
  if (all.length > 0) {
    console.log('First agent sample:');
    console.log(`- name: ${all[0].agentName}`);
    console.log(`- status: ${all[0].status}`);
    console.log(`- reviewStatus: ${all[0].reviewStatus}`);
    console.log(`- isDeleted: ${all[0].isDeleted}`);
  }
  
  process.exit();
}

check();
