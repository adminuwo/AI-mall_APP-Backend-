import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });

const MONGO_URI = process.env.MONGODB_ATLAS_URI || process.env.MONGODB_URI;
const passwordToTest = process.env.ADMIN_TEST_PASSWORD;

if (!MONGO_URI || !passwordToTest) {
    console.error('MONGODB_ATLAS_URI (or MONGODB_URI) and ADMIN_TEST_PASSWORD are required in environment variables.');
    process.exit(1);
}

async function verify() {
    try {
        console.log('Connecting to MongoDB...');
        await mongoose.connect(MONGO_URI);
        console.log('Connected.');

        const email = process.env.ADMIN_EMAIL || 'admin@uwo24.com';

        const user = await mongoose.connection.db.collection('users').findOne({ email: email });

        if (!user) {
            console.log('User not found!');
            process.exit(1);
        }

        console.log('User found in DB.');

        const isMatch = await bcrypt.compare(passwordToTest, user.password);

        if (isMatch) {
            console.log('✅ SUCCESS: Provided ADMIN_TEST_PASSWORD matches the hash in the database.');
        } else {
            console.log('❌ FAILURE: Provided ADMIN_TEST_PASSWORD does NOT match the hash in the database.');
        }

        process.exit(0);
    } catch (err) {
        console.error(err);
        process.exit(1);
    }
}

verify();
