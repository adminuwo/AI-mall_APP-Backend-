import mongoose from 'mongoose';
import dotenv from 'dotenv';
dotenv.config();

const MONGO_URI = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
if (!MONGO_URI) {
    console.error('MONGODB_ATLAS_URI (or MONGODB_URI) is required in environment variables.');
    process.exit(1);
}

async function check() {
    try {
        await mongoose.connect(MONGO_URI);
        const users = await mongoose.connection.db.collection('users').find({ email: { $regex: /^admin@uwo24\.com$/i } }).toArray();
        console.log('Found users:', JSON.stringify(users.map(u => ({ email: u.email, role: u.role })), null, 2));
        process.exit(0);
    } catch (err) {
        console.error(err);
        process.exit(1);
    }
}
check();
